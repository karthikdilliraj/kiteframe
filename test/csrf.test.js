import { test } from 'bun:test';
import assert from 'node:assert/strict';
import { mkdtempSync, mkdirSync, writeFileSync } from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { createRouter } from '../framework/router.js';
import { beginSession } from '../framework/auth.js';
import { csrfToken, csrfMatches } from '../framework/csrf.js';

const SECRET = 'test-secret-1234567890';

const makeApp = async (files, routerOpts = {}) => {
  const dir = mkdtempSync(path.join(os.tmpdir(), 'kitekit-csrf-'));
  for (const [rel, content] of Object.entries(files)) {
    const p = path.join(dir, rel);
    mkdirSync(path.dirname(p), { recursive: true });
    writeFileSync(p, content);
  }
  return { dir, router: await createRouter({ root: dir, ...routerOpts }) };
};
const post = (router, p, body, opts = {}) => router.handle(new Request(`http://test.local${p}`, {
  method: 'POST',
  body,
  headers: { ...(opts.cookie ? { cookie: opts.cookie } : {}), ...(opts.header ? { 'x-kite-csrf': opts.header } : {}) },
}));
const text = async (res) => (await res).text();

const ACTION_OK = 'pages/submit.html';
const FILES = {
  'layouts/default.html': '<html><head></head><body><main k-html="children"></main></body></html>',
  'pages/submit.html': '<p>done</p>',
  'pages/submit.loader.js': 'export const loader = () => ({});',
  'pages/submit.action.js': 'export const action = () => "/submit";',
};
const AUTH = { secret: SECRET, getUser: (s) => ({ name: 'ada', role: s.role }) };

test('csrfToken is deterministic per session and unforgeable across sessions', () => {
  assert.equal(csrfToken('sessA', SECRET), csrfToken('sessA', SECRET));
  assert.notEqual(csrfToken('sessA', SECRET), csrfToken('sessB', SECRET));
  assert.ok(csrfMatches('sessA', SECRET, csrfToken('sessA', SECRET)));
  assert.ok(!csrfMatches('sessA', SECRET, csrfToken('sessB', SECRET)));
  assert.ok(!csrfMatches('sessA', SECRET, 'forged'));
  assert.ok(!csrfMatches('sessA', SECRET, null));
});

test('sessioned POSTs are rejected without a token and pass with one', async () => {
  const { router } = await makeApp(FILES, { auth: AUTH, csrf: { secret: SECRET } });
  const { token } = beginSession({ id: 1 }, { secret: SECRET });
  const cookie = `kitekit.sid=${token}`;
  const noToken = await post(router, '/submit', '', { cookie });
  assert.equal(noToken.status, 403);
  const forged = await post(router, '/submit', '_csrf=wrong', { cookie });
  assert.equal(forged.status, 403);
  const good = await post(router, '/submit', `_csrf=${csrfToken(token, SECRET)}`, { cookie });
  assert.equal(good.status, 303);
  assert.equal(good.headers.get('location'), '/submit');
});

test('the x-kite-csrf header works for fetch-style actions', async () => {
  const { router } = await makeApp(FILES, { auth: AUTH, csrf: { secret: SECRET } });
  const { token } = beginSession({ id: 1 }, { secret: SECRET });
  const res = await post(router, '/submit', '', { cookie: `kitekit.sid=${token}`, header: csrfToken(token, SECRET) });
  assert.equal(res.status, 303);
});

test('anonymous POSTs are not gated', async () => {
  const { router } = await makeApp(FILES, { auth: AUTH, csrf: { secret: SECRET } });
  const res = await post(router, '/submit', '');
  assert.equal(res.status, 303, 'no session → no CSRF requirement');
});

test('pages receive a cache-safe per-session csrfToken in their data', async () => {
  const files = {
    'layouts/default.html': '<html><head></head><body><main k-html="children"></main></body></html>',
    'pages/form.html': '<form method="post" action="/submit"><input type="hidden" name="_csrf" k-bind:value="csrfToken"></form>',
    'pages/form.loader.js': 'export const loader = () => ({});',
    ...FILES,
  };
  const { router } = await makeApp(files, { auth: AUTH, csrf: { secret: SECRET } });
  const { token } = beginSession({ id: 2 }, { secret: SECRET });
  const html = await text(router.handle(new Request('http://test.local/form', { headers: { cookie: `kitekit.sid=${token}` } })));
  const m = html.match(/name="_csrf" value="([^"]+)"/);
  assert.ok(m, 'hidden field rendered with a token');
  assert.equal(m[1], csrfToken(token, SECRET), 'rendered token matches the session');
  // anonymous render gets the (constant, unused) anonymous token:
  const anonHtml = await text(router.handle(new Request('http://test.local/form')));
  assert.ok(/name="_csrf" value="[^"]+"/.test(anonHtml));
});