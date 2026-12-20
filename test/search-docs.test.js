// Docs search integration: extraction, reindex safety, SSR page and static export.
import { test } from 'bun:test';
import assert from 'node:assert/strict';
import path from 'node:path';
import { mkdtempSync, readFileSync, rmSync, existsSync, writeFileSync, mkdirSync } from 'node:fs';
import os from 'node:os';
import packageJson from '../package.json' with { type: 'json' };
import { createRouter } from '../framework/router.js';
import { exportApp } from '../framework/export.js';
import { search } from 'kiteframe/framework/plugins/search';
import { openMeilisearch } from 'kiteframe/framework/search/meilisearch';
import {
  PUBLIC_PAGES,
  articleIdForPath,
  validatePublicPath,
  extractArticleDocument,
  collectDocsDocuments,
  collectDocsDocumentsFromExport,
  reindexDocuments,
} from '../docs/lib/search-index.js';
import {
  runtimeSearchOptions,
  indexingSearchOptions,
} from '../docs/lib/search-config.js';

const DOCS = path.join(import.meta.dir, '..', 'docs');
const ID_PATTERN = /^[A-Za-z0-9_-]{1,128}$/;

const SAMPLE_HTML = `<!doctype html>
<html><head><title>Fallback — Docs</title></head><body>
<header><nav><a href="/secret">Secret navigation chrome</a></nav></header>
<article><main>
  <h1>Guide <span class="tag">framework/guide</span></h1>
  <p>Intro about loaders and <code>ctx.search</code>.</p>
  <h2 id="setup">Setup Heading</h2>
  <p>More body text with <strong>bold</strong> words.</p>
  <h2 id="bad id">Invalid Anchor Heading</h2>
  <h3 id="123bad">Numeric Anchor Heading</h3>
  <h3 id="valid_anchor-2">Valid Second Anchor</h3>
  <nav>In-article navigation should be skipped</nav>
  <script>window.secret = "do not index";</script>
  <form><input name="secret" value="skip form"></form>
</main></article>
<footer>Footer chrome</footer></body></html>`;

test('article extraction reads only main content, title, headings, body and valid anchors', () => {
  const doc = extractArticleDocument(SAMPLE_HTML, '/guide');
  assert.equal(doc.id, articleIdForPath('/guide'));
  assert.match(doc.id, ID_PATTERN);
  assert.equal(doc.url, '/guide');
  assert.equal(doc.title, 'Guide');
  assert.deepEqual(doc.headings, [
    'Setup Heading', 'Invalid Anchor Heading', 'Numeric Anchor Heading', 'Valid Second Anchor',
  ]);
  assert.deepEqual(doc.anchors, ['/guide#setup', '/guide#valid_anchor-2']);
  assert.ok(doc.content.includes('Intro about loaders and ctx.search.'));
  assert.ok(doc.content.includes('More body text with bold words.'));
  for (const excluded of ['Secret navigation chrome', 'Footer chrome', 'In-article navigation', 'do not index', 'skip form']) {
    assert.equal(doc.content.includes(excluded), false, `excluded chrome/content: ${excluded}`);
  }
  assert.deepEqual(extractArticleDocument(SAMPLE_HTML, '/guide'), doc, 'extraction is repeatable');

  // Title fallback and invalid document boundaries.
  const fallback = extractArticleDocument('<html><head><title>Fallback Title</title></head><body><main><p>Only body</p></main></body></html>', '/fallback');
  assert.equal(fallback.title, 'Fallback Title');
  assert.throws(() => extractArticleDocument('<html><body><nav>just nav</nav></body></html>', '/x'), /no <main> or <article>/);
  assert.throws(() => extractArticleDocument('', '/x'), /empty/);
  assert.throws(() => extractArticleDocument(SAMPLE_HTML, 'https://example.com/guide'), /root-relative/);
});

test('public path validation and stable article identity reject assets, remote URLs and traversal', () => {
  for (const good of ['/', '/plugins', '/api/router', '/realtime-export']) {
    assert.equal(validatePublicPath(good), good);
    assert.match(articleIdForPath(good), ID_PATTERN);
  }
  for (const bad of [
    '', 'plugins', 'https://example.com/plugins', 'http://docs.local/plugins', '//evil.example/x',
    '/../secret', '/api/../secret', '/plugins?x=1', '/plugins#database', '/plugins\\x',
    '/public/style.css', '/themes/default/index.js', '/components/x/x.css', '/src/index.js',
    '/pages/plugins.html', '/lib/page.js', '/assets/app.js', '/logo.png', '/docs.css', '/data.json',
  ]) {
    assert.throws(() => validatePublicPath(bad), /path|Unsafe|Static/, bad);
  }
  assert.equal(articleIdForPath('/'), 'page-home');
  assert.equal(articleIdForPath('/api/router'), articleIdForPath('/api/router'));
  assert.notEqual(articleIdForPath('/api/router'), articleIdForPath('/api-router'));
  assert.notEqual(articleIdForPath('/a-b'), articleIdForPath('/a/b'));
});

test('the explicit public page list covers every docs route and indexes rendered docs content', async () => {
  const router = await createRouter({ root: DOCS });
  let routes;
  try { routes = router.routes.map((route) => route.path).sort(); }
  finally { await router.close(); }
  assert.deepEqual([...PUBLIC_PAGES].sort(), routes, 'every docs route is explicitly listed (except 404)');

  const documents = await collectDocsDocuments();
  assert.equal(documents.length, PUBLIC_PAGES.length);
  const byPath = new Map(documents.map((doc) => [doc.url, doc]));
  assert.equal(byPath.size, documents.length, 'one stable document per public page');
  assert.equal(byPath.has('/404'), false);
  assert.ok(documents.every((doc) => ID_PATTERN.test(doc.id)));
  assert.equal(new Set(documents.map((doc) => doc.id)).size, documents.length);

  const plugins = byPath.get('/plugins');
  assert.equal(plugins.title, 'Plugins');
  assert.ok(plugins.headings.includes('Search plugin'));
  assert.ok(plugins.anchors.includes('/plugins#search'));
  assert.ok(plugins.content.includes('server-only'));
  // Navigation chrome from the docs layout and static asset content is absent.
  assert.equal(plugins.content.includes('Configuration reference'), false);
  assert.equal(plugins.content.includes('theme-moon'), false);
  const home = byPath.get('/');
  assert.equal(home.title, 'Build server-rendered apps');
  assert.ok(home.content.includes('static HTML'));
  assert.equal(home.content.includes('Scaffold'), false, 'other pages are not mixed in');
  assert.equal(documents.some((doc) => doc.url.startsWith('/public') || doc.url.endsWith('.js')), false);

  // Explicit input only: duplicate paths and empty lists are rejected before rendering.
  await assert.rejects(collectDocsDocuments({ pages: [] }), /non-empty/);
  await assert.rejects(collectDocsDocuments({ pages: ['/', '/'] }), /Duplicate/);
  await assert.rejects(collectDocsDocuments({ pages: ['https://example.com'] }), /root-relative/);
});

test('exported docs pages extract the same public documents and reject missing/escaping files', async () => {
  const out = mkdtempSync(path.join(os.tmpdir(), 'kiteframe-docs-search-export-'));
  try {
    const report = await exportApp({ root: DOCS, out });
    assert.equal(report.skipped.length, 0);
    assert.ok(report.pages.includes('search.html'));
    const fromExport = collectDocsDocumentsFromExport(out);
    const rendered = await collectDocsDocuments();
    assert.deepEqual(fromExport.map((d) => d.id), rendered.map((d) => d.id));
    assert.deepEqual(fromExport.map((d) => d.url), rendered.map((d) => d.url));
    assert.deepEqual(fromExport.map((d) => d.title), rendered.map((d) => d.title));
    assert.deepEqual(fromExport.map((d) => d.anchors), rendered.map((d) => d.anchors));
    assert.deepEqual(fromExport.map((d) => d.headings), rendered.map((d) => d.headings));
    assert.deepEqual(fromExport.map((d) => d.content), rendered.map((d) => d.content));

    const partial = mkdtempSync(path.join(os.tmpdir(), 'kiteframe-docs-partial-'));
    try {
      writeFileSync(path.join(partial, 'index.html'), '<html><body><main><h1>Home</h1><p>Body</p></main></body></html>');
      assert.throws(() => collectDocsDocumentsFromExport(partial, ['/', '/missing']), /not found/);
      assert.throws(() => collectDocsDocumentsFromExport(path.join(partial, 'nope')), /not found/);
    } finally {
      rmSync(partial, { recursive: true, force: true });
    }
  } finally {
    rmSync(out, { recursive: true, force: true });
  }
});

function memoryAdapter(overrides = {}) {
  const docs = new Map();
  const calls = [];
  const adapter = {
    docs,
    calls,
    failDelete: false,
    async setup() {
      calls.push(['setup']);
      if (overrides.setup) return overrides.setup(adapter);
      return { index: 'docs' };
    },
    async listIds() {
      calls.push(['listIds']);
      if (overrides.listIds) return overrides.listIds(adapter);
      return [...docs.keys()];
    },
    async index(list) {
      calls.push(['index', list.map((doc) => doc.id)]);
      if (overrides.index) return overrides.index(adapter, list);
      for (const doc of list) docs.set(doc.id, structuredClone(doc));
      return { indexed: list.length };
    },
    async delete(ids) {
      calls.push(['delete', [...ids]]);
      if (adapter.failDelete) throw new Error('simulated delete failure');
      if (overrides.delete) return overrides.delete(adapter, ids);
      for (const id of ids) docs.delete(id);
      return { deleted: ids.length };
    },
    async query() { return { query: '', hits: [], total: 0, limit: 10, offset: 0 }; },
  };
  return adapter;
}

const pageDoc = (id, title, content) => ({
  id, title, url: `/${id}`, content, headings: [`${title} heading`], anchors: [],
});

test('reindexing updates edits by stable id and removes stale pages only after writes succeed', async () => {
  const adapter = memoryAdapter();
  const first = await reindexDocuments(adapter, [
    pageDoc('guide', 'Guide', 'First version about loaders'),
    pageDoc('old-page', 'Old page', 'Removed later'),
  ]);
  assert.deepEqual(first, { indexed: 2, deleted: 0, deletedIds: [], ids: ['guide', 'old-page'] });
  assert.deepEqual(adapter.calls, [['setup'], ['listIds'], ['index', ['guide', 'old-page']]]);
  assert.equal(adapter.docs.get('guide').content, 'First version about loaders');

  // Edit one page, add one, remove one: same id replaces content, stale deleted last.
  adapter.calls.length = 0;
  const second = await reindexDocuments(adapter, [
    pageDoc('guide', 'Guide', 'Edited version about indexing'),
    pageDoc('new-page', 'New page', 'Fresh content'),
  ]);
  assert.deepEqual(second, { indexed: 2, deleted: 1, deletedIds: ['old-page'], ids: ['guide', 'new-page'] });
  assert.deepEqual(adapter.calls, [
    ['setup'], ['listIds'], ['index', ['guide', 'new-page']], ['delete', ['old-page']],
  ]);
  assert.deepEqual([...adapter.docs.keys()].sort(), ['guide', 'new-page']);
  assert.equal(adapter.docs.get('guide').content, 'Edited version about indexing');

  // Repeat with the same documents: setup/index still repeatable, no delete.
  adapter.calls.length = 0;
  const third = await reindexDocuments(adapter, [
    pageDoc('guide', 'Guide', 'Edited version about indexing'),
    pageDoc('new-page', 'New page', 'Fresh content'),
  ]);
  assert.deepEqual(third, { indexed: 2, deleted: 0, deletedIds: [], ids: ['guide', 'new-page'] });
  assert.equal(adapter.calls.some(([name]) => name === 'delete'), false);
});

test('partial reindex failures preserve a usable index and keep stale ids for retry', async () => {
  // Invalid/duplicate input never touches the adapter.
  const untouched = memoryAdapter();
  await assert.rejects(reindexDocuments(untouched, [pageDoc('a', 'A', 'one'), pageDoc('a', 'B', 'two')]), /Duplicate/);
  await assert.rejects(reindexDocuments(untouched, [{ id: 'bad id', title: 'x', url: '/x', content: 'y' }]), /id/);
  assert.deepEqual(untouched.calls, []);

  // Setup failure leaves previous docs alone.
  const setupFail = memoryAdapter({ setup(adapter) {
    if (adapter.docs.size) throw new Error('settings task failed');
    for (const doc of [pageDoc('a', 'A', 'old'), pageDoc('b', 'B', 'old')]) adapter.docs.set(doc.id, doc);
  } });
  setupFail.docs.set('a', pageDoc('a', 'A', 'old'));
  setupFail.docs.set('b', pageDoc('b', 'B', 'old'));
  await assert.rejects(reindexDocuments(setupFail, [pageDoc('a', 'A', 'new')]), /settings task failed/);
  assert.deepEqual(setupFail.calls, [['setup']]);
  assert.deepEqual([...setupFail.docs.keys()].sort(), ['a', 'b']);
  assert.equal(setupFail.docs.get('a').content, 'old');

  // listIds failure happens before any writes.
  const listFail = memoryAdapter({ listIds() { throw new Error('fetch failed'); } });
  listFail.docs.set('a', pageDoc('a', 'A', 'old'));
  await assert.rejects(reindexDocuments(listFail, [pageDoc('b', 'B', 'new')]), /fetch failed/);
  assert.deepEqual(listFail.calls, [['setup'], ['listIds']]);
  assert.deepEqual([...listFail.docs.keys()], ['a']);

  // Indexing failure after a partial write leaves the index searchable and skips deletion.
  const indexFail = memoryAdapter({ index(adapter, list) {
    adapter.docs.set(list[0].id, structuredClone(list[0]));
    throw new Error('indexing task failed');
  } });
  indexFail.docs.set('a', pageDoc('a', 'A', 'old'));
  indexFail.docs.set('b', pageDoc('b', 'B', 'old'));
  await assert.rejects(reindexDocuments(indexFail, [pageDoc('a', 'A', 'new'), pageDoc('c', 'C', 'new')]), /indexing task failed/);
  assert.deepEqual(indexFail.calls.map(([name]) => name), ['setup', 'listIds', 'index']);
  assert.equal(indexFail.docs.get('a').content, 'new', 'updated doc is usable');
  assert.equal(indexFail.docs.has('b'), true, 'stale doc remains searchable until a successful run');
  assert.equal(indexFail.docs.has('c'), false);

  // Delete failure leaves new documents indexed; a retry removes stale ids.
  const deleteFail = memoryAdapter();
  deleteFail.docs.set('a', pageDoc('a', 'A', 'old'));
  deleteFail.docs.set('b', pageDoc('b', 'B', 'old'));
  deleteFail.failDelete = true;
  await assert.rejects(reindexDocuments(deleteFail, [pageDoc('a', 'A', 'new'), pageDoc('c', 'C', 'new')]), /delete failure/);
  assert.equal(deleteFail.docs.get('a').content, 'new');
  assert.equal(deleteFail.docs.has('c'), true);
  assert.equal(deleteFail.docs.has('b'), true);
  deleteFail.failDelete = false;
  deleteFail.calls.length = 0;
  const retry = await reindexDocuments(deleteFail, [pageDoc('a', 'A', 'new'), pageDoc('c', 'C', 'new')]);
  assert.deepEqual(retry, { indexed: 2, deleted: 1, deletedIds: ['b'], ids: ['a', 'c'] });
  assert.deepEqual([...deleteFail.docs.keys()].sort(), ['a', 'c']);
  assert.deepEqual(deleteFail.calls, [['setup'], ['listIds'], ['index', ['a', 'c']], ['delete', ['b']]]);
});

const fakeSearchAdapter = (query) => ({
  calls: [],
  async query(text, options) { this.calls.push({ text, options }); return query(text, options); },
  async setup() { return { index: 'docs' }; },
  async index() { return { indexed: 0 }; },
  async delete() { return { deleted: 0 }; },
  async listIds() { return []; },
});

async function docsRouter(plugins = []) {
  return createRouter({ root: DOCS, plugins });
}

test('unconfigured docs /search renders a static-safe form and never calls a service', async () => {
  const router = await docsRouter();
  try {
    const list = await router.handle(new Request('http://docs.local/search'));
    assert.equal(list.status, 200);
    const html = await list.text();
    assert.ok(html.includes('method="get"'));
    assert.ok(html.includes('action="/search"'));
    assert.ok(html.includes('name="q"'));
    assert.ok(html.includes('Search is not configured in this build'));
    assert.ok(html.includes('href="/plugins#search"'));
    assert.equal(html.includes('class="search-results"'), false);
    assert.ok(/<input[^>]*id="docs-search-q"[^>]*disabled/.test(html), 'input is disabled without a service');
    assert.ok(/<button[^>]*type="submit"[^>]*disabled/.test(html), 'button is disabled without a service');

    const queried = await router.handle(new Request('http://docs.local/search?q=loaders'));
    const queriedHtml = await queried.text();
    assert.equal(queried.status, 200);
    assert.ok(queriedHtml.includes('Search is not configured in this build'));
    assert.equal(queriedHtml.includes('class="search-results"'), false);

    // Other docs pages keep working and remain unchanged by the search page.
    const home = await router.handle(new Request('http://docs.local/'));
    assert.equal(home.status, 200);
    assert.ok((await home.text()).includes('href="/search"'));
  } finally {
    await router.close();
  }
});

test('configured docs /search queries ctx.search, renders ranked escaped results and safe states', async () => {
  const fake = fakeSearchAdapter(async (text, options) => {
    if (text === 'unavailable') throw new Error('provider down: SECRET-PROVIDER-DETAIL');
    if (text === 'none') return { query: text, hits: [], total: 0, limit: options.limit, offset: 0 };
    return {
      query: text,
      limit: options.limit,
      offset: 0,
      total: 5,
      hits: [
        {
          id: 'first', title: 'Loaders & <script>alert("title")</script>', url: '/concepts?x=1&y=2',
          snippet: 'Use <img src=x onerror=alert(1)> with ctx.search', secret: 'LEAK-ME',
        },
        { id: 'bad', title: 'Bad URL result', url: 'javascript:alert(1)', snippet: 'must be dropped' },
        { id: 'second', title: 'Second ranked result', url: 'https://example.com/docs', snippet: 'Second snippet' },
      ],
    };
  });
  const router = await docsRouter([search(fake)]);
  try {
    const idle = await router.handle(new Request('http://docs.local/search'));
    assert.equal(idle.status, 200);
    const idleHtml = await idle.text();
    assert.ok(idleHtml.includes('Enter a term above'));
    assert.equal(idleHtml.includes('class="search-results"'), false);
    assert.equal(idleHtml.includes('disabled'), false);
    assert.equal(fake.calls.length, 0, 'no query without a term');

    const response = await router.handle(new Request('http://docs.local/search?q=loaders'));
    assert.equal(response.status, 200);
    const html = await response.text();
    assert.deepEqual(fake.calls, [{ text: 'loaders', options: { limit: 10 } }]);
    assert.ok(html.includes('class="search-results"'));
    assert.ok(html.includes('Showing 2 of about 5 results for “loaders”'));
    assert.ok(html.includes('Loaders &amp; &lt;script&gt;alert("title")&lt;/script&gt;'));
    assert.ok(html.includes('Use &lt;img src=x onerror=alert(1)&gt; with ctx.search'));
    assert.ok(html.includes('href="/concepts?x=1&amp;y=2"'));
    assert.ok(html.includes('href="https://example.com/docs"'));
    assert.equal(html.includes('LEAK-ME'), false, 'extra provider fields never reach the page');
    assert.equal(html.includes('javascript:alert'), false, 'unsafe result URLs are dropped');
    assert.equal(html.includes('<script>alert'), false, 'titles/snippets are escaped by k-text');
    assert.equal(html.includes('<img src=x'), false);
    assert.ok(html.indexOf('Loaders &amp;') < html.indexOf('Second ranked result'), 'provider rank order is preserved');

    // User input is escaped in the input value and summary; options cannot be injected via query string.
    const tricky = '<script>alert("q")</script> " onfocus="alert(1)';
    const trickyRes = await router.handle(new Request(`http://docs.local/search?q=${encodeURIComponent(tricky)}&limit=100&index=evil&filter=x`));
    const trickyHtml = await trickyRes.text();
    assert.equal(trickyRes.status, 200);
    assert.equal(fake.calls.at(-1).text, tricky.replace(/\s+/g, ' ').trim());
    assert.deepEqual(fake.calls.at(-1).options, { limit: 10 }, 'client cannot change index, limit or options');
    assert.ok(trickyHtml.includes('&lt;script&gt;alert("q")&lt;/script&gt;'));
    assert.equal(trickyHtml.includes('<script>alert("q")'), false);
    assert.equal(trickyHtml.includes('onfocus="alert(1)"'), false, 'attribute-breaking input is escaped');
    assert.ok(trickyHtml.includes('&quot; onfocus=&quot;alert(1)'));

    // Empty and error states.
    const empty = await router.handle(new Request('http://docs.local/search?q=none'));
    const emptyHtml = await empty.text();
    assert.equal(empty.status, 200);
    assert.ok(emptyHtml.includes('No documentation pages matched'));
    assert.ok(emptyHtml.includes('“<span>none</span>”'));
    assert.equal(emptyHtml.includes('class="search-results"'), false);

    const failed = await router.handle(new Request('http://docs.local/search?q=unavailable'));
    const failedHtml = await failed.text();
    assert.equal(failed.status, 200);
    assert.ok(failedHtml.includes('Search is temporarily unavailable. Please try again.'));
    assert.equal(failedHtml.includes('SECRET-PROVIDER-DETAIL'), false, 'provider errors are not exposed');
    assert.ok(failedHtml.includes('action="/search"'), 'form remains usable after an error');

    const tooLong = await router.handle(new Request(`http://docs.local/search?q=${'a'.repeat(300)}`));
    const tooLongHtml = await tooLong.text();
    assert.equal(tooLong.status, 200);
    assert.ok(tooLongHtml.includes('Search queries are limited to 256 characters'));
    assert.equal(fake.calls.at(-1).text, 'unavailable', 'too-long query never reaches the adapter');
    assert.equal(fake.calls.length, 4);

    // Normal docs pages do not query search.
    const before = fake.calls.length;
    const home = await router.handle(new Request('http://docs.local/'));
    assert.equal(home.status, 200);
    assert.equal(fake.calls.length, before);
  } finally {
    await router.close();
  }
});

test('static export includes /search in its unconfigured state without service credentials', async () => {
  const out = mkdtempSync(path.join(os.tmpdir(), 'kiteframe-docs-static-'));
  const saved = {
    url: process.env.MEILISEARCH_URL,
    search: process.env.MEILISEARCH_SEARCH_KEY,
    index: process.env.MEILISEARCH_INDEX_KEY,
  };
  process.env.MEILISEARCH_URL = 'http://127.0.0.1:1';
  process.env.MEILISEARCH_SEARCH_KEY = 'STATIC-EXPORT-SEARCH-SECRET';
  process.env.MEILISEARCH_INDEX_KEY = 'STATIC-EXPORT-INDEX-SECRET';
  try {
    const report = await exportApp({ root: DOCS, out });
    assert.equal(report.skipped.length, 0);
    assert.ok(report.pages.includes('search.html'));
    const html = readFileSync(path.join(out, 'search.html'), 'utf8');
    assert.ok(html.includes('method="get"'));
    assert.ok(html.includes('action="/search"'));
    assert.ok(html.includes('Search is not configured in this build'));
    assert.ok(html.includes('disabled'));
    assert.equal(html.includes('class="search-results"'), false);
    assert.equal(html.includes('STATIC-EXPORT-SEARCH-SECRET'), false);
    assert.equal(html.includes('STATIC-EXPORT-INDEX-SECRET'), false);
    assert.ok(existsSync(path.join(out, 'plugins.html')));
  } finally {
    for (const [key, value] of [['MEILISEARCH_URL', saved.url], ['MEILISEARCH_SEARCH_KEY', saved.search], ['MEILISEARCH_INDEX_KEY', saved.index]]) {
      if (value === undefined) delete process.env[key]; else process.env[key] = value;
    }
    rmSync(out, { recursive: true, force: true });
  }
});

test('docs env helpers keep search and indexing credentials separate and opt-in', () => {
  assert.equal(runtimeSearchOptions({}), null);
  const runtime = runtimeSearchOptions({
    MEILISEARCH_URL: ' http://127.0.0.1:7700 ',
    MEILISEARCH_INDEX: 'docs_custom',
    MEILISEARCH_SEARCH_KEY: 'search-secret',
    MEILISEARCH_INDEX_KEY: 'index-secret',
  });
  assert.deepEqual(runtime, { host: 'http://127.0.0.1:7700', index: 'docs_custom', searchKey: 'search-secret' });
  assert.equal(JSON.stringify(runtime).includes('index-secret'), false);
  assert.deepEqual(runtimeSearchOptions({ MEILISEARCH_URL: 'http://127.0.0.1:7700' }), {
    host: 'http://127.0.0.1:7700', index: 'kiteframe_docs',
  });
  const indexing = indexingSearchOptions({
    MEILISEARCH_URL: 'http://127.0.0.1:7700',
    MEILISEARCH_INDEX_KEY: 'index-secret',
    MEILISEARCH_SEARCH_KEY: 'search-secret',
  });
  assert.deepEqual(indexing, { host: 'http://127.0.0.1:7700', index: 'kiteframe_docs', indexKey: 'index-secret' });
  assert.equal(JSON.stringify(indexing).includes('search-secret'), false);
  assert.throws(() => indexingSearchOptions({}), /MEILISEARCH_URL/);
});

test('search plugin and Meilisearch adapter have public package exports and TS declarations', () => {
  assert.equal(typeof search, 'function');
  assert.equal(typeof openMeilisearch, 'function');
  const pkgRoot = path.join(import.meta.dir, '..');
  const expectations = [
    ['./framework/plugins/search', './types/framework/plugins/search.d.ts', './framework/plugins/search.js'],
    ['./framework/search/meilisearch', './types/framework/search/meilisearch.d.ts', './framework/search/meilisearch.js'],
  ];
  for (const [subpath, typesPath, defaultPath] of expectations) {
    assert.deepEqual(packageJson.exports[subpath], { types: typesPath, default: defaultPath });
    assert.ok(existsSync(path.join(pkgRoot, typesPath)), `${typesPath} exists`);
    assert.ok(existsSync(path.join(pkgRoot, defaultPath)), `${defaultPath} exists`);
    assert.equal(import.meta.resolve(`kiteframe/${subpath.slice(2)}`), new URL(defaultPath, `file://${pkgRoot}/`).href.replace(/^file:\/\/\/([A-Za-z]:)/, 'file:///$1'));
  }
  const searchTypes = readFileSync(path.join(pkgRoot, 'types/framework/plugins/search.d.ts'), 'utf8');
  assert.match(searchTypes, /export interface SearchAdapter/);
  assert.match(searchTypes, /export function search\(adapter: SearchAdapter\): RouterPlugin/);
  assert.match(searchTypes, /query\(text: string, options\?: SearchQueryOptions\): Promise<SearchQueryResult>/);
  const meiliTypes = readFileSync(path.join(pkgRoot, 'types/framework/search/meilisearch.d.ts'), 'utf8');
  assert.match(meiliTypes, /export interface MeilisearchOptions/);
  assert.match(meiliTypes, /export function openMeilisearch\(options: MeilisearchOptions\): MeilisearchSearchAdapter/);
  assert.match(meiliTypes, /export class SearchError extends Error/);
  assert.ok(packageJson.files.includes('framework'));
  assert.ok(packageJson.files.includes('types'));
});
