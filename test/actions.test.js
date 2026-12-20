// Action failure helpers: fail() re-renders the route's page in place.
import { test } from 'bun:test';
import assert from 'node:assert/strict';
import { mkdtempSync, mkdirSync, writeFileSync } from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { createRouter } from '../framework/router.js';
import { fail, ActionFailure } from '../framework/actions.js';

const makeApp = async (files, routerOpts = {}) => {
  const dir = mkdtempSync(path.join(os.tmpdir(), 'kitekit-actions-'));
  for (const [rel, content] of Object.entries(files)) {
    const p = path.join(dir, rel);
    mkdirSync(path.dirname(p), { recursive: true });
    writeFileSync(p, content);
  }
  return { dir, router: await createRouter({ root: dir, ...routerOpts }) };
};
const post = (router, p, body) => router.handle(new Request(`http://test.local${p}`, { method: 'POST', body }));
const text = async (res) => (await res).text();

const LAYOUT = '<html><head></head><body><main k-html="children"></main></body></html>';
const ACTIONS_MODULE = path.join(import.meta.dir, '..', 'framework', 'actions.js');
const FILES = {
  'layouts/default.html': LAYOUT,
  'pages/form.html': '<p k-if="errors">bad: <span k-text="errors.title"></span></p><p k-text="greeting"></p><input k-bind:value="(values && values.title) || \'\'">',
  'pages/form.loader.js': 'export const loader = () => ({ title: "Form", greeting: "hello" });',
  'pages/form.action.js': `import { fail } from '${ACTIONS_MODULE}';\nexport const action = ({ form }) => form.get("title") === "ok" ? "/form" : fail(422, { errors: { title: "required" }, values: { title: form.get("title") } });`,
};

test('fail() builds an ActionFailure with status and data', () => {
  const f = fail(422, { errors: { x: 1 } });
  assert.ok(f instanceof ActionFailure);
  assert.equal(f.status, 422);
  assert.deepEqual(f.data, { errors: { x: 1 } });
});

test('a failing action re-renders the page in place with errors and values', async () => {
  const { router } = await makeApp(FILES);
  const res = await post(router, '/form', 'title=bad');
  assert.equal(res.status, 422);
  const html = await text(res);
  assert.ok(html.includes('bad: <span>required</span>'), 'errors rendered');
  assert.ok(html.includes('<p>hello</p>'), 'loader data still present');
  assert.ok(html.includes('value="bad"'), 'values round-tripped into the form');
  const ok = await post(router, '/form', 'title=ok');
  assert.equal(ok.status, 303, 'success path untouched');
});

test('fail() skips the page cache but leaves GET caching intact', async () => {
  const files = { ...FILES, 'pages/form.page.js': 'export default { cache: 60 };' };
  const { router } = await makeApp(files);
  const firstGet = await text(router.handle(new Request('http://test.local/form')));
  const failed = await post(router, '/form', 'title=nope');
  assert.equal(failed.status, 422, 'failure never serves cached 200');
  const afterGet = await text(router.handle(new Request('http://test.local/form')));
  assert.equal(afterGet, firstGet, 'GET cache unaffected by the failed POST');
});

test('fail() responses carry security headers like any page', async () => {
  const { router } = await makeApp(FILES, { security: {} });
  const res = await post(router, '/form', 'title=x');
  assert.equal(res.status, 422);
  assert.equal(res.headers.get('x-frame-options'), 'DENY');
});