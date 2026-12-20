// Server-rendered docs search. Uses ctx.search when the opt-in search
// plugin is configured (Meilisearch, Typesense or Elasticsearch); otherwise
// (including static export) it renders a friendly unconfigured state without
// touching a search service.

const MAX_QUERY = 256;
const RESULT_LIMIT = 10;

const safeUrl = (value) => {
  if (typeof value !== 'string') return null;
  const url = value.trim();
  if (!url || url.length > 2048 || /[\u0000-\u001f\u007f\\]/.test(url)) return null;
  if (url.startsWith('/')) return url.startsWith('//') ? null : url;
  try {
    const parsed = new URL(url);
    return (parsed.protocol === 'http:' || parsed.protocol === 'https:') && !parsed.username && !parsed.password
      ? url
      : null;
  } catch {
    return null;
  }
};

const cleanQuery = (value) => {
  if (typeof value !== 'string') return '';
  return value.replace(/[\u0000-\u001f\u007f]/g, ' ').replace(/\s+/g, ' ').trim();
};

const sanitizeHits = (result) => {
  const hits = [];
  const rawHits = Array.isArray(result?.hits) ? result.hits : [];
  for (const hit of rawHits) {
    if (hits.length >= RESULT_LIMIT) break;
    if (!hit || typeof hit !== 'object') continue;
    const title = typeof hit.title === 'string' ? hit.title : '';
    const url = safeUrl(hit.url);
    if (!title || !url) continue;
    hits.push({
      id: typeof hit.id === 'string' ? hit.id : '',
      title,
      url,
      snippet: typeof hit.snippet === 'string' ? hit.snippet : '',
    });
  }
  return hits;
};

export async function loader({ request, query, ctx }) {
  const path = new URL(request.url).pathname;
  const normalized = cleanQuery(query?.q);
  const tooLong = normalized.length > MAX_QUERY;
  const q = tooLong ? normalized.slice(0, MAX_QUERY) : normalized;
  const base = {
    title: 'Search',
    path,
    q,
    hits: [],
    total: 0,
    summary: '',
    message: '',
  };

  const service = ctx?.search;
  if (typeof service?.query !== 'function') {
    return { ...base, state: 'unconfigured' };
  }
  if (tooLong) {
    return {
      ...base,
      state: 'error',
      message: `Search queries are limited to ${MAX_QUERY} characters. Please shorten your search.`,
    };
  }
  if (!q) return { ...base, state: 'idle' };

  let result;
  try {
    result = await service.query(q, { limit: RESULT_LIMIT });
  } catch {
    return {
      ...base,
      state: 'error',
      message: 'Search is temporarily unavailable. Please try again.',
    };
  }
  const hits = sanitizeHits(result);
  const reportedTotal = Number.isInteger(result?.total) && result.total >= 0 ? result.total : hits.length;
  const total = Math.min(Math.max(reportedTotal, hits.length), 100_000);
  if (!hits.length) return { ...base, state: 'empty', total: 0 };
  const noun = total === 1 ? 'result' : 'results';
  const summary = total > hits.length
    ? `Showing ${hits.length} of about ${total} results for “${q}”`
    : `${total} ${noun} for “${q}”`;
  return { ...base, state: 'results', hits, total, summary };
}
