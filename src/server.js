// Demo server on Bun.serve. Bun-only runtime.
//
//   GET  /                 directive playground (driven by query params)
//   GET  /todos            server-rendered todo app (in-memory store)
//   POST /todos/add        add a todo, then redirect (PRG pattern)
//   POST /todos/toggle     toggle a todo
//   POST /todos/delete     delete a todo
//   POST /todos/clear      clear completed todos
//   POST /api/render       { data: { msg } } → rendered HTML
//   GET  /heavy?rows=N     heavy page rendered in a worker, streamed in chunks
//   GET  /style.css        stylesheet

import path from 'node:path';
import { render } from './index.js';
import { hydrateRegion } from './hydrate.js';
import { WorkerPool } from './worker-pool.js';

const ROOT = path.join(import.meta.dir, '..');
const PORT = Number(process.env.PORT || 3000);

// Off-main-thread rendering for heavy pages (streamed back in chunks).
const pool = new WorkerPool(Number(process.env.WORKERS) || undefined);

const HEAVY_TEMPLATE = `<!doctype html>
<html lang="en"><head><meta charset="utf-8"><title>Heavy page · Kiteframe</title></head>
<body><h1 k-text="\`Rows: \${rows.length}\`"></h1>
<table><tbody>
<tr k-for="row in rows"><td k-text="row.i"></td><td k-text="row.name"></td><td k-text="row.email"></td><td k-text="row.score.toFixed(2)"></td></tr>
</tbody></table></body></html>`;

const makeRows = (n) => Array.from({ length: n }, (_, i) => ({
  i, name: `User ${i}`, email: `user${i}@example.com`, score: (i * 7.13) % 100,
}));
const heavyRows = (url) => Math.min(200000, Math.max(1, Number(url.searchParams.get('rows')) || 10000));

const features = [
  { icon: '📦', name: 'k-data', summary: 'Open a data scope for an element and its children. Scopes nest and inherit.' },
  { icon: '✏️', name: 'k-text', summary: 'Interpolate an expression as escaped text content.' },
  { icon: '🔀', name: 'k-if', summary: 'Render the element only when the expression is truthy.' },
  { icon: '🔁', name: 'k-for', summary: 'Repeat an element over arrays or objects, with optional index/key.' },
  { icon: '🔗', name: 'k-bind:attr', summary: 'Bind any attribute to an expression. false removes it, true makes it boolean.' },
  { icon: '👁️', name: 'k-show', summary: 'Toggle visibility by merging display:none into the style attribute.' },
  { icon: '🎨', name: 'k-class', summary: 'Merge truthy keys of an object into the class list.' },
  { icon: '🧩', name: 'k-html', summary: 'Inject raw HTML (trusted content only — not escaped).' },
];

let todos = [
  { id: 1, title: 'Parse HTML into a tree', done: true },
  { id: 2, title: 'Patch k-* directives on the server', done: true },
  { id: 3, title: 'Ship pages with zero client-side JS', done: false },
];
let nextId = 4;

// Initial board state for the client-hydrated drag-and-drop demo. Reordering
// happens in the browser; a reload resets to this server-provided state.
const boardItems = [
  { id: 1, title: 'Parse the template', tag: 'engine', done: true },
  { id: 2, title: 'Compile to a render fn', tag: 'engine', done: true },
  { id: 3, title: 'Hydrate on the client', tag: 'runtime', done: false },
  { id: 4, title: 'Ship drag & drop', tag: 'demo', done: false },
  { id: 5, title: 'Write the tests', tag: 'qa', done: false },
];

const NOT_FOUND_TEMPLATE = `<!doctype html>
<html lang="en"><head><meta charset="utf-8"><title>404 · Kiteframe</title>
<link rel="stylesheet" href="/style.css"></head>
<body><main><section class="card"><h1>404</h1>
<p k-text="'No route matches ' + path"></p>
<p><a href="/">← Back to the demo</a></p></section></main></body></html>`;

const ERROR_TEMPLATE = `<!doctype html>
<html lang="en"><head><meta charset="utf-8"><title>500 · Kiteframe</title>
<link rel="stylesheet" href="/style.css"></head>
<body><main><section class="card"><h1>Render error</h1>
<p>Internal server error</p>
<p><a href="/">← Back to the demo</a></p></section></main></body></html>`;

const template = (name) => Bun.file(path.join(ROOT, 'templates', name)).text();

const HTML_TYPE = 'text/html; charset=utf-8';
const html = (body, status = 200) => new Response(body, {
  status,
  headers: { 'content-type': HTML_TYPE, 'cache-control': 'no-store' },
});
const json = (value, status = 200) => new Response(JSON.stringify(value), {
  status,
  headers: { 'content-type': 'application/json; charset=utf-8' },
});
const redirect = (location) => new Response(null, { status: 303, headers: { location } });

async function fileResponse(file, type) {
  const f = Bun.file(file);
  if (!(await f.exists())) return new Response('Not found', { status: 404 });
  return new Response(f, { headers: { 'content-type': type, 'cache-control': 'no-store' } });
}

// Streams a heavy render from the worker pool with backpressure: when the
// stream's buffer is full, the worker is paused until the consumer pulls again.
function heavyResponse(rows) {
  const data = { rows: makeRows(rows) };
  const encoder = new TextEncoder();
  let drain = null;
  let resume = null;
  const release = () => {
    const resolve = resume;
    drain = resume = null;
    resolve?.();
  };
  const abort = new AbortController();

  const stream = new ReadableStream({
    start(controller) {
      pool.run(HEAVY_TEMPLATE, data, (chunk) => {
        if (abort.signal.aborted) return true;
        try { controller.enqueue(encoder.encode(chunk)); }
        catch (err) { abort.abort(err); return true; }
        if (abort.signal.aborted || controller.desiredSize > 0) return true;
        return drain ??= new Promise((resolve) => { resume = resolve; });
      }, { signal: abort.signal })
        .then(() => { try { controller.close(); } catch { /* already closed */ } })
        .catch((err) => { if (abort.signal.aborted) return; console.error('[heavy] render failed:', err); try { controller.error(err); } catch { /* ignore */ } });
    },
    pull: release,
    cancel() { abort.abort(); release(); },
  }, { highWaterMark: 4 });

  return new Response(stream, {
    headers: { 'content-type': HTML_TYPE, 'cache-control': 'no-store' },
  });
}

const server = Bun.serve({
  port: PORT,
  maxRequestBodySize: 1_000_000,
  async fetch(req) {
    const url = new URL(req.url);
    const route = `${req.method} ${url.pathname}`;

    try {
      if (route === 'GET /') {
        const query = Object.fromEntries(url.searchParams);
        const body = render(await template('index.html'), {
          query,
          features,
          banner: '<strong>k-html</strong> injects <em>raw</em> HTML — trusted content only.',
          serverRows: [
            { label: 'Runtime', value: `Bun ${Bun.version}` },
            { label: 'Uptime', value: `${Math.round(process.uptime())}s` },
            { label: 'Memory (RSS)', value: `${Math.round(process.memoryUsage().rss / 1048576)} MB` },
            { label: 'Rendered at', value: new Date().toISOString() },
          ],
        });
        return html(body);
      }

      if (route === 'GET /todos') {
        return html(render(await template('todos.html'), { todos }));
      }

      if (route === 'GET /board') {
        const component = await template('board-component.html');
        const hydrate = url.searchParams.get('hydrate') === 'markers' ? 'markers' : undefined;
        const region = hydrateRegion('board', component, { items: boardItems, query: '', tag: '' }, hydrate ? { hydrate } : {});
        return html(render(await template('board.html'), { region }));
      }

      if (route === 'GET /heavy') return heavyResponse(heavyRows(url));

      // Same page rendered synchronously on the main thread — benchmark baseline.
      if (route === 'GET /heavy-sync') {
        return html(render(HEAVY_TEMPLATE, { rows: makeRows(heavyRows(url)) }));
      }

      if (route === 'POST /todos/add') {
        const form = new URLSearchParams(await req.text());
        const title = (form.get('title') ?? '').trim().slice(0, 200);
        if (title) todos.push({ id: nextId++, title, done: false });
        return redirect('/todos');
      }

      if (route === 'POST /todos/toggle') {
        const id = Number(new URLSearchParams(await req.text()).get('id'));
        const todo = todos.find((t) => t.id === id);
        if (todo) todo.done = !todo.done;
        return redirect('/todos');
      }

      if (route === 'POST /todos/delete') {
        const id = Number(new URLSearchParams(await req.text()).get('id'));
        todos = todos.filter((t) => t.id !== id);
        return redirect('/todos');
      }

      if (route === 'POST /todos/clear') {
        todos = todos.filter((t) => !t.done);
        return redirect('/todos');
      }

      if (route === 'GET /style.css') {
        return fileResponse(path.join(ROOT, 'public/style.css'), 'text/css; charset=utf-8');
      }

      if (route === 'GET /board.js' || route === 'GET /fine.js') {
        return fileResponse(path.join(ROOT, 'public', url.pathname.slice(1)), 'text/javascript; charset=utf-8');
      }

      // Serve the engine ES modules to the browser (the runtime imports them).
      if (req.method === 'GET' && url.pathname.startsWith('/src/') && url.pathname.endsWith('.js')) {
        const srcRoot = path.join(ROOT, 'src');
        const file = path.join(srcRoot, path.normalize(url.pathname.slice('/src/'.length)));
        if (file.startsWith(srcRoot + path.sep)) {
          return fileResponse(file, 'text/javascript; charset=utf-8');
        }
      }

      if (route === 'GET /favicon.ico') return new Response(null, { status: 204 });

      if (route === 'POST /api/render') {
        let payload;
        try { payload = await req.json(); }
        catch { return json({ error: 'Invalid JSON body' }, 400); }
        if (!payload || typeof payload.data?.msg !== 'string' || Object.hasOwn(payload, 'template')) {
          return json({ error: 'Expected { data: { msg: string } }' }, 400);
        }
        return html(render('<p k-text="msg"></p>', { msg: payload.data.msg }));
      }

      return html(render(NOT_FOUND_TEMPLATE, { path: url.pathname }), 404);
    } catch (err) {
      console.error(err);
      return html(render(ERROR_TEMPLATE), 500);
    }
  },
  error(err) {
    console.error(err);
    return new Response('Internal error', { status: 500 });
  },
});

console.log(`🪁 Kiteframe demo running at http://localhost:${server.port} (Bun ${Bun.version})`);
console.log('   /        directive playground');
console.log('   /todos   server-rendered todo app');
console.log('   /board   hydrated drag & drop');
console.log('   POST /api/render  { data: { msg } } → HTML');