import { test } from 'bun:test';
import assert from 'node:assert/strict';
import { mkdtempSync, mkdirSync, writeFileSync } from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { createRouter } from '../framework/router.js';
import { sign, verify, beginSession, endSession, parseCookies, getCookie } from '../framework/auth.js';

const SECRET = 'test-secret-1234567890';

const makeApp = async (files, routerOpts = {}) => {
  const dir = mkdtempSync(path.join(os.tmpdir(), 'kitekit-auth-'));
  for (const [rel, content] of Object.entries(files)) {
    const p = path.join(dir, rel);
    mkdirSync(path.dirname(p), { recursive: true });
    writeFileSync(p, content);
  }
  return { dir, router: await createRouter({ root: dir, ...routerOpts }) };
};
const get = (router, p, cookie) => router.handle(new Request(`http://test.local${p}`, { headers: cookie ? { cookie } : {} }));
const text = async (res) => (await res).text();

const LAYOUT = '<html><head></head><body><main k-html="children"></main></body></html>';
const AUTHED_FILES = {
  'layouts/default.html': LAYOUT,
  'pages/secret.html': '<p k-text="who"></p>',
  'pages/secret.loader.js': 'export const loader = ({ ctx }) => ({ who: ctx.user ? ctx.user.name + ":" + ctx.session.sub : "anon" });',
  'pages/secret.page.js': 'export default { auth: true };',
  'pages/login.html': '<p>login</p>',
  'pages/login.loader.js': 'export const loader = () => ({});',
};
const AUTH_OPTS = { secret: SECRET, getUser: (s) => ({ name: 'ada', role: s.role }) };

test('sign/verify roundtrip rejects tampering, wrong secrets and expiry', () => {
  const now = Math.floor(Date.now() / 1000);
  const payload = { sub: 7, role: 'admin', iat: now - 1, exp: now + 60 };
  const token = sign(payload, SECRET);
  assert.deepEqual(verify(token, SECRET), payload);
  assert.equal(verify(`x${token.slice(1)}`, SECRET), null, 'tampered payload');
  assert.equal(verify(`${token}x`, SECRET), null, 'tampered mac');
  assert.equal(verify(token, 'another-secret'), null, 'wrong secret');
  assert.equal(verify(token, SECRET, now + 120), null, 'expired');
  assert.equal(verify('not-a-token', SECRET), null, 'malformed');
  assert.equal(verify(undefined, SECRET), null);
});

test('beginSession and endSession build valid cookie values', () => {
  const { token, header } = beginSession({ id: 9, role: 'user' }, { secret: SECRET, maxAge: 3600 });
  assert.ok(header.startsWith('kitekit.sid='));
  assert.ok(header.includes('Max-Age=3600'));
  assert.ok(header.includes('HttpOnly'));
  const payload = verify(token, SECRET);
  assert.equal(payload.sub, 9);
  assert.equal(payload.role, 'user');
  const clear = endSession();
  assert.ok(clear.includes('Max-Age=0'));
  assert.ok(clear.startsWith('kitekit.sid=;'));
});

test('parseCookies and getCookie read request cookies', () => {
  assert.deepEqual(parseCookies('a=1; b=x y; c='), { a: '1', b: 'x y', c: '' });
  const req = new Request('http://x.local/', { headers: { cookie: 'kitekit.sid=tok;other=1' } });
  assert.equal(getCookie(req), 'tok');
  assert.equal(getCookie(new Request('http://x.local/')), undefined);
});

test('auth: true redirects anonymous users to login with next, lets sessions through', async () => {
  const { router } = await makeApp(AUTHED_FILES, { auth: AUTH_OPTS });
  const anon = await get(router, '/secret?x=1');
  assert.equal(anon.status, 303);
  assert.equal(anon.headers.get('location'), '/login?next=%2Fsecret%3Fx%3D1');
  const { token } = beginSession({ id: 5 }, { secret: SECRET, include: { role: 'admin' } });
  const html = await text(get(router, '/secret', `kitekit.sid=${token}`));
  assert.ok(html.includes('<p>ada:5</p>'), html);
  const tampered = await get(router, '/secret', `kitekit.sid=${token}x`);
  assert.equal(tampered.status, 303, 'tampered cookie does not authenticate');
});

test('auth: [roles] restricts by the session role', async () => {
  const files = { ...AUTHED_FILES, 'pages/secret.page.js': 'export default { auth: ["admin"] };' };
  const { router } = await makeApp(files, { auth: AUTH_OPTS });
  const user = beginSession({ id: 3 }, { secret: SECRET, include: { role: 'user' } });
  const denied = await get(router, '/secret', `kitekit.sid=${user.token}`);
  assert.equal(denied.status, 303);
  assert.equal(denied.headers.get('location'), '/');
  const admin = beginSession({ id: 4 }, { secret: SECRET, include: { role: 'admin' } });
  const html = await text(get(router, '/secret', `kitekit.sid=${admin.token}`));
  assert.ok(html.includes('<p>ada:4</p>'));
});

test('auth guards: permissions, any/all sets and predicates', async () => {
  const app = (pageJs) => makeApp({
    'layouts/default.html': LAYOUT,
    'pages/zone.html': '<p>ok</p>',
    'pages/zone.loader.js': 'export const loader = () => ({});',
    'pages/zone.page.js': pageJs,
  }, { auth: { secret: SECRET, getUser: (s) => ({ name: 'Ada', role: 'user', permissions: s.permissions ?? [] }) } });
  const cookie = (permissions) => beginSession({ id: 1, permissions }, { secret: SECRET }).token;

  const { router: r1 } = await app('export default { auth: { permission: "todos:write" } };');
  assert.equal((await get(r1, '/zone', `kitekit.sid=${cookie(['todos:write'])}`)).status, 200);
  assert.equal((await get(r1, '/zone', `kitekit.sid=${cookie([])}`)).status, 303, 'missing permission bounced home');
  assert.equal((await get(r1, '/zone')).status, 303, 'anonymous bounced to login');

  const { router: r2 } = await app('export default { auth: "todos:read" };');
  assert.equal((await get(r2, '/zone', `kitekit.sid=${cookie(['todos:read'])}`)).status, 200, 'bare string permission');

  const { router: r3 } = await app('export default { auth: { any: ["a", "b"] } };');
  assert.equal((await get(r3, '/zone', `kitekit.sid=${cookie(['b'])}`)).status, 200);
  assert.equal((await get(r3, '/zone', `kitekit.sid=${cookie(['c'])}`)).status, 303);

  const { router: r4 } = await app('export default { auth: { all: ["a", "b"] } };');
  assert.equal((await get(r4, '/zone', `kitekit.sid=${cookie(['a'])}`)).status, 303);
  assert.equal((await get(r4, '/zone', `kitekit.sid=${cookie(['a', 'b'])}`)).status, 200);

  const { router: r5 } = await app('export default { auth: ({ user }) => user.name === "Ada" };');
  assert.equal((await get(r5, '/zone', `kitekit.sid=${cookie([])}`)).status, 200, 'predicate');

  const { router: r6 } = await app('export default { auth: () => { throw new Error("x"); } };');
  assert.equal((await get(r6, '/zone', `kitekit.sid=${cookie([])}`)).status, 303, 'predicate throwing denies');
});

test('guest: true bounces existing sessions to home', async () => {
  const files = {
    'layouts/default.html': LAYOUT,
    'pages/login.html': '<p>login</p>',
    'pages/login.loader.js': 'export const loader = () => ({});',
    'pages/login.page.js': 'export default { guest: true };',
  };
  const { router } = await makeApp(files, { auth: AUTH_OPTS });
  const { token } = beginSession({ id: 1 }, { secret: SECRET });
  const authed = await get(router, '/login', `kitekit.sid=${token}`);
  assert.equal(authed.status, 303);
  assert.equal(authed.headers.get('location'), '/');
  const anon = await get(router, '/login');
  assert.equal(anon.status, 200);
});

test('guarded pages protect POST actions too, before the action runs', async () => {
  const files = {
    'pages/secret.html': '<p>x</p>',
    'pages/secret.action.js': 'export const action = () => "/secret";',
    'pages/secret.page.js': 'export default { auth: true };',
  };
  const { router } = await makeApp(files, { auth: AUTH_OPTS });
  const res = await router.handle(new Request('http://test.local/secret', { method: 'POST', body: '' }));
  assert.equal(res.status, 303);
  assert.ok(res.headers.get('location').startsWith('/login'));
});

test('middleware sees the settled session and user before it runs', async () => {
  const { router } = await makeApp(AUTHED_FILES, {
    auth: AUTH_OPTS,
    middleware: [async (req, info) => ({ mwUser: info.ctx.user?.name ?? 'none' })],
  });
  const { token } = beginSession({ id: 5 }, { secret: SECRET, include: { role: 'admin' } });
  const html = await text(get(router, '/secret', `kitekit.sid=${token}`));
  assert.ok(html.includes('<p>ada:5</p>'));
  // and the loader could have seen ctx.mwUser too:
  const files2 = {
    'layouts/default.html': LAYOUT,
    'pages/who.html': '<p k-text="who"></p>',
    'pages/who.loader.js': 'export const loader = ({ ctx }) => ({ who: ctx.mwUser });',
  };
  const { router: r2 } = await makeApp(files2, {
    auth: AUTH_OPTS,
    middleware: [async (req, info) => ({ mwUser: info.ctx.user?.name ?? 'none' })],
  });
  const html2 = await text(get(r2, '/who', `kitekit.sid=${beginSession({ id: 5 }, { secret: SECRET }).token}`));
  assert.ok(html2.includes('<p>ada</p>'), html2);
});

test('ctx.user is injected into page data (templates can trust it, loaders can\'t spoof it)', async () => {
  const files = {
    'layouts/default.html': LAYOUT,
    'pages/index.html': '<p k-text="user ? user.name : \'anon\'"></p><span k-text="user ? user.role : \'\'"></span>',
    'pages/index.loader.js': 'export const loader = () => ({ user: "spoofed" });',
  };
  const { router } = await makeApp(files, { auth: AUTH_OPTS });
  const { token } = beginSession({ id: 9 }, { secret: SECRET, include: { role: 'admin' } });
  const html = await text(get(router, '/', `kitekit.sid=${token}`));
  assert.ok(html.includes('<p>ada</p>'), 'real session user wins over loader data');
  assert.ok(!html.includes('spoofed'));
  assert.ok(html.includes('<span>admin</span>'), 'role available to templates');
  const anon = await text(get(router, '/'));
  assert.ok(anon.includes('<p>anon</p>'), 'anonymous pages render without a user');
});