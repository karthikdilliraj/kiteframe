// Meilisearch adapter for the provider-neutral Kiteframe search contract.
// Uses Bun's built-in fetch — no SDK and no npm dependencies.
//
//   import { openMeilisearch } from 'kiteframe/framework/search/meilisearch';
//   const adapter = openMeilisearch({ host, index, searchKey, indexKey });
//   await adapter.setup();                 // explicit index + settings setup
//   await adapter.index(documents);        // waits for Meilisearch tasks
//   const result = await adapter.query('loaders', { limit: 10 });
//
// Write/settings operations enqueue Meilisearch tasks. Every operation waits
// for its task and surfaces failed or canceled tasks as SearchError.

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

// Native engine settings live here, not in callers or the page layer.
const INDEX_SETTINGS = {
  searchableAttributes: ['title', 'headings', 'content'],
  displayedAttributes: ['id', 'title', 'url', 'headings', 'content', 'anchors'],
  rankingRules: ['words', 'typo', 'proximity', 'attribute', 'sort', 'exactness'],
  typoTolerance: { enabled: true, minWordSizeForTypos: { oneTypo: 5, twoTypos: 9 } },
  pagination: { maxTotalHits: 1000 },
};

const MAX_RESPONSE_CHARS = 2_000_000;
const INDEX_PATTERN = /^[A-Za-z0-9_-]{1,128}$/;
const CONFIG_KEYS = new Set([
  'host', 'index', 'searchKey', 'indexKey', 'apiKey',
  'requestTimeoutMs', 'taskTimeoutMs', 'taskPollMs', 'maxLimit',
]);

const failConfig = (message) => { throw new TypeError(`[Kiteframe] Meilisearch configuration: ${message}`); };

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

const cleanText = (value, max) => {
  if (typeof value !== 'string') return '';
  return value.replace(/[\u0000-\u001f\u007f]+/g, ' ').replace(/\s+/g, ' ').trim().slice(0, max);
};

const providerMessage = (value) => cleanText(value, 300);

const wait = (ms) => new Promise((resolve) => setTimeout(resolve, ms));

function normalizeConfig(options) {
  if (!options || typeof options !== 'object' || Array.isArray(options)) {
    failConfig('options object is required');
  }
  for (const key of Object.keys(options)) {
    if (!CONFIG_KEYS.has(key)) failConfig(`unknown option "${key}"`);
  }
  if (typeof options.host !== 'string' || !options.host.trim()) {
    failConfig('host is required (for example http://127.0.0.1:7700)');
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
  if (typeof options.index !== 'string' || !INDEX_PATTERN.test(options.index)) {
    failConfig('index must be a configured uid matching /^[A-Za-z0-9_-]{1,128}$/');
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
    requestTimeoutMs: integerOption(options.requestTimeoutMs, 5000, 1, 120_000, 'requestTimeoutMs'),
    taskTimeoutMs: integerOption(options.taskTimeoutMs, 15_000, 1, 600_000, 'taskTimeoutMs'),
    taskPollMs: integerOption(options.taskPollMs, 50, 1, 60_000, 'taskPollMs'),
    maxLimit: integerOption(options.maxLimit, SEARCH_LIMITS.maxLimit, 1, 50, 'maxLimit'),
  };
}

function snippetFromContent(value, max = 280) {
  const text = cleanText(value, Number.MAX_SAFE_INTEGER);
  if (text.length <= max) return text;
  const cut = text.slice(0, max);
  const boundary = cut.lastIndexOf(' ');
  return `${(boundary > max * 0.6 ? cut.slice(0, boundary) : cut).replace(/[\s,.;:!?-]+$/, '')}…`;
}

function toSearchHit(hit) {
  if (!hit || typeof hit !== 'object' || Array.isArray(hit)) return null;
  let id;
  try { id = normalizeDocumentId(hit.id); } catch { return null; }
  const url = typeof hit.url === 'string' ? hit.url.trim() : '';
  if (!isSafeSearchUrl(url)) return null;
  const title = cleanText(hit.title, SEARCH_LIMITS.title) || id;
  const formatted = hit._formatted && typeof hit._formatted === 'object' ? hit._formatted : null;
  const cropped = typeof formatted?.content === 'string' ? formatted.content : null;
  const snippet = cropped !== null
    ? snippetFromContent(cropped)
    : snippetFromContent(hit.content ?? '');
  return { id, title, url, snippet };
}

export function openMeilisearch(options) {
  const config = normalizeConfig(options);
  const indexPath = encodeURIComponent(config.index);
  let closed = false;

  const assertOpen = () => {
    if (closed) throw new SearchError('Meilisearch adapter is closed', { code: 'closed' });
  };

  // With no keys at all the adapter targets an unauthenticated local server.
  // Once any key is configured, read and write paths use their own scoped key
  // and never borrow the other scope's credential.
  const keyFor = (mode) => {
    if (mode === 'read') {
      if (config.searchKey) return config.searchKey;
      if (config.apiKey) return config.apiKey;
      if (config.hasAnyKey) {
        throw new SearchError('Meilisearch search requires searchKey or apiKey; indexKey is not used for queries',
          { code: 'invalid_config' });
      }
      return null;
    }
    if (config.indexKey) return config.indexKey;
    if (config.apiKey) return config.apiKey;
    if (config.hasAnyKey) {
      throw new SearchError('Meilisearch indexing requires indexKey or apiKey; searchKey is search-only',
        { code: 'invalid_config' });
    }
    return null;
  };

  async function requestJson(method, path, { body, key, timeoutMs = config.requestTimeoutMs } = {}) {
    const headers = { accept: 'application/json' };
    if (key) headers.authorization = `Bearer ${key}`;
    const init = { method, headers, signal: AbortSignal.timeout(timeoutMs) };
    if (body !== undefined) {
      headers['content-type'] = 'application/json';
      init.body = JSON.stringify(body);
    }
    let response;
    try {
      response = await fetch(`${config.baseUrl}${path}`, init);
    } catch (error) {
      const expired = error?.name === 'TimeoutError' || error?.name === 'AbortError';
      throw new SearchError(
        expired ? `Meilisearch request timed out after ${timeoutMs}ms` : 'Meilisearch request failed',
        { code: expired ? 'timeout' : 'network', cause: error },
      );
    }
    let text;
    try {
      const declared = Number(response.headers.get('content-length'));
      if (Number.isFinite(declared) && declared > MAX_RESPONSE_CHARS) {
        throw new SearchError('Meilisearch response exceeded the size limit', { code: 'invalid_response' });
      }
      text = await response.text();
    } catch (error) {
      if (error instanceof SearchError) throw error;
      const expired = error?.name === 'TimeoutError' || error?.name === 'AbortError';
      throw new SearchError(
        expired ? `Meilisearch request timed out after ${timeoutMs}ms` : 'Meilisearch response could not be read',
        { code: expired ? 'timeout' : 'network', cause: error },
      );
    }
    if (text.length > MAX_RESPONSE_CHARS) {
      throw new SearchError('Meilisearch response exceeded the size limit', { code: 'invalid_response' });
    }
    let data = null;
    if (text) {
      try { data = JSON.parse(text); }
      catch {
        if (response.ok) throw new SearchError('Meilisearch returned invalid JSON', { code: 'invalid_response' });
      }
    }
    if (!response.ok) {
      const code = typeof data?.code === 'string' ? data.code : undefined;
      const message = providerMessage(data?.message);
      throw new SearchError(
        `Meilisearch ${method} ${path} failed with HTTP ${response.status}${code ? ` (${code})` : ''}${message ? `: ${message}` : ''}`,
        { code: 'http', status: response.status, providerCode: code },
      );
    }
    return data;
  }

  async function waitForTask(submission, operation) {
    const taskUid = submission?.taskUid;
    if (!Number.isInteger(taskUid) || taskUid < 0) {
      throw new SearchError(`Meilisearch ${operation} did not return a taskUid`, { code: 'invalid_response' });
    }
    const key = keyFor('write');
    const deadline = Date.now() + config.taskTimeoutMs;
    const timedOut = () => new SearchError(
      `Meilisearch ${operation} task ${taskUid} did not finish within ${config.taskTimeoutMs}ms`,
      { code: 'task_timeout', taskUid },
    );
    for (;;) {
      const remaining = deadline - Date.now();
      if (remaining <= 0) throw timedOut();
      let task;
      try {
        task = await requestJson('GET', `/tasks/${taskUid}`, {
          key,
          timeoutMs: Math.max(1, Math.min(config.requestTimeoutMs, remaining)),
        });
      } catch (error) {
        if (error instanceof SearchError && error.code === 'timeout' && Date.now() >= deadline) throw timedOut();
        throw error;
      }
      if (!task || typeof task !== 'object' || typeof task.status !== 'string') {
        throw new SearchError(`Meilisearch ${operation} task ${taskUid} returned an invalid status`, {
          code: 'invalid_response', taskUid,
        });
      }
      if (task.status === 'succeeded') return task;
      if (task.status === 'failed' || task.status === 'canceled') {
        const providerCode = typeof task.error?.code === 'string' ? task.error.code : undefined;
        const detail = providerMessage(task.error?.message);
        const reason = task.status === 'failed' ? 'failed' : 'was canceled';
        throw new SearchError(
          `Meilisearch ${operation} task ${taskUid} ${reason}${providerCode ? ` (${providerCode})` : ''}${detail ? `: ${detail}` : ''}`,
          { code: task.status === 'failed' ? 'task_failed' : 'task_canceled', taskUid, providerCode },
        );
      }
      if (task.status !== 'enqueued' && task.status !== 'processing') {
        throw new SearchError(`Meilisearch ${operation} task ${taskUid} reported unknown status "${task.status}"`, {
          code: 'invalid_response', taskUid,
        });
      }
      const pause = Math.min(config.taskPollMs, deadline - Date.now());
      if (pause <= 0) throw timedOut();
      await wait(pause);
    }
  }

  async function setup() {
    assertOpen();
    const key = keyFor('write');
    let info = null;
    try {
      info = await requestJson('GET', `/indexes/${indexPath}`, { key });
    } catch (error) {
      const missing = error instanceof SearchError && error.status === 404
        && (error.providerCode === 'index_not_found' || error.providerCode === undefined);
      if (!missing) throw error;
    }
    if (info === null) {
      const submission = await requestJson('POST', '/indexes', {
        key,
        body: { uid: config.index, primaryKey: 'id' },
      });
      try {
        await waitForTask(submission, 'index creation');
      } catch (error) {
        // A concurrent setup may have created the index between GET and POST.
        const raced = error instanceof SearchError && error.code === 'task_failed'
          && error.providerCode === 'index_already_exists';
        if (!raced) throw error;
      }
    } else {
      if (typeof info !== 'object' || Array.isArray(info)) {
        throw new SearchError('Meilisearch index lookup returned an invalid response', { code: 'invalid_response' });
      }
      if (info.primaryKey && info.primaryKey !== 'id') {
        throw new SearchError(
          `Meilisearch index "${config.index}" uses primary key "${String(info.primaryKey)}"; expected "id"`,
          { code: 'invalid_index' },
        );
      }
      if (!info.primaryKey) {
        const submission = await requestJson('PATCH', `/indexes/${indexPath}`, {
          key,
          body: { primaryKey: 'id' },
        });
        await waitForTask(submission, 'index update');
      }
    }
    const settingsSubmission = await requestJson('PATCH', `/indexes/${indexPath}/settings`, {
      key,
      body: INDEX_SETTINGS,
    });
    await waitForTask(settingsSubmission, 'settings update');
    return { index: config.index };
  }

  async function index(documents) {
    assertOpen();
    const docs = normalizeDocuments(documents);
    const key = keyFor('write');
    if (docs.length === 0) return { indexed: 0 };
    let indexed = 0;
    for (const batch of chunkDocuments(docs)) {
      const submission = await requestJson('POST', `/indexes/${indexPath}/documents`, { key, body: batch });
      await waitForTask(submission, 'document indexing');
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
    for (let i = 0; i < list.length; i += 500) {
      const batch = list.slice(i, i + 500);
      const submission = await requestJson('POST', `/indexes/${indexPath}/documents/delete-batch`, {
        key,
        body: batch,
      });
      await waitForTask(submission, 'document deletion');
      deleted += batch.length;
    }
    return { deleted };
  }

  async function listIds() {
    assertOpen();
    const key = keyFor('write');
    const pageSize = 1000;
    const ids = [];
    let offset = 0;
    for (;;) {
      const data = await requestJson('POST', `/indexes/${indexPath}/documents/fetch`, {
        key,
        body: { fields: ['id'], limit: pageSize, offset },
      });
      if (!data || !Array.isArray(data.results)) {
        throw new SearchError('Meilisearch document fetch returned an invalid response', { code: 'invalid_response' });
      }
      for (const row of data.results) {
        let id;
        try { id = normalizeDocumentId(row?.id); }
        catch {
          throw new SearchError('Meilisearch document fetch returned an invalid document id', { code: 'invalid_response' });
        }
        ids.push(id);
      }
      offset += data.results.length;
      if (ids.length > SEARCH_LIMITS.listedIds) {
        throw new SearchError(`Meilisearch index has more than ${SEARCH_LIMITS.listedIds} documents`, {
          code: 'too_many_documents',
        });
      }
      if (data.results.length === 0) break;
      const total = Number.isInteger(data.total) && data.total >= 0 ? data.total : null;
      if (total !== null ? offset >= total : data.results.length < pageSize) break;
    }
    return ids;
  }

  async function query(text, queryOptions) {
    assertOpen();
    const key = keyFor('read');
    const { q, limit, offset } = normalizeQueryInput(text, queryOptions, { maxLimit: config.maxLimit });
    const data = await requestJson('POST', `/indexes/${indexPath}/search`, {
      key,
      body: {
        q,
        limit,
        offset,
        attributesToRetrieve: ['id', 'title', 'url', 'content'],
        attributesToCrop: ['content'],
        cropLength: 32,
        cropMarker: '…',
        attributesToHighlight: [],
      },
    });
    if (!data || typeof data !== 'object' || !Array.isArray(data.hits)) {
      throw new SearchError('Meilisearch search returned an invalid response', { code: 'invalid_response' });
    }
    const hits = [];
    for (const raw of data.hits) {
      if (hits.length >= limit) break;
      const hit = toSearchHit(raw);
      if (hit) hits.push(hit);
    }
    const total = Number.isInteger(data.estimatedTotalHits) && data.estimatedTotalHits >= 0
      ? data.estimatedTotalHits
      : hits.length;
    return { query: q, hits, total, limit, offset };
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
