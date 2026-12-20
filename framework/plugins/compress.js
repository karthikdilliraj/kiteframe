// Compression plugin — gzip for the respond path, using Bun's built-in zlib.
//
//   plugins: [compress()]            // or start({ compression: true })
//
// Compresses eligible 200 responses (text/*, JSON/JS/XML, SVG) when the
// client accepts gzip and the body clears a size floor. Streamed/no-store
// responses are skipped (buffering would defeat streaming); a Vary:
// Accept-Encoding header is added so caches stay correct.

const COMPRESSIBLE = /^(text\/|application\/(json|javascript|xml)|image\/svg\+xml)/i;

export function compress({ minBytes = 1024 } = {}) {
  return {
    name: 'compress',
    respond: async (res, info) => {
      if (info.status !== 200) return undefined;
      const cc = String(info.headers?.['cache-control'] ?? '');
      if (cc.includes('no-store')) return undefined;
      if (!COMPRESSIBLE.test(String(info.headers?.['content-type'] ?? ''))) return undefined;
      if (!String(info.requestHeaders?.['accept-encoding'] ?? '').includes('gzip')) return undefined;
      const body = await res.clone().text();
      if (Buffer.byteLength(body) < minBytes) return undefined;
      const compressed = Bun.gzipSync(body);
      const headers = { ...info.headers };
      headers['content-encoding'] = 'gzip';
      headers['content-length'] = String(compressed.length);
      const vary = String(headers['vary'] ?? '');
      headers['vary'] = vary ? `${vary}, Accept-Encoding` : 'Accept-Encoding';
      delete headers['transfer-encoding'];
      return new Response(compressed, { status: 200, headers });
    },
  };
}