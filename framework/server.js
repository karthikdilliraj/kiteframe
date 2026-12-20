// Kiteframe — Bun.serve wrapper: file-based routes + static assets + engine modules.
import path from 'node:path';
import { existsSync, readdirSync, statSync } from 'node:fs';
import { createRouter, NotFound } from './router.js';
import { compress } from './plugins/compress.js';
import { createClientBundler } from './client-bundle.js';

const MIME = {
  '.html': 'text/html; charset=utf-8',
  '.css': 'text/css; charset=utf-8',
  '.js': 'text/javascript; charset=utf-8',
  '.json': 'application/json; charset=utf-8',
  '.svg': 'image/svg+xml',
  '.png': 'image/png',
  '.ico': 'image/x-icon',
};

async function serveFile(abs, root) {
  const norm = path.normalize(abs);
  const normRoot = path.normalize(root);
  if (norm !== normRoot && !norm.startsWith(normRoot + path.sep)) {
    return new Response('Forbidden', { status: 403 });
  }
  const file = Bun.file(norm);
  if (!(await file.exists())) return new Response('Not found', { status: 404 });
  return new Response(file, {
    headers: {
      'content-type': MIME[path.extname(norm)] ?? 'application/octet-stream',
      'cache-control': 'no-store',
    },
  });
}

const escapeHtml = (s) => String(s).replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;');
const DEV_RELOAD_SCRIPT = '<script>(()=>{const es=new EventSource("/__reload");es.onmessage=()=>location.reload();})()</script>';

export async function start(opts = {}) {
  const { dev = false, port = 3005, compression = false, websocket: ws, clientBundle = false, ...routerOpts } = opts;

  // Dev mode: an SSE channel + a respond hook that injects a reload listener
  // into HTML pages, a file watcher that broadcasts changes, and an error
  // overlay for 500s. All local to the server — nothing shipped to prod.
  const devClients = new Set();
  const builtInPlugins = [];
  let startWatcher;
  if (dev) {
    const broadcast = () => {
      for (const controller of devClients) {
        try { controller.enqueue('data: reload\n\n'); } catch { devClients.delete(controller); }
      }
    };
    const watched = ['pages', 'layouts', 'themes', 'components', 'lib', 'plugins'];
    let fingerprint = null;
    const scan = () => {
      let parts = [];
      for (const dir of watched) {
        const abs = path.join(opts.root, dir);
        if (!existsSync(abs)) continue;
        const walk = (d) => {
          for (const entry of readdirSync(d)) {
            const p = path.join(d, entry);
            try {
              if (statSync(p).isDirectory()) walk(p);
              else parts.push(`${p}:${statSync(p).mtimeMs}`);
            } catch { /* file vanished mid-scan */ }
          }
        };
        walk(abs);
      }
      return parts.join('|');
    };
    fingerprint = scan();
    startWatcher = () => setInterval(() => {
      const now = scan();
      if (now !== fingerprint) { fingerprint = now; broadcast(); }
    }, 500);

    builtInPlugins.push({
      name: 'kitekit-dev-reload',
      respond: async (res, info) => {
        if (info.method !== 'GET' || res.status !== 200) return undefined;
        if (!(info.headers?.['content-type'] ?? '').startsWith('text/html')) return undefined;
        const body = await res.text();
        const out = body.includes('</body>')
          ? body.replace('</body>', DEV_RELOAD_SCRIPT + '</body>')
          : body + DEV_RELOAD_SCRIPT;
        return new Response(out, { status: 200, headers: res.headers });
      },
    });
  }
  // Compression is a respond plugin (Bun.serve has no gzip option): it runs
  // after user plugins, so etags hash the UNcompressed body.
  if (compression) builtInPlugins.push(compress());
  if (builtInPlugins.length) routerOpts.plugins = [...(opts.plugins ?? []), ...builtInPlugins];

  const router = await createRouter({ cacheTemplates: !dev, ...routerOpts });
  const repoRoot = path.join(import.meta.dir, '..');
  const clientBundler = clientBundle ? createClientBundler({ root: opts.root }) : null;

  // WebSockets: opts.websocket = { path?, identify?, open?, message?, close?,
  // drain? }. Handshake requests on `path` (or any path) upgrade with
  // identify(req) as ws.data; the callbacks mirror Bun's WebSocketHandlers.
  const serveOptions = {
    port: Number(port),
    maxRequestBodySize: 4_000_000,
    ...(ws ? {
      websocket: {
        open(sock) { ws.open?.(sock); },
        message(sock, message) { ws.message?.(sock, message); },
        close(sock, code, reason) { ws.close?.(sock, code, reason); },
        ...(ws.drain ? { drain(sock) { ws.drain(sock); } } : {}),
      },
    } : {}),
    async fetch(req) {
      const url = new URL(req.url);
      if (ws
        && (req.headers.get('upgrade') ?? '').toLowerCase() === 'websocket'
        && (!ws.path || url.pathname === ws.path)) {
        const data = ws.identify ? await ws.identify(req) : null;
        if (server.upgrade(req, { data })) return undefined;
        return new Response('WebSocket upgrade failed', { status: 400 });
      }
      if (dev && url.pathname === '/__reload') {
        let controller = null;
        return new Response(new ReadableStream({
          start(c) {
            controller = c;
            devClients.add(c);
            c.enqueue(': connected\n\n');
          },
          cancel() { if (controller) devClients.delete(controller); },
        }), { headers: { 'content-type': 'text/event-stream', 'cache-control': 'no-cache', connection: 'keep-alive' } });
      }
      try {
        if (url.pathname.startsWith('/public/')) {
          return await serveFile(path.join(opts.root, url.pathname.slice(1)), opts.root);
        }
        // Theme assets (css, layout images, client runtime modules).
        if (url.pathname.startsWith('/themes/')) {
          return await serveFile(path.join(opts.root, url.pathname.slice(1)), opts.root);
        }
        // Component library assets (css, client island modules).
        if (url.pathname.startsWith('/components/')) {
          return await serveFile(path.join(opts.root, url.pathname.slice(1)), opts.root);
        }
        // Client island entries (and their local imports).
        if (clientBundler && url.pathname.startsWith('/pages/') && url.pathname.endsWith('.islands.js')) {
          // Live bundling: a page entry can import TSX/JSX components and
          // app-installed bare packages (react, react-dom, kiteframe/fine,
          // kiteframe/react/client). Bundled in memory and cached per source
          // fingerprint — no build command or output directory needed.
          let entryPath;
          try { entryPath = decodeURIComponent(url.pathname); } catch { return new Response('Bad request', { status: 400 }); }
          let js;
          try {
            js = await clientBundler.bundle(entryPath);
          } catch (err) {
            if (String(err?.message).includes('only served for pages')) return new Response('Forbidden', { status: 403 });
            throw err;
          }
          if (js !== null) {
            return new Response(js, {
              headers: { 'content-type': 'text/javascript; charset=utf-8', 'cache-control': 'no-store' },
            });
          }
        }
        if ((url.pathname.startsWith('/pages/') && url.pathname.endsWith('.islands.js'))
          || (url.pathname.startsWith('/lib/') && url.pathname.endsWith('.js'))) {
          return await serveFile(path.join(opts.root, url.pathname.slice(1)), opts.root);
        }
        if (url.pathname === '/fine.js') {
          return await serveFile(path.join(repoRoot, 'public', 'fine.js'), repoRoot);
        }
        if (url.pathname.startsWith('/src/') && url.pathname.endsWith('.js')) {
          return await serveFile(path.join(repoRoot, url.pathname.slice(1)), repoRoot);
        }
        return await router.handle(req);
      } catch (err) {
        if (err instanceof NotFound || err?.status === 404) return router.render404(url.pathname);
        if (dev) {
          const body = `<!doctype html><meta charset="utf-8"><title>Kiteframe error</title>
<style>body{max-width:52rem;margin:2rem auto;padding:0 1rem;font:15px/1.5 system-ui,sans-serif}pre{background:#f8f4f4;border:1px solid #eadfdf;padding:1rem;overflow:auto;border-radius:6px}h1{color:#b3372e}</style>
<h1>🪁 render error (dev overlay)</h1><p><code>${escapeHtml(err?.message ?? err)}</code></p><pre>${escapeHtml(err?.stack ?? String(err))}</pre>`;
          return new Response(body, { status: 500, headers: { 'content-type': 'text/html; charset=utf-8' } });
        }
        console.error(err);
        return new Response('Internal server error', { status: 500 });
      }
    },
  };
  let server;
  try {
    server = Bun.serve(serveOptions);
  } catch (error) {
    try {
      await router.close();
    } catch (cleanupError) {
      throw new AggregateError([error, cleanupError], 'Kiteframe server startup and cleanup failed');
    }
    throw error;
  }

  const watcher = startWatcher?.();
  const stop = server.stop.bind(server);
  server.stop = async (force) => {
    clearInterval(watcher);
    for (const client of devClients) {
      try { client.close(); } catch { /* stream already closed */ }
    }
    devClients.clear();
    const stopping = stop(force);
    if (!force) await stopping;
    await router.close();
    await stopping;
  };

  console.log(`🪁 Kiteframe running at http://localhost:${server.port}${dev ? ' (dev, auto-reload)' : ''}`);
  return server;
}