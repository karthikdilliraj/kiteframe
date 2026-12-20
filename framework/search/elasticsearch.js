// Elasticsearch adapter for the provider-neutral Kiteframe search contract.
// Uses Bun's built-in fetch with the Elasticsearch REST API — no SDK and no
// npm dependencies.
//
//   import { openElasticsearch } from 'kiteframe/framework/search/elasticsearch';
//   const adapter = openElasticsearch({ host, index, searchKey, indexKey });
//   await adapter.setup();                 // explicit index mapping setup
//   await adapter.index(documents);        // bulk index, every item checked
//   const result = await adapter.query('loaders', { limit: 10 });
//
// Bulk requests return HTTP 200 even when individual items fail, so every bulk
// response item is inspected. Writes default to refresh=wait_for so a resolved
// index/delete promise means the change is visible to subsequent searches.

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

const ALLOWED_SEARCH_FIELDS = Object.freeze(['title', 'headings', 'content']);
const FIELD_BOOSTS = Object.freeze({ title: 'title^4', headings: 'headings^2', content: 'content' });
const INDEX_PATTERN = /^[a-z0-9][a-z0-9._-]{0,254}$/;
const CONFIG_KEYS = new Set([
  'host', 'index', 'searchKey', 'indexKey', 'apiKey',
  'requestTimeoutMs', 'maxLimit', 'searchFields', 'refresh',
  'numberOfShards', 'numberOfReplicas',
]);
const MAX_RESPONSE_CHARS = 2_000_000;
const DELETE_BATCH_SIZE = 500;

const INDEX_MAPPING = Object.freeze({
  dynamic: false,
  properties: Object.freeze({
    id: Object.freeze({ type: 'keyword' }),
    title: Object.freeze({ type: 'text' }),
    url: Object.freeze({ type: 'keyword', index: false, doc_values: false }),
    content: Object.freeze({ type: 'text' }),
    headings: Object.freeze({ type: 'text' }),
    anchors: Object.freeze({ type: 'keyword', index: false, doc_values: false }),
  }),
});
const REQUIRED_MAPPING = Object.freeze({
  id: 'keyword',
  title: 'text',
  url: 'keyword',
  content: 'text',
  headings: 'text',
  anchors: 'keyword',
});

const failConfig = (message) => { throw new TypeError(`[Kiteframe] Elasticsearch configuration: ${message}`); };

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

const normalizeSearchFields = (value) => {
  if (value === undefined) return [...ALLOWED_SEARCH_FIELDS];
  if (!Array.isArray(value) || value.length < 1 || value.length > ALLOWED_SEARCH_FIELDS.length) {
    failConfig(`searchFields must be a non-empty array of at most ${ALLOWED_SEARCH_FIELDS.length} fields from title, headings, content`);
  }
  const seen = new Set();
  const out = [];
  for (const field of value) {
    if (typeof field !== 'string' || !ALLOWED_SEARCH_FIELDS.includes(field)) {
      failConfig('searchFields may contain only "title", "headings" and "content"');
    }
    if (seen.has(field)) failConfig(`searchFields contains duplicate field "${field}"`);
    seen.add(field);
    out.push(field);
  }
  return out;
};

const normalizeRefresh = (value) => {
  if (value === undefined) return 'wait_for';
  if (value !== 'wait_for' && value !== 'true') {
    failConfig('refresh must be "wait_for" or "true" so completed writes are visible to searches');
  }
  return value;
};

function normalizeConfig(options) {
  if (!options || typeof options !== 'object' || Array.isArray(options)) {
    failConfig('options object is required');
  }
  for (const key of Object.keys(options)) {
    if (!CONFIG_KEYS.has(key)) failConfig(`unknown option "${key}"`);
  }
  if (typeof options.host !== 'string' || !options.host.trim()) {
    failConfig('host is required (for example http://127.0.0.1:9200)');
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
  if (typeof options.index !== 'string' || !INDEX_PATTERN.test(options.index)
    || options.index.includes('..') || options.index.endsWith('.')) {
    failConfig('index must be a configured lowercase index name matching /^[a-z0-9][a-z0-9._-]{0,254}$/');
  }
  const apiKey = normalizeKey(options.apiKey, 'apiKey');
  const searchKey = normalizeKey(options.searchKey, 'searchKey');
  const indexKey = normalizeKey(options.indexKey, 'indexKey');
  return {
    baseUrl: parsed.origin,
    index: options.index,
    apiKey,
    searchKey,
    indexKey,
    hasAnyKey: Boolean(apiKey || searchKey || indexKey),
    requestTimeoutMs: integerOption(options.requestTimeoutMs, 10_000, 1, 120_000, 'requestTimeoutMs'),
    maxLimit: integerOption(options.maxLimit, SEARCH_LIMITS.maxLimit, 1, 50, 'maxLimit'),
    searchFields: normalizeSearchFields(options.searchFields),
    refresh: normalizeRefresh(options.refresh),
    numberOfShards: options.numberOfShards === undefined
      ? undefined
      : integerOption(options.numberOfShards, undefined, 1, 16, 'numberOfShards'),
    numberOfReplicas: options.numberOfReplicas === undefined
      ? undefined
      : integerOption(options.numberOfReplicas, undefined, 0, 16, 'numberOfReplicas'),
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

function toSearchHit(hit) {
  if (!hit || typeof hit !== 'object' || Array.isArray(hit)) return null;
  const source = hit._source && typeof hit._source === 'object' && !Array.isArray(hit._source)
    ? hit._source
    : null;
  if (!source) return null;
  let id;
  try { id = normalizeDocumentId(typeof source.id === 'string' ? source.id : hit._id); }
  catch { return null; }
  const url = typeof source.url === 'string' ? source.url.trim() : '';
  if (!isSafeSearchUrl(url)) return null;
  const title = cleanText(source.title, SEARCH_LIMITS.title) || id;
  let snippet = '';
  const highlighted = hit.highlight && typeof hit.highlight === 'object' && !Array.isArray(hit.highlight)
    ? hit.highlight.content
    : null;
  const pieces = Array.isArray(highlighted) ? highlighted : typeof highlighted === 'string' ? [highlighted] : [];
  for (const piece of pieces) {
    if (typeof piece !== 'string') continue;
    const text = cleanText(piece, Number.MAX_SAFE_INTEGER);
    if (text) { snippet = snippetFromContent(text); break; }
  }
  return { id, title, url, snippet };
}

function itemFailure(result, { allowNotFound = false } = {}) {
  const status = result?.status;
  if (allowNotFound && status === 404 && result?.result === 'not_found' && !result?.error) {
    return { ok: true, notFound: true };
  }
  if (result && typeof result === 'object' && !result.error
    && Number.isInteger(status) && status >= 200 && status < 300) {
    return { ok: true, notFound: false };
  }
  const error = result && typeof result === 'object' && result.error && typeof result.error === 'object'
    ? result.error
    : null;
  return {
    ok: false,
    status: Number.isInteger(status) ? status : undefined,
    type: typeof error?.type === 'string' ? error.type : undefined,
    reason: providerMessage(error?.reason ?? (typeof result?.error === 'string' ? result.error : '')),
  };
}

function formatBulkFailure(operation, failures, total) {
  const first = failures[0];
  return `Elasticsearch bulk ${operation} failed for ${failures.length} of ${total} documents (first failure at row ${first.index}, id "${first.id}"`
    + `${first.status !== undefined ? ` with HTTP ${first.status}` : ''}`
    + `${first.type ? ` (${first.type})` : ''}${first.reason ? `: ${first.reason}` : ''})`;
}

function validateExistingIndex(data, config) {
  const index = config.index;
  if (!data || typeof data !== 'object' || Array.isArray(data)) {
    throw new SearchError('Elasticsearch index lookup returned an invalid response', { code: 'invalid_response' });
  }
  const entry = Object.hasOwn(data, index) ? data[index] : null;
  if (!entry || typeof entry !== 'object' || Array.isArray(entry)) {
    throw new SearchError(`Elasticsearch index lookup did not return "${index}"`, { code: 'invalid_response' });
  }
  const properties = entry.mappings && typeof entry.mappings === 'object' && !Array.isArray(entry.mappings)
    ? entry.mappings.properties
    : null;
  if (!properties || typeof properties !== 'object' || Array.isArray(properties)) {
    throw new SearchError(
      `Elasticsearch index "${index}" has no explicit field mappings; refusing to modify it`,
      { code: 'invalid_index' },
    );
  }
  for (const [name, expectedType] of Object.entries(REQUIRED_MAPPING)) {
    const mapping = properties[name];
    if (!mapping || typeof mapping !== 'object' || Array.isArray(mapping)) {
      throw new SearchError(
        `Elasticsearch index "${index}" is missing required field mapping "${name}" (${expectedType}); refusing to modify it`,
        { code: 'invalid_index' },
      );
    }
    if (mapping.type !== expectedType) {
      throw new SearchError(
        `Elasticsearch index "${index}" field "${name}" has mapping type "${String(mapping.type)}"; expected "${expectedType}"`,
        { code: 'invalid_index' },
      );
    }
  }
  const settings = entry.settings && typeof entry.settings === 'object' && !Array.isArray(entry.settings)
    ? entry.settings.index
    : null;
  if (config.numberOfShards !== undefined) {
    const actual = Number(settings?.number_of_shards);
    if (!Number.isInteger(actual) || actual !== config.numberOfShards) {
      throw new SearchError(
        `Elasticsearch index "${index}" has number_of_shards=${String(settings?.number_of_shards)}; expected ${config.numberOfShards}`,
        { code: 'invalid_index' },
      );
    }
  }
  if (config.numberOfReplicas !== undefined) {
    const actual = Number(settings?.number_of_replicas);
    if (!Number.isInteger(actual) || actual !== config.numberOfReplicas) {
      throw new SearchError(
        `Elasticsearch index "${index}" has number_of_replicas=${String(settings?.number_of_replicas)}; expected ${config.numberOfReplicas}`,
        { code: 'invalid_index' },
      );
    }
  }
}

export function openElasticsearch(options) {
  const config = normalizeConfig(options);
  const indexPath = encodeURIComponent(config.index);
  const refreshQuery = `refresh=${encodeURIComponent(config.refresh)}`;
  let closed = false;

  const assertOpen = () => {
    if (closed) throw new SearchError('Elasticsearch adapter is closed', { code: 'closed' });
  };

  // With no keys at all the adapter targets an unauthenticated endpoint (for
  // example a local single-node test server). Once any API key is configured,
  // read and write paths use their own key and never borrow the other scope's
  // credential. Elasticsearch API keys are sent as `Authorization: ApiKey ...`.
  const keyFor = (mode) => {
    if (mode === 'read') {
      if (config.searchKey) return config.searchKey;
      if (config.apiKey) return config.apiKey;
      if (config.hasAnyKey) {
        throw new SearchError('Elasticsearch search requires searchKey or apiKey; indexKey is not used for queries', {
          code: 'invalid_config',
        });
      }
      return null;
    }
    if (config.indexKey) return config.indexKey;
    if (config.apiKey) return config.apiKey;
    if (config.hasAnyKey) {
      throw new SearchError('Elasticsearch indexing requires indexKey or apiKey; searchKey is search-only', {
        code: 'invalid_config',
      });
    }
    return null;
  };

  async function request(method, path, {
    body, rawBody, contentType, key, timeoutMs = config.requestTimeoutMs, parseJson = true,
  } = {}) {
    const headers = { accept: 'application/json' };
    if (key) headers.authorization = `ApiKey ${key}`;
    const init = { method, headers, signal: AbortSignal.timeout(timeoutMs) };
    if (rawBody !== undefined) {
      headers['content-type'] = contentType ?? 'application/x-ndjson';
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
        expired ? `Elasticsearch request timed out after ${timeoutMs}ms` : 'Elasticsearch request failed',
        { code: expired ? 'timeout' : 'network', cause: error },
      );
    }
    let text;
    try {
      const declared = Number(response.headers.get('content-length'));
      if (Number.isFinite(declared) && declared > MAX_RESPONSE_CHARS) {
        throw new SearchError('Elasticsearch response exceeded the size limit', { code: 'invalid_response' });
      }
      text = await response.text();
    } catch (error) {
      if (error instanceof SearchError) throw error;
      const expired = error?.name === 'TimeoutError' || error?.name === 'AbortError';
      throw new SearchError(
        expired ? `Elasticsearch request timed out after ${timeoutMs}ms` : 'Elasticsearch response could not be read',
        { code: expired ? 'timeout' : 'network', cause: error },
      );
    }
    if (text.length > MAX_RESPONSE_CHARS) {
      throw new SearchError('Elasticsearch response exceeded the size limit', { code: 'invalid_response' });
    }
    let data = null;
    if (text) {
      try { data = JSON.parse(text); }
      catch {
        if (response.ok && parseJson) {
          throw new SearchError('Elasticsearch returned invalid JSON', { code: 'invalid_response' });
        }
      }
    }
    if (!response.ok) {
      const error = data && typeof data === 'object' && !Array.isArray(data) ? data.error : null;
      let providerCode;
      let detail = '';
      if (error && typeof error === 'object' && !Array.isArray(error)) {
        if (typeof error.type === 'string') providerCode = error.type;
        detail = providerMessage(error.reason ?? error.type);
        if (!detail && Array.isArray(error.root_cause)) {
          detail = providerMessage(error.root_cause[0]?.reason ?? error.root_cause[0]?.type);
        }
      } else if (typeof error === 'string') {
        detail = providerMessage(error);
      }
      const safePath = path.split('?')[0];
      throw new SearchError(
        `Elasticsearch ${method} ${safePath} failed with HTTP ${response.status}${providerCode ? ` (${providerCode})` : ''}${detail ? `: ${detail}` : ''}`,
        { code: 'http', status: response.status, providerCode },
      );
    }
    return parseJson ? data : text;
  }

  async function setup() {
    assertOpen();
    const key = keyFor('write');
    let info = null;
    try {
      info = await request('GET', `/${indexPath}`, { key });
    } catch (error) {
      const missing = error instanceof SearchError && error.status === 404
        && (error.providerCode === 'index_not_found_exception' || error.providerCode === undefined);
      if (!missing) throw error;
    }
    if (info === null) {
      const settings = {};
      if (config.numberOfShards !== undefined) settings.number_of_shards = config.numberOfShards;
      if (config.numberOfReplicas !== undefined) settings.number_of_replicas = config.numberOfReplicas;
      const body = { mappings: INDEX_MAPPING };
      if (Object.keys(settings).length) body.settings = settings;
      try {
        const created = await request('PUT', `/${indexPath}?wait_for_active_shards=1`, { key, body });
        if (!created || typeof created !== 'object' || Array.isArray(created) || created.acknowledged !== true) {
          throw new SearchError('Elasticsearch index creation returned an invalid response', {
            code: 'invalid_response',
          });
        }
        return { index: config.index };
      } catch (error) {
        // A concurrent setup may have created the index between GET and PUT.
        const raced = error instanceof SearchError
          && (error.status === 400 || error.status === 409)
          && error.providerCode === 'resource_already_exists_exception';
        if (!raced) throw error;
        info = await request('GET', `/${indexPath}`, { key });
      }
    }
    validateExistingIndex(info, config);
    return { index: config.index };
  }

  async function index(documents) {
    assertOpen();
    const docs = normalizeDocuments(documents);
    const key = keyFor('write');
    if (docs.length === 0) return { indexed: 0 };
    let indexed = 0;
    for (const batch of chunkDocuments(docs)) {
      const lines = [];
      for (const doc of batch) {
        lines.push(JSON.stringify({ index: { _id: doc.id } }));
        lines.push(JSON.stringify(doc));
      }
      const rawBody = `${lines.join('\n')}\n`;
      const data = await request('POST', `/${indexPath}/_bulk?${refreshQuery}`, {
        key, rawBody, contentType: 'application/x-ndjson',
      });
      if (!data || typeof data !== 'object' || Array.isArray(data) || !Array.isArray(data.items)) {
        throw new SearchError('Elasticsearch bulk indexing returned an invalid response', {
          code: 'invalid_response',
        });
      }
      if (data.items.length !== batch.length) {
        throw new SearchError(
          `Elasticsearch bulk indexing returned ${data.items.length} results for ${batch.length} documents`,
          { code: 'invalid_response' },
        );
      }
      const failures = [];
      for (let i = 0; i < data.items.length; i++) {
        const item = data.items[i];
        const result = item && typeof item === 'object' && !Array.isArray(item) ? item.index : null;
        if (!result || typeof result !== 'object' || Array.isArray(result)) {
          throw new SearchError('Elasticsearch bulk indexing returned an invalid item', {
            code: 'invalid_response',
          });
        }
        const outcome = itemFailure(result);
        if (!outcome.ok) {
          failures.push({ index: i, id: batch[i].id, ...outcome });
        }
      }
      if (failures.length) {
        const first = failures[0];
        throw new SearchError(formatBulkFailure('indexing', failures, batch.length), {
          code: 'bulk_failed',
          status: first.status,
          providerCode: first.type,
        });
      }
      indexed += batch.length;
    }
    return { indexed };
  }

  async function deleteDocuments(ids) {
    assertOpen();
    const list = normalizeIds(ids);
    const key = keyFor('write');
    if (list.length === 0) return { deleted: 0 };
    let deleted = 0;
    for (let i = 0; i < list.length; i += DELETE_BATCH_SIZE) {
      const batch = list.slice(i, i + DELETE_BATCH_SIZE);
      const rawBody = `${batch.map((id) => JSON.stringify({ delete: { _id: id } })).join('\n')}\n`;
      const data = await request('POST', `/${indexPath}/_bulk?${refreshQuery}`, {
        key, rawBody, contentType: 'application/x-ndjson',
      });
      if (!data || typeof data !== 'object' || Array.isArray(data) || !Array.isArray(data.items)
        || data.items.length !== batch.length) {
        throw new SearchError('Elasticsearch bulk deletion returned an invalid response', {
          code: 'invalid_response',
        });
      }
      const failures = [];
      for (let j = 0; j < data.items.length; j++) {
        const item = data.items[j];
        const result = item && typeof item === 'object' && !Array.isArray(item) ? item.delete : null;
        if (!result || typeof result !== 'object' || Array.isArray(result)) {
          throw new SearchError('Elasticsearch bulk deletion returned an invalid item', {
            code: 'invalid_response',
          });
        }
        const outcome = itemFailure(result, { allowNotFound: true });
        if (!outcome.ok) {
          failures.push({ index: j, id: batch[j], ...outcome });
        } else if (!outcome.notFound) {
          deleted += 1;
        }
      }
      if (failures.length) {
        const first = failures[0];
        throw new SearchError(formatBulkFailure('deletion', failures, batch.length), {
          code: 'bulk_failed',
          status: first.status,
          providerCode: first.type,
        });
      }
    }
    return { deleted };
  }

  async function listIds() {
    assertOpen();
    const key = keyFor('write');
    const pageSize = 1000;
    const maxPages = Math.ceil(SEARCH_LIMITS.listedIds / pageSize) + 2;
    const ids = [];
    const seen = new Set();
    let searchAfter = null;
    for (let page = 0; page < maxPages; page++) {
      const body = {
        size: pageSize,
        _source: ['id'],
        sort: [{ id: { order: 'asc' } }],
        track_total_hits: false,
      };
      if (searchAfter !== null) body.search_after = [searchAfter];
      const data = await request('POST', `/${indexPath}/_search`, { key, body });
      if (!data || typeof data !== 'object' || Array.isArray(data)
        || !data.hits || typeof data.hits !== 'object' || Array.isArray(data.hits)
        || !Array.isArray(data.hits.hits)) {
        throw new SearchError('Elasticsearch document inventory returned an invalid response', {
          code: 'invalid_response',
        });
      }
      const rows = data.hits.hits;
      for (const row of rows) {
        const id = row && typeof row === 'object' && row._source && typeof row._source === 'object'
          ? row._source.id
          : undefined;
        let normalized;
        try { normalized = normalizeDocumentId(id); }
        catch {
          throw new SearchError('Elasticsearch document inventory returned an invalid document id', {
            code: 'invalid_response',
          });
        }
        if (seen.has(normalized)) {
          throw new SearchError('Elasticsearch document inventory returned a duplicate document id', {
            code: 'invalid_response',
          });
        }
        seen.add(normalized);
        ids.push(normalized);
        if (ids.length > SEARCH_LIMITS.listedIds) {
          throw new SearchError(`Elasticsearch index has more than ${SEARCH_LIMITS.listedIds} documents`, {
            code: 'too_many_documents',
          });
        }
      }
      if (rows.length === 0) return ids;
      if (rows.length < pageSize) return ids;
      const last = rows.at(-1);
      const lastId = last && typeof last === 'object' && last._source && typeof last._source === 'object'
        ? last._source.id
        : undefined;
      if (typeof lastId !== 'string' || !lastId) {
        throw new SearchError('Elasticsearch document inventory returned an invalid document id', {
          code: 'invalid_response',
        });
      }
      searchAfter = lastId;
    }
    throw new SearchError(`Elasticsearch index has more than ${SEARCH_LIMITS.listedIds} documents`, {
      code: 'too_many_documents',
    });
  }

  async function query(text, queryOptions) {
    assertOpen();
    const key = keyFor('read');
    const { q, limit, offset } = normalizeQueryInput(text, queryOptions, { maxLimit: config.maxLimit });
    const body = {
      size: limit,
      from: offset,
      track_total_hits: true,
      _source: ['id', 'title', 'url'],
      query: {
        multi_match: {
          query: q,
          fields: config.searchFields.map((field) => FIELD_BOOSTS[field]),
          type: 'best_fields',
        },
      },
      highlight: {
        pre_tags: [''],
        post_tags: [''],
        encoder: 'default',
        fields: {
          content: { fragment_size: 280, number_of_fragments: 1, no_match_size: 280 },
        },
      },
    };
    const data = await request('POST', `/${indexPath}/_search`, { key, body });
    if (!data || typeof data !== 'object' || Array.isArray(data)) {
      throw new SearchError('Elasticsearch search returned an invalid response', { code: 'invalid_response' });
    }
    if (data.timed_out === true) {
      throw new SearchError('Elasticsearch search timed out and returned partial results', {
        code: 'search_timeout',
      });
    }
    if (data._shards && Number.isInteger(data._shards.failed) && data._shards.failed > 0) {
      throw new SearchError('Elasticsearch search reported failed shards', { code: 'shard_failed' });
    }
    const rawHits = data.hits;
    if (!rawHits || typeof rawHits !== 'object' || Array.isArray(rawHits) || !Array.isArray(rawHits.hits)) {
      throw new SearchError('Elasticsearch search returned an invalid response', { code: 'invalid_response' });
    }
    const totalValue = rawHits.total && typeof rawHits.total === 'object' ? rawHits.total.value : rawHits.total;
    if (!Number.isInteger(totalValue) || totalValue < 0) {
      throw new SearchError('Elasticsearch search returned an invalid response', { code: 'invalid_response' });
    }
    const hits = [];
    for (const raw of rawHits.hits) {
      if (hits.length >= limit) break;
      const hit = toSearchHit(raw);
      if (hit) hits.push(hit);
    }
    return { query: q, hits, total: totalValue, limit, offset };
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
