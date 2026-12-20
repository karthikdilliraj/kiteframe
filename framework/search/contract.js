// Provider-neutral search contract helpers.
//
// Adapters receive and return only plain, validated data. Keeping the contract
// here means a future Typesense or Elasticsearch adapter can reuse the same
// document/query bounds without inheriting any engine-specific behaviour.

export class SearchError extends Error {
  constructor(message, { code = 'search_error', status, providerCode, taskUid, cause } = {}) {
    super(message, cause !== undefined ? { cause } : undefined);
    this.name = 'SearchError';
    this.code = code;
    if (status !== undefined) this.status = status;
    if (providerCode !== undefined) this.providerCode = providerCode;
    if (taskUid !== undefined) this.taskUid = taskUid;
  }
}

export const SEARCH_LIMITS = Object.freeze({
  id: 128,
  title: 500,
  url: 2048,
  heading: 300,
  headings: 100,
  anchors: 100,
  content: 100_000,
  query: 256,
  defaultLimit: 10,
  maxLimit: 20,
  maxOffset: 1000,
  deleteIds: 5000,
  batchDocuments: 100,
  batchBytes: 1_000_000,
  listedIds: 10_000,
});

const ID_PATTERN = /^[A-Za-z0-9_-]{1,128}$/;
const CONTROL_CHARS = /[\u0000-\u0008\u000b\u000c\u000e-\u001f\u007f]/;
const WHITESPACE_CONTROL = /[\u0000-\u001f\u007f]/g;
const DOCUMENT_FIELDS = new Set(['id', 'title', 'url', 'content', 'body', 'headings', 'anchors']);

const fail = (message) => { throw new TypeError(message); };

const isRecord = (value) => value !== null && typeof value === 'object' && !Array.isArray(value);

const normalizeText = (value, label, max, { collapse = false } = {}) => {
  if (typeof value !== 'string') fail(`${label} must be a string`);
  if (CONTROL_CHARS.test(value)) fail(`${label} contains unsupported control characters`);
  let out = value.trim();
  if (collapse) out = out.replace(/\s+/g, ' ');
  if (!out) fail(`${label} must not be empty`);
  if (out.length > max) fail(`${label} must be at most ${max} characters`);
  return out;
};

// Document ids are stable identities. Restrict them to the portable subset
// accepted by Meilisearch (alphanumerics, hyphens, underscores) so every
// adapter can use the same ids without engine-specific rewriting.
export function normalizeDocumentId(value, label = 'document id') {
  if (typeof value !== 'string' || !ID_PATTERN.test(value)) {
    fail(`${label} must match /^[A-Za-z0-9_-]{1,128}$/`);
  }
  return value;
}

export function isSafeSearchUrl(value) {
  if (typeof value !== 'string') return false;
  const url = value.trim();
  if (!url || url.length > SEARCH_LIMITS.url) return false;
  if (/[\u0000-\u001f\u007f\\]/.test(url)) return false;
  if (url.startsWith('/')) return !url.startsWith('//');
  try {
    const parsed = new URL(url);
    return (parsed.protocol === 'http:' || parsed.protocol === 'https:') && !parsed.username && !parsed.password;
  } catch {
    return false;
  }
}

export function normalizeSearchUrl(value, label = 'document url') {
  if (typeof value !== 'string') fail(`${label} must be a string`);
  const url = value.trim();
  if (!isSafeSearchUrl(url)) {
    fail(`${label} must be a root-relative path or an http(s) URL without credentials`);
  }
  return url;
}

const normalizeHeadings = (value) => {
  if (value === undefined) return [];
  if (!Array.isArray(value)) fail('document headings must be an array of strings');
  if (value.length > SEARCH_LIMITS.headings) {
    fail(`document headings must contain at most ${SEARCH_LIMITS.headings} entries`);
  }
  return value.map((heading, i) =>
    normalizeText(heading, `document headings[${i}]`, SEARCH_LIMITS.heading, { collapse: true }));
};

const normalizeAnchors = (value, documentUrl) => {
  if (value === undefined) return [];
  if (!Array.isArray(value)) fail('document anchors must be an array of URLs');
  if (value.length > SEARCH_LIMITS.anchors) {
    fail(`document anchors must contain at most ${SEARCH_LIMITS.anchors} entries`);
  }
  const seen = new Set();
  const out = [];
  for (const [i, raw] of value.entries()) {
    const label = `document anchors[${i}]`;
    if (typeof raw !== 'string') fail(`${label} must be a string`);
    const anchor = raw.trim();
    if (!isSafeSearchUrl(anchor)) fail(`${label} must be a root-relative path or an http(s) URL`);
    if (!anchor.includes('#')) fail(`${label} must include a URL fragment`);
    if (anchor.startsWith('/')) {
      const hash = anchor.indexOf('#');
      const base = anchor.slice(0, hash);
      const target = documentUrl.startsWith('/') ? documentUrl.split('#')[0] : documentUrl;
      if (base !== target) fail(`${label} must point at the document URL`);
    }
    if (!seen.has(anchor)) { seen.add(anchor); out.push(anchor); }
  }
  return out;
};

export function normalizeDocument(document, label = 'document') {
  if (!isRecord(document)) fail(`${label} must be an object`);
  for (const key of Object.keys(document)) {
    if (!DOCUMENT_FIELDS.has(key)) fail(`${label} has unsupported field "${key}"`);
  }
  if (Object.hasOwn(document, 'content') && Object.hasOwn(document, 'body')) {
    fail(`${label} cannot define both content and body`);
  }
  const id = normalizeDocumentId(document.id, `${label} id`);
  const title = normalizeText(document.title, `${label} title`, SEARCH_LIMITS.title, { collapse: true });
  const url = normalizeSearchUrl(document.url, `${label} url`);
  const content = normalizeText(
    Object.hasOwn(document, 'content') ? document.content : document.body,
    `${label} content`,
    SEARCH_LIMITS.content,
  );
  const headings = normalizeHeadings(document.headings);
  const anchors = normalizeAnchors(document.anchors, url);
  return { id, title, url, content, headings, anchors };
}

export function normalizeDocuments(documents) {
  if (!Array.isArray(documents)) fail('Indexing requires an array of documents');
  const seen = new Set();
  const out = new Array(documents.length);
  for (let i = 0; i < documents.length; i++) {
    const doc = normalizeDocument(documents[i], `document[${i}]`);
    if (seen.has(doc.id)) fail(`Duplicate document id "${doc.id}" in indexing batch`);
    seen.add(doc.id);
    out[i] = doc;
  }
  return out;
}

export function normalizeIds(ids) {
  if (!Array.isArray(ids)) fail('Deleting documents requires an array of ids');
  if (ids.length > SEARCH_LIMITS.deleteIds) {
    fail(`Cannot delete more than ${SEARCH_LIMITS.deleteIds} ids at once`);
  }
  const seen = new Set();
  const out = [];
  for (let i = 0; i < ids.length; i++) {
    const id = normalizeDocumentId(ids[i], `ids[${i}]`);
    if (!seen.has(id)) { seen.add(id); out.push(id); }
  }
  return out;
}

const QUERY_OPTIONS = new Set(['limit', 'offset']);

export function normalizeQueryInput(text, options = {}, { maxLimit = SEARCH_LIMITS.maxLimit, maxOffset = SEARCH_LIMITS.maxOffset } = {}) {
  if (typeof text !== 'string') fail('Search query must be a string');
  const q = text.replace(WHITESPACE_CONTROL, ' ').replace(/\s+/g, ' ').trim();
  if (!q) fail('Search query must not be empty');
  if (q.length > SEARCH_LIMITS.query) fail(`Search query must be at most ${SEARCH_LIMITS.query} characters`);
  if (!isRecord(options)) fail('Search options must be an object');
  for (const key of Object.keys(options)) {
    if (!QUERY_OPTIONS.has(key)) fail(`Unsupported search option "${key}"`);
  }
  const limit = options.limit ?? SEARCH_LIMITS.defaultLimit;
  if (!Number.isInteger(limit) || limit < 1 || limit > maxLimit) {
    fail(`Search limit must be an integer between 1 and ${maxLimit}`);
  }
  const offset = options.offset ?? 0;
  if (!Number.isInteger(offset) || offset < 0 || offset > maxOffset) {
    fail(`Search offset must be an integer between 0 and ${maxOffset}`);
  }
  return { q, limit, offset };
}

export function chunkDocuments(documents, maxDocs = SEARCH_LIMITS.batchDocuments, maxBytes = SEARCH_LIMITS.batchBytes) {
  const batches = [];
  let current = [];
  let bytes = 2; // JSON array brackets
  const encoder = new TextEncoder();
  for (const doc of documents) {
    const docBytes = encoder.encode(JSON.stringify(doc)).length + 1;
    if (current.length && (current.length >= maxDocs || bytes + docBytes > maxBytes)) {
      batches.push(current);
      current = [];
      bytes = 2;
    }
    current.push(doc);
    bytes += docBytes;
    if (current.length >= maxDocs || bytes >= maxBytes) {
      batches.push(current);
      current = [];
      bytes = 2;
    }
  }
  if (current.length) batches.push(current);
  return batches;
}
