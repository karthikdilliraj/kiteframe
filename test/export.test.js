// Static export tests — pages, assets, skip rules, dynamic enumeration, base URLs.
import { test } from 'bun:test';
import assert from 'node:assert/strict';
import { mkdtempSync, mkdirSync, writeFileSync, existsSync, readFileSync, rmSync } from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { spawnSync } from 'node:child_process';
import { exportApp } from '../framework/export.js';
import packageMetadata from '../package.json' with { type: 'json' };

const makeApp = (files) => {
  const dir = mkdtempSync(path.join(os.tmpdir(), 'kitekit-export-'));
  for (const [rel, content] of Object.entries(files)) {
    const p = path.join(dir, rel);
    mkdirSync(path.dirname(p), { recursive: true });
    writeFileSync(p, content);
  }
  return dir;
};

test('export renders pages + payloads and copies client assets', async () => {
  const dir = makeApp({
    'layouts/default.html': '<html><head><link rel="stylesheet" href="/public/style.css"></head><body><main k-html="children"></main></body></html>',
    'pages/index.html': '<h1 k-text="name"></h1>',
    'pages/index.loader.js': 'export const loader = () => ({ title: "X", name: "Static me" });',
    'pages/about.html': '<p>about</p>',
    'pages/about.loader.js': 'export const loader = () => ({});',
    'pages/card.html': '<div k-hydrate="c" k-with="{ n }"><span k-text="n"></span></div>',
    'pages/card.loader.js': 'export const loader = () => ({ n: 3 });',
    'pages/card.islands.js': 'import { defineFine, bootFine } from "/fine.js"; defineFine("c", {}); bootFine();',
    'public/style.css': 'body { color: red; }',
    'themes/default/index.js': 'export default {};',
    'themes/default/style.css': '/* dark-ish */',
    'components/pill/index.js': 'export default { element: true, partial: "pill.html", css: "pill.css" };',
    'components/pill/pill.html': '<span class="pill">p</span>',
    'components/pill/pill.css': '.pill {}',
  });
  const report = await exportApp({ root: dir });
  assert.ok(report.pages.includes('index.html'));
  assert.ok(report.pages.includes('about.html'));
  assert.ok(report.pages.includes('card.html'));
  const home = readFileSync(path.join(report.out, 'index.html'), 'utf8');
  assert.ok(home.includes('<h1>Static me</h1>'), 'loader data rendered');
  assert.ok(home.includes('href="/public/style.css"'), 'asset URLs left absolute at root hosting');
  const card = readFileSync(path.join(report.out, 'card.html'), 'utf8');
  assert.ok(card.includes('data-kite="c"'), 'island payload exported');
  assert.ok(card.includes('/pages/card.islands.js'), 'islands entry referenced');
  // assets copied at their original paths
  assert.ok(existsSync(path.join(report.out, 'public/style.css')));
  assert.ok(existsSync(path.join(report.out, 'pages/card.islands.js')));
  assert.ok(existsSync(path.join(report.out, 'themes/default/style.css')));
  assert.ok(existsSync(path.join(report.out, 'components/pill/pill.css')));
  const runtime = readFileSync(path.join(report.out, 'fine.js'), 'utf8');
  assert.doesNotMatch(runtime, /from ["']\.\.\/src\//);
  assert.match(runtime, /bootFine/);
});

test('export skips guards, actions and unenumerated dynamics — with reasons', async () => {
  const dir = makeApp({
    'pages/secret.html': '<p>s</p>',
    'pages/secret.page.js': 'export default { auth: true };',
    'pages/handled.html': '<p>h</p>',
    'pages/handled.action.js': 'export const action = () => "/";',
    'pages/items/[id].html': '<p x k-text="v"></p>',
    'pages/items/[id].loader.js': 'export const loader = ({ params }) => ({ v: params.id });',
    'pages/index.html': '<p>i</p>',
    'pages/index.loader.js': 'export const loader = () => ({});',
  });
  const report = await exportApp({ root: dir });
  assert.ok(!report.pages.includes('secret.html'), 'guarded pages never exported');
  assert.ok(!report.pages.includes('handled.html'), 'action pages never exported');
  assert.ok(!report.pages.some((p) => p.startsWith('items/')), 'dynamic without enumeration skipped');
  assert.ok(report.skipped.some((s) => s.includes('secret') && s.includes('guard')));
  assert.ok(report.skipped.some((s) => s.includes('handled') && s.includes('action')));
  assert.ok(report.skipped.some((s) => s.includes('items/[id]')));
});

test('export enumerates dynamic segments from page.js export list', async () => {
  const dir = makeApp({
    'pages/items/[slug].html': '<p k-text="title"></p>',
    'pages/items/[slug].loader.js': 'export const loader = ({ params }) => ({ title: "post-" + params.slug });',
    'pages/items/[slug].page.js': 'export default { export: ["alpha", "beta"] };',
  });
  const report = await exportApp({ root: dir });
  assert.ok(report.pages.includes('items/alpha.html'));
  assert.ok(report.pages.includes('items/beta.html'));
  assert.ok(readFileSync(path.join(report.out, 'items/alpha.html'), 'utf8').includes('post-alpha'));
  assert.ok(readFileSync(path.join(report.out, 'items/beta.html'), 'utf8').includes('post-beta'));
});

test('export rewrites absolute URLs under a base path', async () => {
  const dir = makeApp({
    'layouts/default.html': '<html><head></head><body><main k-html="children"></main></body></html>',
    'pages/index.html': '<link rel="stylesheet" href="/public/style.css"><a href="/todos">t</a>',
    'pages/index.loader.js': 'export const loader = () => ({});',
    'pages/todos.html': '<p>t</p>',
    'pages/todos.loader.js': 'export const loader = () => ({});',
    'public/style.css': 'body {}',
  });
  const report = await exportApp({ root: dir, base: '/site' });
  const html = readFileSync(path.join(report.out, 'index.html'), 'utf8');
  assert.ok(html.includes('href="/site/public/style.css"'), html);
  assert.ok(html.includes('href="/site/todos"'), 'route links rewritten too');
});

test('kiteframe export CLI runs the same pipeline', () => {
  const dir = makeApp({
    'pages/index.html': '<p i k-text="x"></p>',
    'pages/index.loader.js': 'export const loader = () => ({ x: "cli" });',
    'pages/index.page.js': 'export default { cache: 30 };',
  });
  const r = spawnSync('bun', [path.join(import.meta.dir, '..', 'framework', 'cli.js'), 'export', '--root', dir, '--out', 'static'], { encoding: 'utf8' });
  assert.equal(r.status, 0, r.stderr);
  assert.ok(r.stdout.includes('Exported 1 pages'), r.stdout);
  assert.ok(existsSync(path.join(dir, 'static', 'index.html')));
  assert.ok(readFileSync(path.join(dir, 'static', 'index.html'), 'utf8').includes('cli'));
});
const browser = process.env.KITE_BROWSER;
test.skipIf(!browser)('an exported island responds to clicks under a base path in Chromium', async () => {
  const dir = makeApp({
    'layouts/default.html': '<html><body><main k-html="children"></main></body></html>',
    'pages/index.html': `<article k-for="n in [1, 5]" k-hydrate="counter" k-with="{ count: n }">
      <button k-on:click="inc()">+</button><output k-text="count"></output>
    </article>`,
    'pages/index.islands.js': `import { bootFine } from '/fine.js';
      bootFine();
      bootFine();
      document.querySelectorAll('button')[1].click();
      queueMicrotask(() => {
        document.body.dataset.result = [...document.querySelectorAll('output')].map((el) => el.textContent).join(',');
      });`,
    'themes/default/index.js': 'export default { runtime: "runtime.js", components: ["counter"] };',
    'themes/default/runtime.js': `import { store } from '${packageMetadata.name}/fine'; store.step = 2;`,
    'components/counter/index.js': 'export default { island: { name: "counter", file: "island.js" } };',
    'components/counter/island.js': `import { defineFine, store } from '/fine.js';
      import { increment } from '/lib/increment.js';
      defineFine('counter', { init: (state) => ({ inc() { state.count = increment(state.count, store.step); } }) });`,
    'lib/increment.js': 'export const increment = (count, step) => count + step;',
  });
  let server;
  const requests = [];
  try {
    const report = await exportApp({ root: dir, base: '/site' });
    server = Bun.serve({
      hostname: '127.0.0.1',
      port: 0,
      async fetch(request) {
        const pathname = new URL(request.url).pathname;
        if (!pathname.startsWith('/site/')) return new Response('Not found', { status: 404 });
        const file = Bun.file(path.join(report.out, pathname.slice('/site/'.length) || 'index.html'));
        const exists = await file.exists();
        requests.push(`${exists ? 200 : 404} ${pathname}`);
        return exists ? new Response(file) : new Response('Not found', { status: 404 });
      },
    });
    const child = Bun.spawn([
      browser, '--headless', '--disable-gpu', '--no-first-run', '--disable-background-networking', '--enable-logging=stderr',
      '--user-data-dir=' + path.join(dir, 'browser-profile'), '--virtual-time-budget=5000',
      '--dump-dom', `http://127.0.0.1:${server.port}/site/`,
    ], {
      stdout: 'pipe', stderr: 'pipe', signal: AbortSignal.timeout(15_000),
    });
    const [html, errors, status] = await Promise.all([child.stdout.text(), child.stderr.text(), child.exited]);
    assert.equal(status, 0, errors);
    assert.match(html, /data-result="1,7"/, [errors, ...requests, html].join('\n'));
  } finally {
    await server?.stop(true);
    rmSync(dir, { recursive: true, force: true });
  }
}, 20_000);
