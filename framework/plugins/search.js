// Search plugin — expose one provider-neutral search adapter as ctx.search.
//
//   import { search } from 'kiteframe/framework/plugins/search';
//   import { openMeilisearch } from 'kiteframe/framework/search/meilisearch';
//
//   const adapter = openMeilisearch({ host, index, searchKey });
//   start({ root, plugins: [search(adapter)] });
//
// Only the adapter's public operations are exposed; connection options and
// credentials stay closed over inside the adapter. Like the database plugin,
// ctx.search is attached as a non-enumerable serverContext value, so it is
// available in loaders and actions without participating in page cache keys.

const METHODS = ['query', 'index', 'delete', 'listIds', 'setup'];

export function search(adapter) {
  if (!adapter || typeof adapter !== 'object' || typeof adapter.query !== 'function') {
    throw new TypeError('[Kiteframe] search plugin requires an adapter with a query() method');
  }
  const service = {};
  for (const method of METHODS) {
    if (typeof adapter[method] !== 'function') continue;
    if (method === 'query') {
      service.query = async (...args) => {
        const result = await adapter.query(...args);
        const rawHits = Array.isArray(result?.hits) ? result.hits : [];
        const hits = rawHits
          .filter((hit) => hit && typeof hit === 'object' && !Array.isArray(hit))
          .map((hit) => ({
            id: typeof hit.id === 'string' ? hit.id : String(hit.id ?? ''),
            title: typeof hit.title === 'string' ? hit.title : '',
            url: typeof hit.url === 'string' ? hit.url : '',
            snippet: typeof hit.snippet === 'string' ? hit.snippet : '',
          }));
        return {
          query: typeof result?.query === 'string' ? result.query : String(args[0] ?? ''),
          hits,
          total: Number.isInteger(result?.total) && result.total >= 0 ? result.total : hits.length,
          limit: Number.isInteger(result?.limit) ? result.limit : hits.length,
          offset: Number.isInteger(result?.offset) ? result.offset : 0,
        };
      };
    } else {
      service[method] = (...args) => adapter[method](...args);
    }
  }
  return {
    name: 'search',
    serverContext: { search: Object.freeze(service) },
    close: () => (typeof adapter.close === 'function' ? adapter.close() : undefined),
  };
}
