// Typesense adapter for the provider-neutral Kiteframe search contract.
// Uses Bun's built-in fetch — no SDK and no npm dependencies.
//
//   import { openTypesense } from 'kiteframe/framework/search/typesense';
//   const adapter = openTypesense({ host, collection, searchKey, indexKey });
//   await adapter.setup();                 // explicit collection schema setup
//   await adapter.index(documents);        // JSONL import with per-row result checks
//   const result = await adapter.query('loaders', { limit: 10 });
//
// Typesense writes are synchronous at the HTTP level, but the import endpoint
// returns HTTP 200 even when individual rows fail. Every import response row is
// checked and any failed row surfaces as SearchError.

import {
  SearchError,
  SEARCH_LIMITS,
  normalizeDocuments,
  normalizeIds,
  normalizeQueryInput,
  normalizeDocumentId,
  isSafeSearchUrl,
  chunkDocuments,
} from './contract.js';

export { SearchError };

const ALLOWED_QUERY_FIELDS = Object.freeze(['title', 'headings', 'content']);
const COLLECTION_PATTERN = /^[A-Za-z0-9_-]{1,128}$/;
const CONFIG_KEYS = new Set([
  'host', 'collection', 'searchKey', 'indexKey', 'apiKey',
  'requestTimeoutMs', 'maxLimit', 'queryBy',
]);
const MAX_RESPONSE_CHARS = 2_000_000;
const HIGHLIGHT_START = '__KFHL_START__';
const HIGHLIGHT_END = '__KFHL_END__';
const DELETE_MAX_IDS = 100;
const DELETE_MAX_URL_LENGTH = 1900;

// Field types are explicit: search fields are indexed strings/string arrays,
// while url/anchors are stored for result links and metadata without indexing.
const SCHEMA_FIELDS = Object.freeze([
  Object.freeze({ name: 'title', type: 'string' }),
  Object.freeze({ name: 'url', type: 'string', index: false }),
  Object.freeze({ name: 'content', type: 'string' }),
  Object.freeze({ name: 'headings', type: 'string[]', optional: true }),
  Object.freeze({ name: 'anchors', type: 'string[]', index: false, optional: true }),
]);
const REQUIRED_FIELDS = Object.freeze({
  title: { type: 'string', searchable: true },
  url: { type: 'string', searchable: false },
  content: { type: 'string', searchable: true },
  headings: { type: 'string[]', searchable: true },
  anchors: { type: 'string[]', searchable: false },
});

const failConfig = (message) => { throw new TypeError(`[Kiteframe] Typesense configuration: ${message}`); };

const normalizeKey = (value, name) => {
  if (value === undefined || value === null) return null;
  if (typeof value !== 'string') failConfig(`${name} must be a string`);
  const key = value.trim();
  if (!key) failConfig(`${name} must not be empty`);
  if (key.length > 4096 || /[\u0000-\u001f\u007f]/.test(key)) failConfig(`${name} contains invalid characters`);
  return key;
};

const integerOption = (value, fallback, min, max, name) => {
  if (value === undefined) return fallback;
  if (!Number.isInteger(value) || value < min || value > max) {
    failConfig(`${name} must be an integer between ${min} and ${max}`);
  }
  return value;
};

const normalizeQueryBy = (value) => {
  if (value === undefined) return [...ALLOWED_QUERY_FIELDS];
  if (!Array.isArray(value) || value.length < 1 || value.length > ALLOWED_QUERY_FIELDS.length) {
    failConfig(`queryBy must be a non-empty array of at most ${ALLOWED_QUERY_FIELDS.length} fields from title, headings, content`);
  }
  const seen = new Set();
  const out = [];
  for (const field of value) {
    if (typeof field !== 'string' || !ALLOWED_QUERY_FIELDS.includes(field)) {
      failConfig('queryBy may contain only "title", "headings" and "content"');
    }
    if (seen.has(field)) failConfig(`queryBy contains duplicate field "${field}"`);
    seen.add(field);
    out.push(field);
  }
  return out;
};

function normalizeConfig(options) {
  if (!options || typeof options !== 'object' || Array.isArray(options)) {
    failConfig('options object is required');
  }
  for (const key of Object.keys(options)) {
    if (!CONFIG_KEYS.has(key)) failConfig(`unknown option "${key}"`);
  }
  if (typeof options.host !== 'string' || !options.host.trim()) {
    failConfig('host is required (for example http://127.0.0.1:8108)');
  }
  let parsed;
  try { parsed = new URL(options.host.trim()); }
  catch { failConfig('host must be a valid http(s) URL'); }
  if (parsed.protocol !== 'http:' && parsed.protocol !== 'https:') {
    failConfig('host must use http or https');
  }
  if (parsed.username || parsed.password) failConfig('host must not contain credentials; use searchKey/indexKey');
  if (parsed.search || parsed.hash) failConfig('host must not contain a query string or fragment');
  if (parsed.pathname !== '/' && parsed.pathname !== '') {
    failConfig('host must be the server origin (no path prefix)');
  }
  if (typeof options.collection !== 'string' || !COLLECTION_PATTERN.test(options.collection)) {
    failConfig('collection must be a configured name matching /^[A-Za-z0-9_-]{1,128}$/');
  }
  const apiKey = normalizeKey(options.apiKey, 'apiKey');
  const searchKey = normalizeKey(options.searchKey, 'searchKey');
  const indexKey = normalizeKey(options.indexKey, 'indexKey');
  return {
    baseUrl: parsed.origin,
    collection: options.collection,
    apiKey,
    searchKey,
    indexKey,
    hasAnyKey: Boolean(apiKey || searchKey || indexKey),
    requestTimeoutMs: integerOption(options.requestTimeoutMs, 5000, 1, 120_000, 'requestTimeoutMs'),
    maxLimit: integerOption(options.maxLimit, SEARCH_LIMITS.maxLimit, 1, 50, 'maxLimit'),
    queryBy: normalizeQueryBy(options.queryBy),
  };
}

const cleanText = (value, max) => {
  if (typeof value !== 'string') return '';
  return value.replace(/[\u0000-\u001f\u007f]+/g, ' ').replace(/\s+/g, ' ').trim().slice(0, max);
};

const providerMessage = (value) => cleanText(value, 300);

function snippetFromContent(value, max = 280) {
  const text = cleanText(value, Number.MAX_SAFE_INTEGER);
  if (text.length <= max) return text;
  const cut = text.slice(0, max);
  const boundary = cut.lastIndexOf(' ');
  return `${(boundary > max * 0.6 ? cut.slice(0, boundary) : cut).replace(/[\s,.;:!?-]+$/, '')}…`;
}

function highlightText(value, out) {
  if (typeof value === 'string') {
    out.push(value);
    return;
  }
  if (Array.isArray(value)) {
    for (const item of value) highlightText(item, out);
    return;
  }
  if (!value || typeof value !== 'object') return;
  if (typeof value.snippet === 'string') out.push(value.snippet);
  if (Array.isArray(value.snippets)) {
    for (const snippet of value.snippets) highlightText(snippet, out);
  }
}

function extractSnippet(hit) {
  const candidates = [];
  const highlight = hit.highlight && typeof hit.highlight === 'object' && !Array.isArray(hit.highlight)
    ? hit.highlight
    : null;
  if (highlight) {
    highlightText(highlight.content, candidates);
    highlightText(highlight.headings, candidates);
    highlightText(highlight.title, candidates);
  }
  const highlights = Array.isArray(hit.highlights) ? hit.highlights : [];
  for (const field of ['content', 'headings', 'title']) {
    for (const entry of highlights) {
      if (entry && typeof entry === 'object' && entry.field === field) {
        highlightText(entry.snippet, candidates);
        highlightText(entry.snippets, candidates);
      }
    }
  }
  for (const raw of candidates) {
    const plain = raw
      .replaceAll(HIGHLIGHT_START, '')
      .replaceAll(HIGHLIGHT_END, '');
    const text = cleanText(plain, Number.MAX_SAFE_INTEGER);
    if (text) return snippetFromContent(text);
  }
  return '';
}

function toSearchHit(hit) {
  if (!hit || typeof hit !== 'object' || Array.isArray(hit)) return null;
  const document = hit.document;
  if (!document || typeof document !== 'object' || Array.isArray(document)) return null;
  let id;
  try { id = normalizeDocumentId(document.id); } catch { return null; }
  const url = typeof document.url === 'string' ? document.url.trim() : '';
  if (!isSafeSearchUrl(url)) return null;
  const title = cleanText(document.title, SEARCH_LIMITS.title) || id;
  return { id, title, url, snippet: extractSnippet(hit) };
}

function validateCollectionSchema(info, collection) {
  if (!info || typeof info !== 'object' || Array.isArray(info)) {
    throw new SearchError('Typesense collection lookup returned an invalid response', { code: 'invalid_response' });
  }
  if (info.name !== undefined && info.name !== collection) {
    throw new SearchError(`Typesense collection lookup returned "${String(info.name)}" instead of "${collection}"`, {
      code: 'invalid_response',
    });
  }
  if (!Array.isArray(info.fields)) {
    throw new SearchError('Typesense collection lookup returned an invalid response', { code: 'invalid_response' });
  }
  const fields = new Map();
  for (const field of info.fields) {
    if (field && typeof field === 'object' && typeof field.name === 'string') fields.set(field.name, field);
  }
  for (const [name, expected] of Object.entries(REQUIRED_FIELDS)) {
    const field = fields.get(name);
    if (!field) {
      throw new SearchError(
        `Typesense collection "${collection}" is missing required field "${name}" (${expected.type}); refusing to modify it`,
        { code: 'invalid_index' },
      );
    }
    if (field.type !== expected.type) {
      throw new SearchError(
        `Typesense collection "${collection}" field "${name}" has type "${String(field.type)}"; expected "${expected.type}"`,
        { code: 'invalid_index' },
      );
    }
    if (field.store === false) {
      throw new SearchError(
        `Typesense collection "${collection}" field "${name}" has store=false; results require stored fields`,
        { code: 'invalid_index' },
      );
    }
    if (expected.searchable && field.index === false) {
      throw new SearchError(
        `Typesense collection "${collection}" field "${name}" is not indexed; full-text search requires index=true`,
        { code: 'invalid_index' },
      );
    }
  }
}

export function openTypesense(options) {
  const config = normalizeConfig(options);
  const collectionPath = encodeURIComponent(config.collection);
  let closed = false;

  const assertOpen = () => {
    if (closed) throw new SearchError('Typesense adapter is closed', { code: 'closed' });
  };

  // With no keys at all the adapter targets an unauthenticated endpoint. Once
  // any key is configured, read and write paths use their own scoped key and
  // never borrow the other scope's credential.
  const keyFor = (mode) => {
    if (mode === 'read') {
      if (config.searchKey) return config.searchKey;
      if (config.apiKey) return config.apiKey;
      if (config.hasAnyKey) {
        throw new SearchError('Typesense search requires searchKey or apiKey; indexKey is not used for queries', {
          code: 'invalid_config',
        });
      }
      return null;
    }
    if (config.indexKey) return config.indexKey;
    if (config.apiKey) return config.apiKey;
    if (config.hasAnyKey) {
      throw new SearchError('Typesense indexing requires indexKey or apiKey; searchKey is search-only', {
        code: 'invalid_config',
      });
    }
    return null;
  };

  async function request(method, path, {
    body, rawBody, contentType, key, timeoutMs = config.requestTimeoutMs, parseJson = true,
  } = {}) {
    const headers = { accept: 'application/json' };
    if (key) headers['x-typesense-api-key'] = key;
    const init = { method, headers, signal: AbortSignal.timeout(timeoutMs) };
    if (rawBody !== undefined) {
      headers['content-type'] = contentType ?? 'text/plain; charset=utf-8';
      init.body = rawBody;
    } else if (body !== undefined) {
      headers['content-type'] = 'application/json';
      init.body = JSON.stringify(body);
    }
    let response;
    try {
      response = await fetch(`${config.baseUrl}${path}`, init);
    } catch (error) {
      const expired = error?.name === 'TimeoutError' || error?.name === 'AbortError';
      throw new SearchError(
        expired ? `Typesense request timed out after ${timeoutMs}ms` : 'Typesense request failed',
        { code: expired ? 'timeout' : 'network', cause: error },
      );
    }
    let text;
    try {
      const declared = Number(response.headers.get('content-length'));
      if (Number.isFinite(declared) && declared > MAX_RESPONSE_CHARS) {
        throw new SearchError('Typesense response exceeded the size limit', { code: 'invalid_response' });
      }
      text = await response.text();
    } catch (error) {
      if (error instanceof SearchError) throw error;
      const expired = error?.name === 'TimeoutError' || error?.name === 'AbortError';
      throw new SearchError(
        expired ? `Typesense request timed out after ${timeoutMs}ms` : 'Typesense response could not be read',
        { code: expired ? 'timeout' : 'network', cause: error },
      );
    }
    if (text.length > MAX_RESPONSE_CHARS) {
      throw new SearchError('Typesense response exceeded the size limit', { code: 'invalid_response' });
    }
    let data = null;
    if (text) {
      try { data = JSON.parse(text); }
      catch {
        if (response.ok && parseJson) {
          throw new SearchError('Typesense returned invalid JSON', { code: 'invalid_response' });
        }
      }
    }
    if (!response.ok) {
      const code = typeof data?.code === 'string' ? data.code : undefined;
      const message = providerMessage(data?.message);
      const safePath = path.split('?')[0];
      throw new SearchError(
        `Typesense ${method} ${safePath} failed with HTTP ${response.status}${code ? ` (${code})` : ''}${message ? `: ${message}` : ''}`,
        { code: 'http', status: response.status, providerCode: code },
      );
    }
    return parseJson ? data : text;
  }

  async function setup() {
    assertOpen();
    const key = keyFor('write');
    let info = null;
    try {
      info = await request('GET', `/collections/${collectionPath}`, { key });
    } catch (error) {
      if (!(error instanceof SearchError && error.status === 404)) throw error;
    }
    if (info === null) {
      try {
        info = await request('POST', '/collections', {
          key,
          body: { name: config.collection, fields: SCHEMA_FIELDS },
        });
      } catch (error) {
        // A concurrent setup may have created the collection between GET and POST.
        const raced = error instanceof SearchError
          && (error.status === 409 || (error.status === 400 && /already exists/i.test(error.message)));
        if (!raced) throw error;
        info = await request('GET', `/collections/${collectionPath}`, { key });
      }
    }
    validateCollectionSchema(info, config.collection);
    return { index: config.collection };
  }

  async function index(documents) {
    assertOpen();
    const docs = normalizeDocuments(documents);
    const key = keyFor('write');
    if (docs.length === 0) return { indexed: 0 };
    let indexed = 0;
    for (const batch of chunkDocuments(docs)) {
      const body = `${batch.map((doc) => JSON.stringify(doc)).join('\n')}\n`;
      const text = await request(
        'POST',
        `/collections/${collectionPath}/documents/import?action=upsert&dirty_values=reject&return_id=true`,
        { key, rawBody: body, contentType: 'text/plain; charset=utf-8', parseJson: false },
      );
      const lines = String(text ?? '').split('\n').filter((line) => line.trim());
      if (lines.length !== batch.length) {
        throw new SearchError(
          `Typesense import returned ${lines.length} results for ${batch.length} documents`,
          { code: 'invalid_response' },
        );
      }
      const failures = [];
      for (let i = 0; i < lines.length; i++) {
        let result;
        try { result = JSON.parse(lines[i]); }
        catch {
          throw new SearchError('Typesense import returned an invalid result row', { code: 'invalid_response' });
        }
        if (!result || typeof result !== 'object' || Array.isArray(result) || typeof result.success !== 'boolean') {
          throw new SearchError('Typesense import returned an invalid result row', { code: 'invalid_response' });
        }
        if (!result.success) {
          failures.push({ index: i, id: batch[i].id, message: providerMessage(result.error) });
        }
      }
      if (failures.length) {
        const first = failures[0];
        throw new SearchError(
          `Typesense import failed for ${failures.length} of ${batch.length} documents (first failure at row ${first.index}, id "${first.id}"${first.message ? `: ${first.message}` : ''})`,
          { code: 'import_failed' },
        );
      }
      indexed += batch.length;
    }
    return { indexed };
  }

  function deleteChunks(list) {
    const chunks = [];
    let current = [];
    for (const id of list) {
      const candidate = [...current, id];
      const query = new URLSearchParams({ filter_by: `id:[${candidate.join(',')}]` }).toString();
      const path = `/collections/${collectionPath}/documents?${query}`;
      if (current.length && (candidate.length > DELETE_MAX_IDS || path.length > DELETE_MAX_URL_LENGTH)) {
        chunks.push(current);
        current = [id];
      } else {
        current = candidate;
      }
    }
    if (current.length) chunks.push(current);
    return chunks;
  }

  async function deleteDocuments(ids) {
    assertOpen();
    const list = normalizeIds(ids);
    const key = keyFor('write');
    if (list.length === 0) return { deleted: 0 };
    let deleted = 0;
    for (const chunk of deleteChunks(list)) {
      const query = new URLSearchParams({ filter_by: `id:[${chunk.join(',')}]` }).toString();
      const data = await request('DELETE', `/collections/${collectionPath}/documents?${query}`, { key });
      if (!data || typeof data !== 'object' || !Number.isInteger(data.num_deleted) || data.num_deleted < 0) {
        throw new SearchError('Typesense document deletion returned an invalid response', { code: 'invalid_response' });
      }
      deleted += data.num_deleted;
    }
    return { deleted };
  }

  async function listIds() {
    assertOpen();
    const key = keyFor('write');
    const text = await request(
      'GET',
      `/collections/${collectionPath}/documents/export?include_fields=id`,
      { key, parseJson: false },
    );
    const lines = String(text ?? '').split('\n').filter((line) => line.trim());
    if (lines.length > SEARCH_LIMITS.listedIds) {
      throw new SearchError(`Typesense collection has more than ${SEARCH_LIMITS.listedIds} documents`, {
        code: 'too_many_documents',
      });
    }
    const ids = [];
    const seen = new Set();
    for (const line of lines) {
      let row;
      try { row = JSON.parse(line); }
      catch {
        throw new SearchError('Typesense document export returned invalid JSONL', { code: 'invalid_response' });
      }
      if (!row || typeof row !== 'object' || Array.isArray(row)) {
        throw new SearchError('Typesense document export returned an invalid document id', { code: 'invalid_response' });
      }
      let id;
      try { id = normalizeDocumentId(row.id); }
      catch {
        throw new SearchError('Typesense document export returned an invalid document id', { code: 'invalid_response' });
      }
      if (seen.has(id)) {
        throw new SearchError('Typesense document export returned a duplicate document id', { code: 'invalid_response' });
      }
      seen.add(id);
      ids.push(id);
    }
    ids.sort();
    return ids;
  }

  async function query(text, queryOptions) {
    assertOpen();
    const key = keyFor('read');
    const { q, limit, offset } = normalizeQueryInput(text, queryOptions, { maxLimit: config.maxLimit });
    const queryBy = config.queryBy.join(',');
    const params = new URLSearchParams({
      q,
      query_by: queryBy,
      include_fields: 'id,title,url',
      highlight_fields: queryBy,
      highlight_start_tag: HIGHLIGHT_START,
      highlight_end_tag: HIGHLIGHT_END,
      limit: String(limit),
      offset: String(offset),
    });
    const data = await request('GET', `/collections/${collectionPath}/documents/search?${params.toString()}`, { key });
    if (!data || typeof data !== 'object' || Array.isArray(data) || !Array.isArray(data.hits)
      || !Number.isInteger(data.found) || data.found < 0) {
      throw new SearchError('Typesense search returned an invalid response', { code: 'invalid_response' });
    }
    const hits = [];
    for (const raw of data.hits) {
      if (hits.length >= limit) break;
      const hit = toSearchHit(raw);
      if (hit) hits.push(hit);
    }
    return { query: q, hits, total: data.found, limit, offset };
  }

  function close() {
    closed = true;
  }

  return Object.freeze({
    setup,
    index,
    delete: deleteDocuments,
    listIds,
    query,
    close,
  });
}
