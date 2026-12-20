import { test } from 'bun:test';
import assert from 'node:assert/strict';
import { mkdtempSync, mkdirSync, writeFileSync } from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { createRouter } from '../framework/router.js';
import { start } from '../framework/server.js';
import { safeRedirect, rateLimit } from '../framework/security.js';

const makeApp = async (files, routerOpts = {}) => {
  const dir = mkdtempSync(path.join(os.tmpdir(), 'kitekit-sec-'));
  for (const [rel, content] of Object.entries(files)) {
    const p = path.join(dir, rel);
    mkdirSync(path.dirname(p), { recursive: true });
    writeFileSync(p, content);
  }
  return { dir, router: await createRouter({ root: dir, ...routerOpts }) };
};
const get = (router, p) => router.handle(new Request(`http://test.local${p}`));

const FILES = {
  'layouts/default.html': '<html><head></head><body><main k-html="children"></main></body></html>',
  'pages/index.html': '<p>hi</p>',
  'pages/index.loader.js': 'export const loader = () => ({});',
};

test('safeRedirect keeps same-origin paths and rejects open redirects', () => {
  assert.equal(safeRedirect('/dashboard?x=1'), '/dashboard?x=1');
  assert.equal(safeRedirect('dashboard'), '/dashboard');
  assert.equal(safeRedirect('https://evil.com', '/f'), '/f');
  assert.equal(safeRedirect('//evil.com', '/f'), '/f');
  assert.equal(safeRedirect('javascript:alert(1)', '/f'), '/f');
  assert.equal(safeRedirect('/\\evil.com', '/f'), '/f'); // legacy backslash trick
  assert.equal(safeRedirect('', '/f'), '/f');
  assert.equal(safeRedirect(null, '/f'), '/f');
  assert.equal(safeRedirect('/a\r\nSet-Cookie: x=1', '/f'), '/f'); // header injection
  assert.equal(safeRedirect(), '/'); // default fallback
});

test('security headers are off by default and enable with a safe set', async () => {
  const { router } = await makeApp(FILES);
  const plain = await get(router, '/');
  assert.equal(plain.headers.get('x-frame-options'), null, 'no headers without security');
  const { router: r2 } = await makeApp(FILES, { security: {} });
  const res = await get(r2, '/');
  assert.equal(res.headers.get('x-content-type-options'), 'nosniff');
  assert.equal(res.headers.get('x-frame-options'), 'DENY');
  assert.equal(res.headers.get('referrer-policy'), 'strict-origin-when-cross-origin');
});

test('per-page headers override and extend the global set', async () => {
  const files = {
    ...FILES,
    'pages/index.page.js': 'export default { headers: { "content-security-policy": "default-src \'self\'", "x-frame-options": "SAMEORIGIN" } };',
  };
  const { router } = await makeApp(files, { security: { headers: { 'x-kite-test': 'yes' } } });
  const res = await get(router, '/');
  assert.equal(res.headers.get('content-security-policy'), "default-src 'self'");
  assert.equal(res.headers.get('x-frame-options'), 'SAMEORIGIN', 'page overrides the default');
  assert.equal(res.headers.get('x-kite-test'), 'yes', 'custom global header still applies');
  assert.equal(res.headers.get('x-content-type-options'), 'nosniff', 'other defaults intact');
});

test('404 pages carry the security headers too', async () => {
  const { router } = await makeApp(FILES, { security: {} });
  const res = await router.render404('/nope');
  assert.equal(res.status, 404);
  assert.equal(res.headers.get('x-frame-options'), 'DENY');
  assert.equal(res.headers.get('x-content-type-options'), 'nosniff');
});

test('start() threads security through to a real server', async () => {
  const { dir } = await makeApp(FILES); // dir only; start manages its own router
  const server = await start({ root: dir, port: 0, security: {} });
  try {
    const res = await fetch(`http://localhost:${server.port}/`);
    assert.equal(res.status, 200);
    assert.equal(res.headers.get('x-frame-options'), 'DENY');
  } finally {
    server.stop(true);
  }
});

test('action Responses keep their headers and are not wrapped', async () => {
  const files = {
    'pages/index.html': '<p>hi</p>',
    'pages/index.action.js': 'export const action = () => new Response(null, { status: 303, headers: { location: "/", "set-cookie": "a=1; Path=/" } });',
  };
  const { router } = await makeApp(files, { security: {} });
  const res = await router.handle(new Request('http://test.local/', { method: 'POST', body: '' }));
  assert.equal(res.status, 303);
  assert.equal(res.headers.get('location'), '/');
  assert.equal(res.headers.get('x-frame-options'), null, 'transient responses skip page headers');
  const cookies = typeof res.headers.getSetCookie === 'function' ? res.headers.getSetCookie() : [];
  assert.ok(cookies.some((c) => c.startsWith('a=1')), 'set-cookie preserved');
});

test('rateLimit 429s after max and resets after the window', async () => {
  let t = 0;
  const mw = rateLimit({ windowMs: 1000, max: 3, key: () => 'k', now: () => t });
  const req = () => new Request('http://x.local/a', { headers: { 'x-forwarded-for': '1.2.3.4' } });
  assert.equal(await mw(req()), undefined);
  assert.equal(await mw(req()), undefined);
  assert.equal(await mw(req()), undefined);
  const limited = await mw(req());
  assert.equal(limited.status, 429);
  assert.equal(limited.headers.get('retry-after'), '1');
  t = 1001; // window elapsed
  assert.equal(await mw(req()), undefined);
});

test('rateLimit isolates keys and works as a path-scoped router middleware', async () => {
  const mw = rateLimit({ max: 1, key: (r) => r.headers.get('x-forwarded-for') });
  const a = () => new Request('http://x.local/', { headers: { 'x-forwarded-for': 'a' } });
  const b = () => new Request('http://x.local/', { headers: { 'x-forwarded-for': 'b' } });
  assert.equal(await mw(a()), undefined);
  assert.equal((await mw(a())).status, 429, 'same key limited');
  assert.equal(await mw(b()), undefined, 'other key unaffected');

  const { router } = await makeApp(FILES, {
    middleware: [{ path: '/form', handler: rateLimit({ max: 2, key: () => 'k' }) }],
  });
  // /form has no route: the limiter runs first, then routing 404s — until the
  // limiter itself kicks in.
  await assert.rejects(get(router, '/form'), /No route matches/);
  await assert.rejects(get(router, '/form'), /No route matches/);
  assert.equal((await get(router, '/form')).status, 429);
  assert.equal((await get(router, '/')).status, 200, 'other paths untouched');
});
test('dev mode: reload listener injected and SSE endpoint live', async () => {
  const { dir } = await makeApp(FILES);
  const server = await start({ root: dir, port: 0, dev: true });
  try {
    const res = await fetch(`http://localhost:${server.port}/`);
    assert.equal(res.status, 200);
    const html = await res.text();
    assert.ok(html.includes('EventSource("/__reload")'), 'reload script injected into pages');
    const sse = await fetch(`http://localhost:${server.port}/__reload`);
    assert.equal(sse.status, 200);
    assert.equal(sse.headers.get('content-type'), 'text/event-stream');
  } finally {
    server.stop(true);
  }
});

test('dev mode: render errors get an HTML overlay with the stack', async () => {
  const { dir } = await makeApp(FILES);
  writeFileSync(path.join(dir, 'pages', 'boom.html'), '<p>x</p>');
  writeFileSync(path.join(dir, 'pages', 'boom.loader.js'), 'export const loader = () => { throw new Error("kaboom"); };');
  const server = await start({ root: dir, port: 0, dev: true });
  try {
    const res = await fetch(`http://localhost:${server.port}/boom`);
    assert.equal(res.status, 500);
    const html = await res.text();
    assert.ok(html.includes('render error'), 'overlay rendered');
    assert.ok(html.includes('kaboom'), 'stack included');
  } finally {
    server.stop(true);
  }
});

test('compression option boots and serves (gzip honesty is client-driven)', async () => {
  const { dir } = await makeApp(FILES);
  const server = await start({ root: dir, port: 0, compression: true });
  try {
    const res = await fetch(`http://localhost:${server.port}/`);
    assert.equal(res.status, 200);
    assert.ok((await res.text()).includes('<p>hi</p>'));
  } finally {
    server.stop(true);
  }
});
