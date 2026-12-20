// Router plugin tests: the generic plugins seam + the better-auth adapter.
import { test } from 'bun:test';
import assert from 'node:assert/strict';
import { mkdtempSync, mkdirSync, writeFileSync } from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { createRouter } from '../framework/router.js';
import { start } from '../framework/server.js';
import { betterAuth } from '../framework/plugins/better-auth.js';
import { kiteAuth, requireAuth, requireRole } from '../framework/plugins/kite-auth.js';
import { etag } from '../framework/plugins/etag.js';
import { requestId } from '../framework/plugins/request-id.js';
import { compress } from '../framework/plugins/compress.js';
import { beginSession } from '../framework/auth.js';
import { csrfToken } from '../framework/csrf.js';

const SECRET = 'plugin-csrf-secret';
const makeApp = async (files, routerOpts = {}) => {
  const dir = mkdtempSync(path.join(os.tmpdir(), 'kitekit-plug-'));
  for (const [rel, content] of Object.entries(files)) {
    const p = path.join(dir, rel);
    mkdirSync(path.dirname(p), { recursive: true });
    writeFileSync(p, content);
  }
  return { dir, router: await createRouter({ root: dir, ...routerOpts }) };
};
const get = (router, p, headers = {}) => router.handle(new Request(`http://test.local${p}`, { headers }));
const text = async (res) => (await res).text();

const FILES = {
  'layouts/default.html': '<html><head></head><body><main k-html="children"></main></body></html>',
  'pages/secret.html': '<p k-text="who"></p>',
  'pages/secret.loader.js': 'export const loader = ({ ctx }) => ({ who: ctx.user ? ctx.user.name + ":" + ctx.session.userId : "anon" });',
  'pages/secret.page.js': 'export default { auth: true };',
  'pages/admin.html': '<p k-text="who"></p>',
  'pages/admin.loader.js': 'export const loader = ({ ctx }) => ({ who: ctx.user.name });',
  'pages/admin.page.js': 'export default { auth: ["admin"] };',
  'pages/submit.html': '<p>x</p>',
  'pages/submit.action.js': 'export const action = () => "/submit";',
};

// A fake instance matching better-auth's public contract.
const SESSIONS = { 'tok-ada': { token: 'tok-ada', userId: 7 }, 'tok-bob': { token: 'tok-bob', userId: 8 } };
const fakeBetterAuth = {
  async handler(req) {
    const u = new URL(req.url);
    return new Response(`ba ${req.method} ${u.pathname}`, { status: 200 });
  },
  api: {
    async getSession({ headers }) {
      const session = SESSIONS[headers.get('x-better-token')];
      if (!session) return null;
      const isAda = session.userId === 7;
      return {
        session,
        user: {
          id: session.userId,
          name: isAda ? 'Ada' : 'Bob',
          role: isAda ? 'admin' : 'user',
          permissions: isAda ? ['todos:write'] : [],
        },
      };
    },
  },
};

test('betterAuth plugin supplies both seams in one line', async () => {
  const { router } = await makeApp(FILES, { plugins: [betterAuth(fakeBetterAuth)], csrf: { secret: SECRET } });

  // guards work — the plugin's option default (auth: {}) enabled them
  const anon = await get(router, '/secret');
  assert.equal(anon.status, 303);
  assert.equal(anon.headers.get('location'), '/login?next=%2Fsecret');
  const ada = await get(router, '/secret', { 'x-better-token': 'tok-ada' });
  assert.ok((await text(ada)).includes('<p>Ada:7</p>'));
  const bob = await get(router, '/admin', { 'x-better-token': 'tok-bob' });
  assert.equal(bob.status, 303, 'role guard off the foreign user');

  // the auth handler is mounted at /api/auth for all methods
  const route = await get(router, '/api/auth/callback/x?code=1', {});
  assert.ok((await text(route)).includes('ba GET /api/auth/callback/x'));
  const postRoute = await router.handle(new Request('http://test.local/api/auth/sign-in/email', { method: 'POST', body: 'e=a' }));
  assert.ok((await text(postRoute)).includes('ba POST /api/auth/sign-in/email'));

  // CSRF binds to the foreign session
  const binding = JSON.stringify(SESSIONS['tok-ada']);
  const good = await router.handle(new Request('http://test.local/submit', {
    method: 'POST', body: `_csrf=${csrfToken(binding, SECRET)}`, headers: { 'x-better-token': 'tok-ada' },
  }));
  assert.equal(good.status, 303);
  const bad = await router.handle(new Request('http://test.local/submit', {
    method: 'POST', body: `_csrf=${csrfToken(JSON.stringify(SESSIONS['tok-bob']), SECRET)}`, headers: { 'x-better-token': 'tok-ada' },
  }));
  assert.equal(bad.status, 403);
});

test('generic plugins contribute middleware and option defaults; explicit options win', async () => {
  const files = {
    'layouts/default.html': '<html><head></head><body><main k-html="children"></main></body></html>',
    'pages/index.html': '<p k-text="tag"></p>',
    'pages/index.loader.js': 'export const loader = ({ ctx }) => ({ tag: ctx.tag ?? "none" });',
  };
  const { router } = await makeApp(files, {
    plugins: [
      {
        name: 'tagger',
        options: { security: { headers: { 'x-by-plugin': 'yes' } } },
        middleware: async () => ({ tag: 'from-plugin' }),
      },
    ],
  });
  const res = await get(router, '/');
  assert.ok((await text(res)).includes('<p>from-plugin</p>'), 'plugin middleware fed the loader');
  assert.equal(res.headers.get('x-by-plugin'), 'yes', 'plugin option default applied');

  // explicit auth option overrides a plugin's auth default
  const gated = await makeApp(
    { ...files, 'pages/index.page.js': 'export default { auth: true };' },
    { plugins: [{ name: 'fake', options: { auth: { homePath: '/from-plugin' } } }], auth: { homePath: '/explicit' } },
  );
  const den = await get(gated.router, '/');
  assert.equal(den.status, 303);
  assert.equal(den.headers.get('location'), '/login?next=%2F', 'anon bounced to login (guards via plugin default auth)');
});

test('permission guards work off better-auth users — authorization included', async () => {
  const files = {
    ...FILES,
    'pages/perm.html': '<p>ok</p>',
    'pages/perm.loader.js': 'export const loader = () => ({});',
    'pages/perm.page.js': 'export default { auth: { permission: "todos:write" } };',
  };
  const { router } = await makeApp(files, { plugins: [betterAuth(fakeBetterAuth)] });
  const ada = await get(router, '/perm', { 'x-better-token': 'tok-ada' });
  assert.equal(ada.status, 200, 'permission satisfied');
  const bob = await get(router, '/perm', { 'x-better-token': 'tok-bob' });
  assert.equal(bob.status, 303, 'bob bounced home');
  assert.equal(bob.headers.get('location'), '/');
});

test('kiteAuth plugin: built-in stack as one plugin (sessions + guards + csrf + user data)', async () => {
  const SECRET = 'kite-auth-plugin-secret';
  const files = {
    'layouts/default.html': '<html><head></head><body><main k-html="children"></main></body></html>',
    'pages/zone.html': '<p k-text="who"></p><input name="t" k-bind:value="csrfToken">',
    'pages/zone.loader.js': 'export const loader = ({ ctx }) => ({ who: ctx.user?.name ?? "anon" });',
    'pages/zone.page.js': 'export default { auth: true };',
    'pages/submit.html': '<p>x</p>',
    'pages/submit.action.js': 'export const action = () => "/submit";',
  };
  const { router } = await makeApp(files, {
    plugins: [kiteAuth({ secret: SECRET, getUser: async (s) => ({ name: 'Ada', role: s.role }) })],
  });
  const anon = await get(router, '/zone');
  assert.equal(anon.status, 303, 'guard via plugin-provided auth options');
  assert.equal(anon.headers.get('location'), '/login?next=%2Fzone');
  const { token } = beginSession({ id: 5 }, { secret: SECRET, include: { role: 'user' } });
  const cookie = `kitekit.sid=${token}`;
  const html = await text(get(router, '/zone', { cookie }));
  assert.ok(html.includes('<p>Ada</p>'), html);
  const m = html.match(/name="t" value="([^"]+)"/);
  assert.ok(m, 'csrf token injected into data');
  // CSRF is enabled by the plugin too
  const bad = await router.handle(new Request('http://test.local/submit', { method: 'POST', body: '', headers: { cookie } }));
  assert.equal(bad.status, 403);
  const good = await router.handle(new Request('http://test.local/submit', { method: 'POST', body: `_csrf=${m[1]}`, headers: { cookie } }));
  assert.equal(good.status, 303);
});

test('requireAuth / requireRole middleware guards (path-scoped alternative to metadata)', async () => {
  const SECRET = 'kite-auth-plugin-secret-2';
  const files = {
    'layouts/default.html': '<html><head></head><body><main k-html="children"></main></body></html>',
    'pages/a.html': '<p>a</p>',
    'pages/a.loader.js': 'export const loader = () => ({});',
    'pages/b.html': '<p>b</p>',
    'pages/b.loader.js': 'export const loader = () => ({});',
  };
  const { router } = await makeApp(files, {
    plugins: [kiteAuth({ secret: SECRET, getUser: async (s) => ({ role: s.role }) })],
    middleware: [
      { path: '/a', handler: requireRole(['admin']) },
      { path: '/b', handler: requireAuth() },
    ],
  });
  const anon = await get(router, '/b');
  assert.equal(anon.status, 303);
  assert.equal(anon.headers.get('location'), '/login?next=%2Fb');
  const userCookie = `kitekit.sid=${beginSession({ id: 1 }, { secret: SECRET, include: { role: 'user' } }).token}`;
  const denied = await get(router, '/a', { cookie: userCookie });
  assert.equal(denied.status, 303);
  assert.equal(denied.headers.get('location'), '/');
  const adminCookie = `kitekit.sid=${beginSession({ id: 2 }, { secret: SECRET, include: { role: 'admin' } }).token}`;
  assert.equal((await get(router, '/a', { cookie: adminCookie })).status, 200, 'admin passes the role guard');
  assert.equal((await get(router, '/b', { cookie: userCookie })).status, 200, 'any session passes requireAuth');
});

test('start() threads plugins through to a real server', async () => {
  const { dir } = await makeApp(FILES);
  const server = await start({ root: dir, port: 0, plugins: [betterAuth(fakeBetterAuth)], csrf: { secret: SECRET } });
  try {
    const anon = await fetch(`http://localhost:${server.port}/secret`, { redirect: 'manual' });
    assert.equal(anon.status, 303);
    const authed = await fetch(`http://localhost:${server.port}/secret`, { headers: { 'x-better-token': 'tok-ada' } });
    assert.ok((await authed.text()).includes('<p>Ada:7</p>'));
    const route = await fetch(`http://localhost:${server.port}/api/auth/ping`);
    assert.equal(route.status, 200);
  } finally {
    server.stop(true);
  }
});

test('plugins/ directory loads sorted, runs file → explicit → user middleware', async () => {
  const files = {
    'layouts/default.html': '<html><head></head><body><main k-html="children"></main></body></html>',
    'pages/index.html': '<p k-text="order"></p>',
    'pages/index.loader.js': 'export const loader = ({ ctx }) => ({ order: ctx.order ?? "…" });',
    'plugins/20-b.js': 'export default { name: "b", middleware: async (req, info) => ({ order: (info.ctx.order ?? "") + "b" }) };',
    'plugins/10-a.js': 'export default { name: "a", middleware: async (req, info) => ({ order: (info.ctx.order ?? "") + "a", aTag: 1 }) };',
  };
  const { router } = await makeApp(files, {
    plugins: [{ name: 'c', middleware: async (req, info) => ({ order: info.ctx.order + 'c' }) }],
    middleware: [async (req, info) => ({ order: info.ctx.order + 'u' })],
  });
  const html = await text(get(router, '/'));
  assert.ok(html.includes('<p>abcu</p>'), html); // 10-a → 20-b → explicit c → user u
});

test('plugin option defaults compose per source: later wins, nested keys merge', async () => {
  const files = {
    'layouts/default.html': '<html><head></head><body><main k-html="children"></main></body></html>',
    'pages/index.html': '<p>hi</p>',
    'pages/index.loader.js': 'export const loader = () => ({});',
    'plugins/a.js': 'export default { name: "a", options: { security: { headers: { "x-a": "1", "x-first": "a" } }, auth: { homePath: "/from-a" } } };',
    'plugins/b.js': 'export default { name: "b", options: { security: { headers: { "x-b": "2", "x-first": "b" } } } };',
  };
  const { router } = await makeApp(files, { security: { headers: { 'x-user': '3', 'x-first': 'user' } } });
  const res = await get(router, '/');
  assert.equal(res.headers.get('x-first'), 'user', 'explicit options win');
  assert.equal(res.headers.get('x-a'), '1', 'earlier plugin security survives');
  assert.equal(res.headers.get('x-b'), '2', 'later plugin security survives');
  assert.equal(res.headers.get('x-user'), '3');
  assert.equal(res.headers.get('x-frame-options'), 'DENY', 'defaults still applied');
});

test('plugin factories, disabled files and bad exports are handled', async () => {
  const warns = [];
  const orig = console.warn;
  console.warn = (...args) => warns.push(args.join(' '));
  try {
    const files = {
      'layouts/default.html': '<html><head></head><body><main k-html="children"></main></body></html>',
      'pages/index.html': '<p k-text="tag"></p>',
      'pages/index.loader.js': 'export const loader = ({ ctx }) => ({ tag: ctx.tag ?? "none" });',
      'plugins/factory.js': 'export default () => ({ name: "made", middleware: async () => ({ tag: "factory" }) });',
      'plugins/_disabled.js': 'export default { name: "off", middleware: async () => ({ tag: "disabled" }) };',
      'plugins/broken.js': 'export default 42;',
    };
    const { router } = await makeApp(files);
    const html = await text(get(router, '/'));
    assert.ok(html.includes('<p>factory</p>'), html);
    assert.ok(warns.some((w) => w.includes('broken.js')), 'bad export warned');
    // duplicate names warned:
    const warns2 = [];
    console.warn = (...args) => warns2.push(args.join(' '));
    await makeApp({ ...files, 'plugins/broken.js': 'export default { name: "made", middleware: async () => {} };' });
    assert.ok(warns2.some((w) => w.includes('duplicate plugin "made"')), warns2.join('\n'));
  } finally {
    console.warn = orig;
  }
});
const PLAIN = {
  'layouts/default.html': '<html><head></head><body><main k-html="children"></main></body></html>',
  'pages/index.html': '<p>hi</p>',
  'pages/index.loader.js': 'export const loader = () => ({});',
};

test('etag plugin: content-addressed ETags and If-None-Match 304s', async () => {
  const { router } = await makeApp(PLAIN, { plugins: [etag()] });
  const first = await get(router, '/');
  assert.equal(first.status, 200);
  const tag = first.headers.get('etag');
  assert.ok(tag && tag.startsWith('"'), `${tag}`);
  const hit = await get(router, '/', { 'if-none-match': tag });
  assert.equal(hit.status, 304, 'matching tag short-circuits');
  assert.ok(hit.headers.get('etag'));
  assert.equal(hit.headers.get('cache-control'), 'must-revalidate', '304 tells caches to revalidate against us');
  const stale = await get(router, '/', { 'if-none-match': '"deadbeef"' });
  assert.equal(stale.status, 200, 'stale tag re-renders');
  assert.equal(first.headers.get('cache-control'), 'must-revalidate', 'etagged 200s too');
});

test('etag skips streamed (no-store) responses', async () => {
  const files = {
    ...PLAIN,
    'pages/index.page.js': 'export default { stream: true };',
  };
  const { router } = await makeApp(files, { plugins: [etag()] });
  try {
    const res = await get(router, '/');
    assert.ok((res.headers.get('cache-control') ?? '').includes('no-store'));
    assert.equal(res.headers.get('etag'), null, 'streams are never hashed');
    await res.body.cancel();
  } finally {
    await router.close?.();
  }
});

test('request-id plugin: per-response IDs, headers only — cache stays intact', async () => {
  const { router } = await makeApp(PLAIN, { plugins: [requestId()] });
  const a = await get(router, '/');
  const b = await get(router, '/');
  const idA = a.headers.get('x-request-id');
  assert.ok(idA && idA.startsWith('k-'), `${idA}`);
  assert.notEqual(b.headers.get('x-request-id'), idA, 'fresh id per request');

  // regression: response-side ids must not leak into the cache key
  const { router: r2 } = await makeApp({
    ...PLAIN,
    'pages/index.html': '<p k-text="n"></p>',
    'pages/index.loader.js': 'export let n = 0; export const loader = () => ({ n: ++n });',
    'pages/index.page.js': 'export default { cache: 60 };',
  }, { plugins: [requestId()] });
  const first = await text(get(r2, '/'));
  const second = await text(get(r2, '/'));
  assert.ok(first.includes('<p>1</p>'));
  assert.equal(second, first, 'second request is a real cache hit — loader never re-ran');
});

const BIG = {
  'layouts/default.html': '<html><head></head><body><main k-html="children"></main></body></html>',
  'pages/index.html': `<p>${'x'.repeat(5000)}</p>`,
  'pages/index.loader.js': 'export const loader = () => ({});',
};

test('etag reuses the TTL cache digest instead of re-hashing hits', async () => {
  const files = { ...PLAIN, 'pages/index.page.js': 'export default { cache: 60 };' };
  const { router } = await makeApp(files, { plugins: [etag()] });
  const first = await get(router, '/');
  const tag = first.headers.get('etag');
  assert.ok(tag && tag.startsWith('"'), 'cached pages still get an etag');
  const hit = await get(router, '/', { 'if-none-match': tag });
  assert.equal(hit.status, 304, 'cached hits answer If-None-Match');
  const second = await get(router, '/');
  assert.equal(second.headers.get('etag'), tag, 'same digest across the TTL window');
  assert.equal(second.headers.get('x-kitekit-cache-hash'), null, 'internal marker never leaks');
  await router.clearCache();
});

test('compress plugin gzips eligible responses (real gzip bytes, in-process)', async () => {
  const { router } = await makeApp(BIG, { plugins: [compress()] });
  const res = await get(router, '/', { 'accept-encoding': 'gzip' });
  assert.equal(res.headers.get('content-encoding'), 'gzip');
  assert.ok((res.headers.get('vary') ?? '').includes('Accept-Encoding'));
  assert.ok(String(res.headers.get('content-length')).length > 0);
  const bytes = new Uint8Array(await res.arrayBuffer());
  assert.equal(bytes[0], 0x1f);
  assert.equal(bytes[1], 0x8b, 'gzip magic bytes');
  const roundtrip = new TextDecoder().decode(Bun.gunzipSync(bytes));
  assert.ok(roundtrip.includes('<main><p>'), 'decompresses back to the page');
  // etag ordering: etag runs first and hashes the UNcompressed body
  const { router: r2 } = await makeApp(BIG, { plugins: [etag(), compress()] });
  const res2 = await get(r2, '/', { 'accept-encoding': 'gzip' });
  assert.equal(res2.headers.get('content-encoding'), 'gzip');
  assert.ok(res2.headers.get('etag'), 'etag of the identity content survives compression');
});

test('compress skips small bodies, non-gzip clients and non-200s', async () => {
  const { router } = await makeApp(BIG, { plugins: [compress({ minBytes: 100_000 })] });
  const small = await get(router, '/', { 'accept-encoding': 'gzip' });
  assert.equal(small.headers.get('content-encoding'), null, 'below the floor');
  const noAsk = await get(router, '/');
  assert.equal(noAsk.headers.get('content-encoding'), null, 'client did not ask');
  const { router: r2 } = await makeApp(BIG, {
    plugins: [compress({})],
    middleware: [async () => new Response(null, { status: 303, headers: { location: '/' } })],
  });
  const redirect = await get(r2, '/', { 'accept-encoding': 'gzip' });
  assert.equal(redirect.status, 303);
  assert.equal(redirect.headers.get('content-encoding'), null, 'redirects never compressed');
});
