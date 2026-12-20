// Custom auth integration tests — simulate the shape of Better Auth (and
// every lib like it): an `auth.handler(request)` for its HTTP routes and an
// `auth.api.getSession({ headers })` returning { session, user } | null.
import { test } from 'bun:test';
import assert from 'node:assert/strict';
import { mkdtempSync, mkdirSync, writeFileSync } from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { createRouter } from '../framework/router.js';
import { csrfToken } from '../framework/csrf.js';

const SECRET = 'csrf-secret-for-custom-auth';

const makeApp = async (files, routerOpts = {}) => {
  const dir = mkdtempSync(path.join(os.tmpdir(), 'kitekit-bya-'));
  for (const [rel, content] of Object.entries(files)) {
    const p = path.join(dir, rel);
    mkdirSync(path.dirname(p), { recursive: true });
    writeFileSync(p, content);
  }
  return { dir, router: await createRouter({ root: dir, ...routerOpts }) };
};
const get = (router, p, headers = {}) => router.handle(new Request(`http://test.local${p}`, { headers }));
const text = async (res) => (await res).text();

const LAYOUT = '<html><head></head><body><main k-html="children"></main></body></html>';
const TEST_FILES = {
  'layouts/default.html': LAYOUT,
  'pages/secret.html': '<p k-text="who"></p>',
  'pages/secret.loader.js': 'export const loader = ({ ctx }) => ({ who: ctx.user ? ctx.user.name + ":" + ctx.session.userId : "anon" });',
  'pages/secret.page.js': 'export default { auth: true };',
  'pages/admin.html': '<p k-text="who"></p>',
  'pages/admin.loader.js': 'export const loader = ({ ctx }) => ({ who: ctx.user.name });',
  'pages/admin.page.js': 'export default { auth: ["admin"] };',
  'pages/login.html': '<p>login</p>',
  'pages/login.loader.js': 'export const loader = () => ({});',
  'pages/submit.html': '<p>x</p>',
  'pages/submit.action.js': 'export const action = () => "/submit";',
};

// Fake "Better Auth": sessions live in the library, known by token.
const LIB = {
  'tok-ada': { token: 'tok-ada', userId: 7 },
  'tok-bob': { token: 'tok-bob', userId: 8 },
};
const fakeGetSession = (req) => {
  const h = req.headers.get('x-better-token');
  const session = LIB[h];
  if (!session) return null;
  const role = session.userId === 7 ? 'admin' : 'user';
  return { session, user: { id: session.userId, name: session.userId === 7 ? 'Ada' : 'Bob', role } };
};
// Middleware that mirrors the standard integration recipe.
const customAuthMiddleware = async (req) => {
  const result = fakeGetSession(req);
  if (!result) return undefined;
  const { session, user } = result;
  return { session, user };
};

test('custom auth sessions drive page guards and loaders (auth: {} with no secret)', async () => {
  const { router } = await makeApp(TEST_FILES, { auth: {}, middleware: [customAuthMiddleware] });
  const anon = await get(router, '/secret');
  assert.equal(anon.status, 303);
  assert.equal(anon.headers.get('location'), '/login?next=%2Fsecret');
  const authed = await get(router, '/secret', { 'x-better-token': 'tok-ada' });
  assert.equal(authed.status, 200);
  assert.ok((await text(authed)).includes('<p>Ada:7</p>'));
});

test('role guards check the foreign session user', async () => {
  const { router } = await makeApp(TEST_FILES, { auth: {}, middleware: [customAuthMiddleware] });
  const bob = await get(router, '/admin', { 'x-better-token': 'tok-bob' });
  assert.equal(bob.status, 303);
  assert.equal(bob.headers.get('location'), '/');
  const ada = await get(router, '/admin', { 'x-better-token': 'tok-ada' });
  assert.equal(ada.status, 200);
});

test('CSRF binds to the foreign session object, per session', async () => {
  const { router } = await makeApp(TEST_FILES, { auth: {}, csrf: { secret: SECRET }, middleware: [customAuthMiddleware] });
  const bindingAda = JSON.stringify(LIB['tok-ada']);
  const bindingBob = JSON.stringify(LIB['tok-bob']);
  assert.notEqual(csrfToken(bindingAda, SECRET), csrfToken(bindingBob, SECRET), 'tokens differ per session');

  // form field path
  const bad = await router.handle(new Request('http://test.local/submit', {
    method: 'POST', body: `_csrf=${csrfToken(bindingBob, SECRET)}`,
    headers: { 'x-better-token': 'tok-ada' },
  }));
  assert.equal(bad.status, 403, "another session's token doesn't pass");
  const good = await router.handle(new Request('http://test.local/submit', {
    method: 'POST', body: `_csrf=${csrfToken(bindingAda, SECRET)}`,
    headers: { 'x-better-token': 'tok-ada' },
  }));
  assert.equal(good.status, 303);

  // rendered token matches the page's own session
  const formPage = await text(get(router, '/secret', { 'x-better-token': 'tok-ada' }));
  // the secret page template doesn't render it; assert the injected data via loader
  // is implicitly covered: render a page that echoes it
  const { dir, router: r2 } = await makeApp({
    ...TEST_FILES,
    'pages/echo.html': '<input name="t" k-bind:value="csrfToken">',
    'pages/echo.loader.js': 'export const loader = () => ({});',
  }, { auth: {}, csrf: { secret: SECRET }, middleware: [customAuthMiddleware] });
  const html = await text(get(r2, '/echo', { 'x-better-token': 'tok-ada' }));
  const m = html.match(/name="t" value="([^"]+)"/);
  assert.ok(m, 'token rendered');
  assert.equal(m[1], csrfToken(bindingAda, SECRET));
});

test('the foreign auth handler mounts as path-scoped middleware', async () => {
  // auth.handler(request) → Response  (Better Auth's exact contract)
  const handler = async (req) => {
    const url = new URL(req.url);
    return new Response(`handled ${url.pathname} ${req.method}`, { status: 200 });
  };
  const { router } = await makeApp(TEST_FILES, {
    middleware: [{ path: '/api/auth', handler }],
  });
  const res = await get(router, '/api/auth/callback/discord?code=x');
  assert.equal(res.status, 200);
  assert.ok((await text(res)).includes('handled /api/auth/callback/discord GET'));
  const postRes = await router.handle(new Request('http://test.local/api/auth/sign-in/email', { method: 'POST', body: 'email=a' }));
  assert.equal(postRes.status, 200, 'POSTs reach the handler too');
});