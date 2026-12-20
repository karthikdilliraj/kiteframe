// Store seams: pluggable rate-limit and page-cache backends for multi-instance apps.
import { test } from 'bun:test';
import assert from 'node:assert/strict';
import { mkdtempSync, mkdirSync, writeFileSync } from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { createRouter } from '../framework/router.js';
import { rateLimit } from '../framework/security.js';

const mkApp = (files) => {
  const dir = mkdtempSync(path.join(os.tmpdir(), 'kitekit-stores-'));
  for (const [rel, content] of Object.entries(files)) {
    const p = path.join(dir, rel);
    mkdirSync(path.dirname(p), { recursive: true });
    writeFileSync(p, content);
  }
  return dir;
};
const get = (router, p) => router.handle(new Request(`http://test.local${p}`));
const text = async (res) => (await res).text();

test('rateLimit shares budgets through an injected store, isolates without one', async () => {
  const underlying = new Map();
  const store = {
    async get(k) { return underlying.get(k) ?? null; },
    async set(k, v) { underlying.set(k, v); },
  };
  const a = rateLimit({ max: 2, key: () => 'u', store });
  const b = rateLimit({ max: 2, key: () => 'u', store }); // another "instance"
  const req = () => new Request('http://x/');
  assert.equal(await a(req()), undefined);
  assert.equal(await a(req()), undefined);
  const limited = await b(req());
  assert.equal(limited.status, 429, 'shared store ⇒ shared budget across limiters');

  const c = rateLimit({ max: 1, key: () => 'u' });
  const d = rateLimit({ max: 1, key: () => 'u' });
  assert.equal(await c(req()), undefined);
  assert.equal((await c(req())).status, 429);
  assert.equal(await d(req()), undefined, 'default per-instance maps never bleed');
});

test('cacheStore shares cached pages across router instances', async () => {
  const underlying = new Map();
  const cacheStore = {
    async get(k) { return underlying.get(k) ?? null; },
    async set(k, v) { underlying.set(k, v); },
    async clear() { underlying.clear(); },
  };
  const A = { // instance A renders "1"
    'layouts/default.html': '<html><head></head><body><main k-html="children"></main></body></html>',
    'pages/index.html': '<p k-text="n"></p>',
    'pages/index.loader.js': 'export let n = 0; export const loader = () => ({ n: ++n });',
    'pages/index.page.js': 'export default { cache: 60 };',
  };
  const B = { // instance B would render "B" if its loader ever ran
    ...A,
    'pages/index.loader.js': 'export const loader = () => ({ n: "B" });',
  };
  const routerA = await createRouter({ root: mkApp(A), cacheStore });
  const routerB = await createRouter({ root: mkApp(B), cacheStore });
  const a1 = await text(get(routerA, '/'));
  assert.ok(a1.includes('<p>1</p>'));
  const b1 = await text(get(routerB, '/'));
  assert.equal(b1, a1, "instance B serves A's cached HTML — its loader never ran");
  await routerB.clearCache();
  const b2 = await text(get(routerB, '/'));
  assert.ok(b2.includes('<p>B</p>'), 'clear → miss → B renders itself');
  await routerA.clearCache();
});

test('cacheStore expiry is honored by whatever backend stores it', async () => {
  const underlying = new Map();
  let now = 1000;
  const cacheStore = {
    async get(k) { return underlying.get(k) ?? null; },
    async set(k, v) { underlying.set(k, v); },
    async clear() { underlying.clear(); },
  };
  const dir = mkApp({
    'layouts/default.html': '<html><head></head><body><main k-html="children"></main></body></html>',
    'pages/index.html': '<p k-text="n"></p>',
    'pages/index.loader.js': 'export let n = 0; export const loader = () => ({ n: ++n });',
    'pages/index.page.js': 'export default { cache: 60 };',
  });
  const router = await createRouter({ root: dir, cacheStore });
  const first = await text(get(router, '/'));
  underlying.forEach((v) => { v.expires = Date.now() - 1; }); // age every entry past TTL
  const second = await text(get(router, '/'));
  assert.notEqual(second, first, 'expired backend entries are misses');
  assert.ok(second.includes('<p>2</p>'), 'loader re-ran');
});