// ETag plugin — content-addressed caching on top of the page cache.
//
//   plugins: [etag()]
//
// Adds an ETag to GET 200 HTML responses (sha256 of the body) and answers
// If-None-Match with 304 Not Modified. TTL-cached pages are never re-hashed
// per request: the router computes their digest once at store time and hands
// it over invisibly — cached hits stay near-free. Streamed and no-store
// responses are skipped (hashing would defeat streaming).

export function etag({ hashLength = 16 } = {}) {
  return {
    name: 'etag',
    respond: async (res, info) => {
      if (info.method !== 'GET' || res.status !== 200) return undefined;
      const cc = info.headers?.['cache-control'] ?? '';
      if (cc.includes('no-store')) return undefined; // streamed pages & co.
      if (!(info.headers?.['content-type'] ?? '').startsWith('text/html')) return undefined;
      const cachedTag = info.headers?.['x-kitekit-cache-hash'];
      const digest = cachedTag
        || new Bun.CryptoHasher('sha256').update(await res.clone().text()).digest('hex').slice(0, hashLength);
      const cacheControl = cc || 'must-revalidate'; // 304s must revalidate against us
      if ((info.requestHeaders?.['if-none-match'] ?? '').includes(digest)) {
        return new Response(null, { status: 304, headers: { etag: `"${digest}"`, 'cache-control': cacheControl } });
      }
      if (cachedTag) {
        // Cached hit: mutate headers in place, never re-buffer the body.
        res.headers.set('etag', `"${cachedTag}"`);
        res.headers.set('cache-control', cacheControl);
        res.headers.delete('x-kitekit-cache-hash');
        return undefined;
      }
      return { etag: `"${digest}"`, 'cache-control': cacheControl };
    },
  };
}