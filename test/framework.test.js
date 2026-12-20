import { test } from 'bun:test';
import assert from 'node:assert/strict';
import { mkdtempSync, mkdirSync, rmSync, writeFileSync } from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { createRouter, NotFound, toRoute } from '../framework/router.js';
import { start } from '../framework/server.js';

const makeApp = async (files, routerOpts = {}) => {
  const dir = mkdtempSync(path.join(os.tmpdir(), 'kitekit-test-'));
  for (const [rel, content] of Object.entries(files)) {
    const p = path.join(dir, rel);
    mkdirSync(path.dirname(p), { recursive: true });
    writeFileSync(p, content);
  }
  return { dir, router: await createRouter({ root: dir, ...routerOpts }) };
};

const get = (router, p) => router.handle(new Request(`http://test.local${p}`));
const post = (router, p, body) => router.handle(new Request(`http://test.local${p}`, { method: 'POST', body }));
const text = async (res) => {
  assert.ok(res instanceof Response);
  return await res.text();
};

test('routes an index page through its loader and the default layout', async () => {
  const { router } = await makeApp({
    'layouts/default.html': '<html><head><title k-text="title"></title></head><body><main k-html="children"></main></body></html>',
    'pages/index.html': '<h1 k-text="greeting"></h1>',
    'pages/index.loader.js': 'export const loader = ({ query }) => ({ greeting: query.name ? "Hi " + query.name : "Hi" });',
  });
  const html = await text(await get(router, '/?name=Ada'));
  assert.ok(html.includes('<h1>Hi Ada</h1>'));
  assert.ok(html.includes('<main>'));
  assert.ok(html.includes('<title>Kiteframe</title>')); // default title fallback
});

test('dynamic segments pass params to the loader and 404 on null', async () => {
  const { router } = await makeApp({
    'pages/items/[id].html': '<p k-text="name"></p>',
    'pages/items/[id].loader.js': 'export const loader = ({ params }) => params.id === "7" ? { name: "seven" } : null;',
  });
  const html = await text(await get(router, '/items/7'));
  assert.ok(html.includes('<p>seven</p>'));
  await assert.rejects(get(router, '/items/9'), NotFound);
});

test('nested _layout.html files wrap innermost-first', async () => {
  const { router } = await makeApp({
    'layouts/default.html': '<main k-html="children"></main>',
    'pages/_layout.html': '<div class="root" k-html="children"></div>',
    'pages/items/_layout.html': '<section class="items" k-html="children"></section>',
    'pages/items/a.html': '<h1>deep</h1>',
  });
  const html = await text(await get(router, '/items/a'));
  const i = html.indexOf('<section class="items">');
  const j = html.indexOf('<div class="root">');
  const k = html.indexOf('<h1>deep</h1>');
  assert.ok(i !== -1 && j !== -1 && k !== -1, 'all layers present');
  assert.ok(j < i && i < k, 'root wraps items wraps page');
});

test('actions mutate state and redirect (PRG)', async () => {
  const { router } = await makeApp({
    'lib/todos.js': 'export let todos = ["a"]; export const add = (t) => todos.push(t); export const list = () => [...todos];',
    'pages/todos.html': '<ul><li k-for="t in todos" k-text="t"></li></ul>',
    'pages/todos.loader.js': "import { list } from '../lib/todos.js'; export const loader = () => ({ todos: list() });",
    'pages/todos.action.js': "import { add } from '../lib/todos.js'; export const action = ({ form }) => { add(form.get('title')); return '/todos'; };",
  });
  const res = await post(router, '/todos', 'title=hello');
  assert.equal(res.status, 303);
  assert.equal(res.headers.get('location'), '/todos');
  const html = await text(await get(router, '/todos'));
  assert.ok(html.includes('<li>hello</li>'));
});

test('the 404 page renders when present', async () => {
  const { router } = await makeApp({
    'pages/404.html': '<h1>gone</h1><p k-text="path"></p>',
  });
  const res = await router.render404('/nope');
  assert.equal(res.status, 404);
  const html = await res.text();
  assert.ok(html.includes('<h1>gone</h1>'));
  assert.ok(html.includes('/nope'));
});

test('POST without an action module is not allowed', async () => {
  const { router } = await makeApp({ 'pages/todos.html': '<p>x</p>' });
  await assert.rejects(post(router, '/todos', 'a=1'), NotFound);
});

test('k-hydrate islands are replaced by SSR region + payload + client entry', async () => {
  const { router } = await makeApp({
    'layouts/default.html': '<html><body><main k-html="children"></main></body></html>',
    'pages/index.html': '<div k-hydrate="counter" k-with="{ count }"><button k-on:click="inc()">+</button><span k-text="count"></span></div>',
    'pages/index.loader.js': 'export const loader = () => ({ count: 0 });',
    'pages/index.islands.js': 'import { defineFine, bootFine } from "/fine.js"; defineFine("counter", {}); bootFine();',
  });
  const html = await text(await get(router, '/'));
  assert.ok(html.includes('data-kite="counter"'));
  assert.ok(!html.includes('k-hydrate'));
  assert.ok(html.includes('<span>0</span>')); // SSR of island content
  assert.ok(html.includes('data-k-on-click="inc()"')); // preserved for the client
  assert.ok(html.includes('<script type="module" src="/pages/index.islands.js"></script>'));

  const payload = html.match(/data-kite-state="kite-1">([\s\S]*?)<\/script>/)[1];
  const { template, data } = JSON.parse(payload);
  assert.ok(template.includes('k-on:click')); // directives kept for hydration
  assert.deepEqual(data, { count: 0 });
});

test('pages without k-hydrate use the plain path (no payload, no entry)', async () => {
  const { router } = await makeApp({ 'pages/index.html': '<p>plain</p>' });
  const html = await text(await get(router, '/'));
  assert.ok(html.includes('<p>plain</p>'));
  assert.ok(!html.includes('data-kite'));
  assert.ok(!html.includes('islands.js'));
});

test('theme plugin: css + layout + partials + SSR magics', async () => {
  const { router } = await makeApp({
    'themes/default/index.js': 'export default { css: ["style.css"], layout: "layout.html", partials: { nav: "partials/nav.html" }, magics: { $theme: () => ({ label: "Default" }) } };',
    'themes/default/layout.html': '<html><head></head><body><k-include name="nav"></k-include><main k-html="children"></main></body></html>',
    'themes/default/partials/nav.html': '<nav><span k-text="$theme.label"></span></nav>',
    'pages/index.html': '<p>home</p>',
  });
  const html = await text(await get(router, '/'));
  assert.ok(html.includes('<span>Default</span>')); // partial + SSR magic
  assert.ok(html.includes('<nav>'));
  assert.ok(html.includes('<main><p>home</p></main>'));
  assert.ok(html.includes('<link rel="stylesheet" href="/themes/default/style.css">'));
  assert.ok(!html.includes('k-include'));
});

test('?theme= override swaps the theme plugin', async () => {
  const { router } = await makeApp({
    'themes/default/index.js': 'export default { layout: "l.html", magics: { $label: () => "Default" } };',
    'themes/default/l.html': '<main><p k-text="$label"></p></main>',
    'themes/dark/index.js': 'export default { layout: "../default/l.html", magics: { $label: () => "Dark" } };',
    'pages/index.html': '<p>x</p>',
  });
  const light = await text(await get(router, '/'));
  const dark = await text(await get(router, '/?theme=dark'));
  assert.ok(light.includes('<p>Default</p>'));
  assert.ok(dark.includes('<p>Dark</p>'));
});

test('k-with passes a child scope to a partial', async () => {
  const { router } = await makeApp({
    'themes/default/index.js': 'export default { partials: { card: "card.html" } };',
    'themes/default/card.html': '<div><strong k-text="name"></strong><p k-text="desc"></p></div>',
    'pages/index.html': '<main><k-include name="card" k-with="item"></k-include></main>',
    'pages/index.loader.js': 'export const loader = () => ({ item: { name: "Kite", desc: "SSR" } });',
  });
  const html = await text(await get(router, '/'));
  assert.ok(html.includes('<strong>Kite</strong>'));
  assert.ok(html.includes('<p>SSR</p>'));
});

test('theme runtime loads before the islands entry', async () => {
  const { router } = await makeApp({
    'themes/default/index.js': 'export default { runtime: "runtime.js", store: { theme: "default" } };',
    'pages/index.html': '<div k-hydrate="x" k-with="{ n }"><span k-text="n"></span></div>',
    'pages/index.loader.js': 'export const loader = () => ({ n: 1 });',
    'pages/index.islands.js': 'import { defineFine, bootFine } from "/fine.js"; defineFine("x", {}); bootFine();',
  });
  const html = await text(await get(router, '/'));
  const rt = html.indexOf('src="/themes/default/runtime.js"');
  const ie = html.indexOf('src="/pages/index.islands.js"');
  assert.ok(rt !== -1 && ie !== -1 && rt < ie, 'theme runtime loads before islands entry');
});

test('page metadata overrides the outer layout (app shell or none)', async () => {
  const { router } = await makeApp({
    'themes/default/index.js': 'export default { layout: "theme-shell.html" };',
    'themes/default/theme-shell.html': '<theme-header></theme-header><main k-html="children"></main>',
    'layouts/default.html': '<app-shell><main k-html="children"></main></app-shell>',
    'pages/a.html': '<p>a</p>',
    'pages/a.page.js': 'export default { layout: "app" };',
    'pages/b.html': '<p>b</p>',
    'pages/b.page.js': 'export default { layout: false };',
  });
  const a = await text(await get(router, '/a'));
  assert.ok(a.includes('<app-shell>'));
  assert.ok(!a.includes('<theme-header>'));
  const b = await text(await get(router, '/b'));
  assert.ok(b.includes('<p>b</p>'));
  assert.ok(!b.includes('<app-shell>') && !b.includes('k-html'));
});

test('k-defer sections render via the worker pool', async () => {
  const { router } = await makeApp({
    'pages/index.html': '<main><div k-defer="d1"><p k-text="msg"></p></div></main>',
    'pages/index.loader.js': 'export const loader = () => ({ msg: "from worker" });',
  });
  try {
    const html = await text(await get(router, '/'));
    assert.ok(html.includes('<main><div><p>from worker</p></div></main>'));
    assert.ok(!html.includes('k-defer'));
  } finally {
    await router.close?.();
  }
});

test('middleware can short-circuit and extend loader context', async () => {
  const calls = [];
  const { router } = await makeApp(
    {
      'pages/index.html': '<p k-text="user"></p>',
      'pages/index.loader.js': 'export const loader = ({ ctx }) => ({ user: ctx.user ?? "anon" });',
    },
    {
      middleware: [
        async (req, info) => { calls.push('one'); return { user: 'ada' }; },
        async (req, info) => { calls.push('two'); if (info.pathname === '/blocked') return new Response('no', { status: 401 }); },
      ],
    },
  );
  const html = await text(await get(router, '/'));
  assert.ok(html.includes('<p>ada</p>'));
  assert.deepEqual(calls, ['one', 'two']);
  const blocked = await get(router, '/blocked');
  assert.equal(blocked.status, 401);
});

test('path-scoped middleware and toRoute fallthrough', async () => {
  const calls = [];
  const { router } = await makeApp(
    {
      'pages/index.html': '<p k-text="user"></p>',
      'pages/index.loader.js': 'export const loader = ({ ctx }) => ({ user: ctx.user ?? "anon" });',
    },
    {
      middleware: [
        async () => { calls.push('ctx'); return { user: 'ada' }; },
        async () => { calls.push('skip'); return toRoute; }, // skip the rest, go to route
        async () => { calls.push('never'); },
      ],
    },
  );
  const html = await text(await get(router, '/'));
  assert.ok(html.includes('<p>ada</p>'));
  assert.deepEqual(calls, ['ctx', 'skip']);

  const { router: scoped } = await makeApp(
    { 'pages/admin.html': '<p>a</p>' },
    { middleware: [{ path: '/admin', handler: async (req, info) => { calls.length = 0; calls.push(info.pathname); } }] },
  );
  calls.length = 0;
  await assert.rejects(get(scoped, '/other'), NotFound); // out of scope → skipped, then 404
  assert.deepEqual(calls, []);
  await get(scoped, '/admin');
  assert.deepEqual(calls, ['/admin']);
});

test('stream pages return a readable stream with the shell around worker content', async () => {
  const { router } = await makeApp({
    'layouts/default.html': '<html><head></head><body><main k-html="children"></main></body></html>',
    'pages/index.html': '<p k-text="x"></p>',
    'pages/index.loader.js': 'export const loader = () => ({ x: "hi" });',
    'pages/index.page.js': 'export default { stream: true };',
  });
  try {
    const res = await get(router, '/');
    assert.equal(res.headers.get('content-type'), 'text/html; charset=utf-8');
    assert.ok(res.body && typeof res.body.getReader === 'function', 'body is a stream');
    const html = await res.text();
    assert.ok(html.includes('<main><p>hi</p></main>'));
    assert.ok(html.includes('<html>') && html.includes('</body></html>'));
  } finally {
    await router.close?.();
  }
});

test('page caching serves the same HTML within the TTL', async () => {
  const { router } = await makeApp({
    'pages/index.html': '<p k-text="count"></p>',
    'pages/index.loader.js': 'export let n = 0; export const loader = () => ({ count: ++n });',
    'pages/index.page.js': 'export default { cache: 60 };',
  });
  const first = await text(await get(router, '/'));
  const second = await text(await get(router, '/'));
  assert.ok(first.includes('<p>1</p>'));
  assert.equal(second, first); // cached
  await router.clearCache();
  const third = await text(await get(router, '/'));
  assert.ok(third.includes('<p>2</p>'));
  const other = await text(await get(router, '/?x=1'));
  assert.ok(other.includes('<p>3</p>')); // different query → miss
});

test('middleware can attach a database to ctx, on cached pages too', async () => {
  // A circular, non-JSON-serializable handle — the worst case for cache keys.
  const db = { query: () => ({ all: () => ['row'] }) };
  db.self = db;
  let attaches = 0;
  const { router } = await makeApp(
    {
      'pages/index.html': '<p k-text="rows.length"></p>',
      'pages/index.loader.js': 'export const loader = ({ ctx }) => ({ rows: ctx.db.query().all() });',
      'pages/index.page.js': 'export default { cache: 60 };',
    },
    { middleware: [async () => { attaches += 1; return { db }; }] },
  );
  const first = await text(await get(router, '/'));
  assert.ok(first.includes('<p>1</p>'), first);
  const second = await text(await get(router, '/'));
  assert.equal(second, first, 'cache hit works despite the circular ctx value');
});

test('theme components render partials, inject css, and validate k-with props', async () => {
  const warns = [];
  const orig = console.warn;
  console.warn = (...args) => warns.push(args.join(' '));
  try {
    const { router } = await makeApp({
      'components/box/index.js': 'export default { partial: "box.html", css: ["box.css"], props: { title: "string", "size?": ["sm", "lg"] } };',
      'components/box/box.html': '<div class="box"><h3 k-text="title"></h3></div>',
      'components/box/box.css': '.box { border: 1px solid red; }',
      'themes/default/index.js': 'export default { components: ["box"] };',
      'layouts/default.html': '<html><head></head><body><main k-html="children"></main></body></html>',
      'pages/index.html': [
        '<k-include name="box" k-with="{ title: \'ok\', size: \'sm\' }"></k-include>',
        '<k-include name="box" k-with="{ title: 7, size: \'md\', extra: 1 }"></k-include>',
        '<k-include name="box" k-with="{ size: \'sm\' }"></k-include>',
      ].join(''),
      'pages/index.loader.js': 'export const loader = () => ({});',
    });
    const html = await text(await get(router, '/'));
    assert.ok(html.includes('<div class="box"><h3>ok</h3></div>'));
    assert.ok(html.includes('<div class="box"><h3>7</h3></div>'), 'wrong type still renders (warning only)');
    assert.ok(html.includes('href="/components/box/box.css"'), 'component css linked');
    assert.ok(warns.some((w) => w.includes('prop "title" expects string, got 7')));
    assert.ok(warns.some((w) => w.includes('prop "size" expects one of ["sm", "lg"], got "md"')));
    assert.ok(warns.some((w) => w.includes('unknown prop "extra"')));
    assert.ok(warns.some((w) => w.includes('missing prop "title"')));
    assert.ok(!warns.some((w) => w.includes('missing prop "size"')), 'optional prop isn\'t required');
  } finally {
    console.warn = orig;
  }
});

test('component islands load after runtime and before the page entry', async () => {
  const orig = console.warn;
  console.warn = () => {}; // silence "no entry" style noise if any
  try {
    const { router } = await makeApp({
      'components/btn/index.js': 'export default { island: { name: "k-btn", file: "island.js" } };',
      'components/btn/island.js': 'export default 1;',
      'themes/default/index.js': 'export default { components: ["btn"], runtime: "runtime.js" };',
      'themes/default/runtime.js': 'export default 1;',
      'pages/index.html': '<div k-hydrate="k-btn" k-with="{ n }"><span k-text="n"></span></div>',
      'pages/index.loader.js': 'export const loader = () => ({ n: 1 });',
      'pages/index.islands.js': 'import { defineFine, bootFine } from "/fine.js"; defineFine("k-btn", {}); bootFine();',
    });
    const html = await text(await get(router, '/'));
    const rt = html.indexOf('src="/themes/default/runtime.js"');
    const ci = html.indexOf('src="/components/btn/island.js"');
    const ie = html.indexOf('src="/pages/index.islands.js"');
    assert.ok(rt !== -1 && ci !== -1 && ie !== -1, 'all three scripts present');
    assert.ok(rt < ci && ci < ie, 'runtime < component island < page entry');
  } finally {
    console.warn = orig;
  }
});

test('unknown theme components warn but never break rendering', async () => {
  const warns = [];
  const orig = console.warn;
  console.warn = (...args) => warns.push(args.join(' '));
  try {
    const { router } = await makeApp({
      'themes/default/index.js': 'export default { components: ["ghost"] };',
      'layouts/default.html': '<html><head></head><body><main k-html="children"></main></body></html>',
      'pages/index.html': '<p>fine</p>',
      'pages/index.loader.js': 'export const loader = () => ({});',
    });
    const html = await text(await get(router, '/'));
    assert.ok(html.includes('<p>fine</p>'));
    assert.ok(warns.some((w) => w.includes('unknown component "ghost"')));
  } finally {
    console.warn = orig;
  }
});

test('component elements render string props and children slots', async () => {
  const { router } = await makeApp({
    'components/card/index.js': 'export default { element: true, partial: "card.html", props: { title: "string", body: "string" } };',
    'components/card/card.html': '<section class="c"><h3 k-text="title"></h3><p k-text="body"></p><div k-html="children" k-if="children"></div></section>',
    'themes/default/index.js': 'export default { components: ["card"] };',
    'layouts/default.html': '<html><head></head><body><main k-html="children"></main></body></html>',
    'pages/index.html': '<k-card title="T" body="B"><b k-text="n"></b></k-card>',
    'pages/index.loader.js': 'export const loader = () => ({ n: 41 });',
  });
  const html = await text(await get(router, '/'));
  assert.ok(html.includes('<section class="c"><h3>T</h3><p>B</p><div><b>41</b></div></section>'), html);
  assert.ok(!html.includes('<k-card'), 'element fully replaced');
});

test('component elements evaluate {expr}, k-bind and bare booleans; warn on bad types', async () => {
  const warns = [];
  const orig = console.warn;
  console.warn = (...args) => warns.push(args.join(' '));
  try {
    const { router } = await makeApp({
      'components/btn/index.js': 'export default { element: "k-btn", partial: "btn.html", props: { label: "string", count: "number", loud: "boolean", kind: ["a", "b"] } };',
      'components/btn/btn.html': '<button k-bind:data-n="count" k-text="loud ? label.toUpperCase() : label"></button>',
      'themes/default/index.js': 'export default { components: ["btn"] };',
      'layouts/default.html': '<html><head></head><body><main k-html="children"></main></body></html>',
      'pages/index.html': '<k-btn label="Buy" count="{n}" loud kind="{\'x\'}"></k-btn><k-btn k-with="item"></k-btn>',
      'pages/index.loader.js': 'export const loader = () => ({ n: 7, item: { label: "K", count: 1, loud: false, kind: "a" } });',
    });
    const html = await text(await get(router, '/'));
    assert.ok(html.includes('<button data-n="7">BUY</button>'), html); // {expr} + bare boolean + k-text
    assert.ok(html.includes('<button data-n="1">K</button>'), 'k-with passes the object');
    assert.ok(warns.some((w) => w.includes('prop "kind" expects one of ["a", "b"], got "x"')));
    assert.ok(!warns.some((w) => w.includes('missing prop')), 'all required props supplied');
  } finally {
    console.warn = orig;
  }
});

test('component elements without a partial warn and stay safe', async () => {
  const warns = [];
  const orig = console.warn;
  console.warn = (...args) => warns.push(args.join(' '));
  try {
    const { router } = await makeApp({
      'components/badge/index.js': 'export default { element: true };',
      'themes/default/index.js': 'export default { components: ["badge"] };',
      'layouts/default.html': '<html><head></head><body><main k-html="children"></main></body></html>',
      'pages/index.html': '<k-badge label="x"></k-badge>',
      'pages/index.loader.js': 'export const loader = () => ({});',
    });
    const html = await text(await get(router, '/'));
    assert.ok(html.includes('<main></main>'), 'element removed without crashing');
    assert.ok(!html.includes('<k-badge'), 'tag gone from output');
    assert.ok(warns.some((w) => w.includes('has no partial')));
  } finally {
    console.warn = orig;
  }
});

test('stream pages with component elements fall back to normal rendering', async () => {
  const warns = [];
  const orig = console.warn;
  console.warn = (...args) => warns.push(args.join(' '));
  try {
    const { router } = await makeApp({
      'components/card/index.js': 'export default { element: true, partial: "card.html" };',
      'components/card/card.html': '<section class="c"></section>',
      'themes/default/index.js': 'export default { components: ["card"] };',
      'layouts/default.html': '<html><head></head><body><main k-html="children"></main></body></html>',
      'pages/index.html': '<k-card></k-card>',
      'pages/index.loader.js': 'export const loader = () => ({});',
      'pages/index.page.js': 'export default { stream: true };',
    });
    try {
      const html = await text(await get(router, '/'));
      assert.ok(html.includes('<section class="c"></section>'), 'element resolved via the tree path');
      assert.ok(warns.some((w) => w.includes('rendering normally')), 'stream fallback warned');
    } finally {
      await router.close?.();
      console.warn = orig;
    }
  } catch (err) {
    console.warn = orig;
    throw err;
  }
});
test('static routes win and loaders receive the original Request', async () => {
  const { router } = await makeApp({
    'pages/items/[id].html': '<p>Dynamic</p>',
    'pages/items/[id].action.js': 'export const action = () => "/items";',
    'pages/items/new.html': '<p k-text="message"></p>',
    'pages/items/new.loader.js': 'export const loader = ({ request }) => ({ message: request.headers.get("x-message") });',
  });
  try {
    const request = new Request('http://test.local/items/new', { headers: { 'x-message': 'New item' } });
    assert.equal(await text(await router.handle(request)), '<p>New item</p>');
    assert.equal(await text(await get(router, '/items/123')), '<p>Dynamic</p>');
    await assert.rejects(post(router, '/items/new', ''), NotFound);
  } finally {
    await router.close();
  }
});

test('start forwards router configuration and keeps production errors generic', async () => {
  const { dir, router } = await makeApp({
    'pages/index.html': '<p k-text="locale"></p>',
    'pages/error.html': '<p>Oops</p>',
    'pages/error.loader.js': 'export const loader = () => { throw new Error("loader diagnostic"); };',
  });
  await router.close();
  const server = await start({ root: dir, port: 0, i18n: { locales: ['en', 'de'] } });
  try {
    const origin = `http://localhost:${server.port}`;
    assert.equal(await text(await fetch(origin + '/de')), '<p>de</p>');
    const error = await fetch(origin + '/error');
    assert.equal(error.status, 500);
    assert.equal(await text(error), 'Internal server error');
  } finally {
    await server.stop(true);
  }
});

test('repeated islands use their lexical scope and send only their declared state', async () => {
  const { router } = await makeApp({
    'pages/index.html': `<main k-data="{ prefix: 'Item ' }">
      <article k-for="item in items" k-if="item.visible" k-hydrate="card" k-with="{ label: prefix + item.name }">
        <h2 k-text="label"></h2>
        <button k-for="row in serverRows" k-on:click="noop()" k-text="row.label"></button>
      </article>
      <p k-hydrate="plain" k-text="prefix"></p>
    </main>`,
    'pages/index.loader.js': `export const loader = () => ({
      items: [{ name: 'One', visible: true }, { name: 'Hidden' }, { name: 'Two', visible: true }],
      serverRows: [{ label: 'Details', extra: 'server-only fixture' }],
    });`,
    'pages/index.islands.js': '',
  });
  try {
    const html = await text(await get(router, '/'));
    assert.match(html, /<h2>Item One<\/h2>/);
    assert.match(html, /<h2>Item Two<\/h2>/);
    assert.match(html, /<p>Item <\/p>/);
    assert.doesNotMatch(html, /Hidden|server-only fixture|data-k-scope/);
    const instances = [...html.matchAll(/data-kite-id="([^"]+)"/g)].map((match) => match[1]);
    const payloads = [...html.matchAll(/data-kite-state="([^"]+)">([^<]+)<\/script>/g)];
    assert.deepEqual(instances, ['kite-1', 'kite-2', 'kite-3']);
    assert.deepEqual(payloads.map((match) => match[1]), instances);
    assert.deepEqual(payloads.map((match) => JSON.parse(match[2]).data), [
      { label: 'Item One' }, { label: 'Item Two' }, {},
    ]);
  } finally {
    await router.close();
  }
});

test('islands can opt into state provided by a partial', async () => {
  const { router } = await makeApp({
    'themes/default/index.js': 'export default { partials: { card: "card.html" } };',
    'themes/default/card.html': '<section k-hydrate="card" k-with="{ name }"><h2 k-text="name"></h2></section>',
    'pages/index.html': `<k-include name="card" k-with="{ name: 'Kite' }"></k-include>`,
    'pages/index.islands.js': '',
  });
  try {
    const html = await text(await get(router, '/'));
    assert.match(html, /data-kite="card"/);
    assert.match(html, /<h2>Kite<\/h2>/);
    assert.match(html, /"data":\{"name":"Kite"\}/);
    assert.match(html, /src="\/pages\/index\.islands\.js"/);
  } finally {
    await router.close();
  }
});

test('a slow stream reader receives the whole page after backpressure', async () => {
  const { router } = await makeApp({
    'layouts/default.html': '<main k-html="children"></main>',
    'pages/index.html': '<p k-for="row in rows" k-text="row"></p>',
    'pages/index.loader.js': 'export const loader = () => ({ rows: Array.from({ length: 1000 }, () => "a".repeat(500)) });',
    'pages/index.page.js': 'export default { stream: true };',
  });
  try {
    const response = await get(router, '/');
    const reader = response.body.getReader();
    let length = 0;
    let last;
    while (true) {
      const { value, done } = await reader.read();
      if (done) break;
      length += value.length;
      last = value;
      await Bun.sleep(2);
    }
    assert.equal(length, 1000 * 507 + '<main></main>'.length);
    assert.match(new TextDecoder().decode(last), /<\/main>$/);
  } finally {
    await router.close();
  }
});

test('production caches templates per theme while development reloads edits', async () => {
  const { dir, router } = await makeApp({
    'pages/tools/index.html': '<h1 k-text="name"></h1><k-include name="note"></k-include>',
    'pages/tools/index.loader.js': 'export const loader = ({ query }) => ({ name: query.name });',
    'themes/default/index.js': 'export default { layout: "layout.html", partials: { note: "note.html" } };',
    'themes/default/layout.html': '<main class="light" k-html="children"></main>',
    'themes/default/note.html': '<p>Initial note</p>',
    'themes/dark/index.js': 'export default { layout: "layout.html", partials: { note: "note.html" } };',
    'themes/dark/layout.html': '<main class="dark" k-html="children"></main>',
    'themes/dark/note.html': '<p>Dark note</p>',
  });
  let production;
  let development;
  try {
    production = await start({ root: dir, port: 0 });
    development = await start({ root: dir, port: 0, dev: true });
    const page = (server, query) => fetch(`http://localhost:${server.port}/tools?${query}`).then(text);

    assert.match(await page(production, 'name=Ada'), /<main class="light"><h1>Ada<\/h1><p>Initial note<\/p><\/main>/);
    assert.match(await page(production, 'name=Grace&theme=dark'), /<main class="dark"><h1>Grace<\/h1><p>Dark note<\/p><\/main>/);
    assert.match(await page(development, 'name=Ada'), /<h1>Ada<\/h1><p>Initial note<\/p>/);

    writeFileSync(path.join(dir, 'pages/tools/index.html'), '<h2 k-text="name"></h2><k-include name="note"></k-include>');
    writeFileSync(path.join(dir, 'pages/tools/_layout.html'), '<aside k-html="children"></aside>');
    writeFileSync(path.join(dir, 'themes/default/layout.html'), '<main class="changed" k-html="children"></main>');
    writeFileSync(path.join(dir, 'themes/default/note.html'), '<p>Edited note</p>');

    assert.match(await page(production, 'name=Lin'), /<main class="light"><h1>Lin<\/h1><p>Initial note<\/p><\/main>/);
    assert.match(await page(production, 'name=Grace&theme=dark'), /<main class="dark"><h1>Grace<\/h1><p>Dark note<\/p><\/main>/);
    assert.match(await page(development, 'name=Lin'), /<main class="changed"><aside><h2>Lin<\/h2><p>Edited note<\/p><\/aside><\/main>/);
  } finally {
    await Promise.all([router.close(), production?.stop(true), development?.stop(true)]);
    rmSync(dir, { recursive: true, force: true });
  }
});
