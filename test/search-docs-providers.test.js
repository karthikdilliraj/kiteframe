// Docs provider selection, static-export independence and runtime docs smoke tests.
import { test } from 'bun:test';
import assert from 'node:assert/strict';
import path from 'node:path';
import { mkdtempSync, readFileSync, rmSync } from 'node:fs';
import os from 'node:os';
import { exportApp } from '../framework/export.js';
import {
  runtimeSearchConfig,
  indexingSearchConfig,
  runtimeSearchOptions,
  indexingSearchOptions,
  resolveDocsSearchProvider,
  readDocsSearchEnv,
} from '../docs/lib/search-config.js';

const SEARCH_ENV_KEYS = [
  'DOCS_SEARCH_PROVIDER',
  'MEILISEARCH_URL', 'MEILISEARCH_INDEX', 'MEILISEARCH_SEARCH_KEY', 'MEILISEARCH_INDEX_KEY',
  'TYPESENSE_URL', 'TYPESENSE_COLLECTION', 'TYPESENSE_INDEX', 'TYPESENSE_SEARCH_KEY', 'TYPESENSE_INDEX_KEY',
  'ELASTICSEARCH_URL', 'ELASTICSEARCH_INDEX', 'ELASTICSEARCH_SEARCH_KEY', 'ELASTICSEARCH_INDEX_KEY',
];

test('docs provider config selects each provider, keeps search/index keys separate and preserves MEILISEARCH_* behavior', () => {
  assert.equal(resolveDocsSearchProvider({}), null);
  assert.equal(resolveDocsSearchProvider({ MEILISEARCH_URL: 'http://127.0.0.1:7700' }), 'meilisearch');
  assert.equal(resolveDocsSearchProvider({ TYPESENSE_URL: 'http://127.0.0.1:8108' }), 'typesense');
  assert.equal(resolveDocsSearchProvider({ ELASTICSEARCH_URL: 'http://127.0.0.1:9200' }), 'elasticsearch');
  assert.equal(
    resolveDocsSearchProvider({ MEILISEARCH_URL: 'http://127.0.0.1:7700', DOCS_SEARCH_PROVIDER: 'typesense' }),
    'typesense',
  );
  assert.throws(
    () => resolveDocsSearchProvider({ MEILISEARCH_URL: 'http://x', TYPESENSE_URL: 'http://y' }),
    /Multiple search services.*DOCS_SEARCH_PROVIDER/,
  );
  assert.throws(() => resolveDocsSearchProvider({ DOCS_SEARCH_PROVIDER: 'solr' }), /must be one of/);

  // Explicit Typesense config, defaults, key separation and alias support.
  const tsRuntime = runtimeSearchConfig({
    DOCS_SEARCH_PROVIDER: 'typesense',
    TYPESENSE_URL: ' http://127.0.0.1:8108 ',
    TYPESENSE_COLLECTION: 'docs_custom',
    TYPESENSE_SEARCH_KEY: 'ts-search-secret',
    TYPESENSE_INDEX_KEY: 'ts-index-secret',
  });
  assert.deepEqual(tsRuntime, {
    provider: 'typesense',
    options: { host: 'http://127.0.0.1:8108', collection: 'docs_custom', searchKey: 'ts-search-secret' },
  });
  assert.equal(JSON.stringify(tsRuntime).includes('ts-index-secret'), false);
  assert.deepEqual(runtimeSearchOptions({ TYPESENSE_URL: 'http://127.0.0.1:8108' }), {
    host: 'http://127.0.0.1:8108', collection: 'kiteframe_docs',
  });
  assert.deepEqual(runtimeSearchOptions({ TYPESENSE_URL: 'http://127.0.0.1:8108', TYPESENSE_INDEX: 'docs_alias' }), {
    host: 'http://127.0.0.1:8108', collection: 'docs_alias',
  });
  const tsIndex = indexingSearchConfig({
    DOCS_SEARCH_PROVIDER: 'typesense',
    TYPESENSE_URL: 'http://127.0.0.1:8108',
    TYPESENSE_SEARCH_KEY: 'ts-search-secret',
    TYPESENSE_INDEX_KEY: 'ts-index-secret',
  });
  assert.deepEqual(tsIndex, {
    provider: 'typesense',
    options: { host: 'http://127.0.0.1:8108', collection: 'kiteframe_docs', indexKey: 'ts-index-secret' },
  });
  assert.equal(JSON.stringify(tsIndex).includes('ts-search-secret'), false);
  assert.deepEqual(indexingSearchOptions({
    TYPESENSE_URL: 'http://127.0.0.1:8108', TYPESENSE_COLLECTION: 'docs_custom', TYPESENSE_INDEX_KEY: 'i',
  }), { host: 'http://127.0.0.1:8108', collection: 'docs_custom', indexKey: 'i' });

  // Explicit Elasticsearch config and key separation.
  const esRuntime = runtimeSearchConfig({
    DOCS_SEARCH_PROVIDER: 'elasticsearch',
    ELASTICSEARCH_URL: 'http://127.0.0.1:9200',
    ELASTICSEARCH_INDEX: 'docs_es',
    ELASTICSEARCH_SEARCH_KEY: 'es-search-secret',
    ELASTICSEARCH_INDEX_KEY: 'es-index-secret',
  });
  assert.deepEqual(esRuntime, {
    provider: 'elasticsearch',
    options: { host: 'http://127.0.0.1:9200', index: 'docs_es', searchKey: 'es-search-secret' },
  });
  assert.equal(JSON.stringify(esRuntime).includes('es-index-secret'), false);
  const esIndex = indexingSearchConfig({
    ELASTICSEARCH_URL: 'http://127.0.0.1:9200',
    ELASTICSEARCH_INDEX_KEY: 'es-index-secret',
    ELASTICSEARCH_SEARCH_KEY: 'es-search-secret',
  });
  assert.deepEqual(esIndex, {
    provider: 'elasticsearch',
    options: { host: 'http://127.0.0.1:9200', index: 'kiteframe_docs', indexKey: 'es-index-secret' },
  });
  assert.equal(JSON.stringify(esIndex).includes('es-search-secret'), false);

  // Runtime opt-in disabled without a URL; indexing requires the selected URL.
  assert.equal(runtimeSearchConfig({ DOCS_SEARCH_PROVIDER: 'typesense' }), null);
  assert.equal(runtimeSearchOptions({ DOCS_SEARCH_PROVIDER: 'elasticsearch' }), null);
  assert.throws(() => indexingSearchConfig({ DOCS_SEARCH_PROVIDER: 'typesense' }), /TYPESENSE_URL is required/);
  assert.throws(() => indexingSearchConfig({ DOCS_SEARCH_PROVIDER: 'elasticsearch' }), /ELASTICSEARCH_URL is required/);
  assert.throws(() => indexingSearchConfig({}), /MEILISEARCH_URL/);

  // Legacy MEILISEARCH_* helpers remain exactly compatible.
  assert.deepEqual(readDocsSearchEnv({
    MEILISEARCH_URL: 'http://127.0.0.1:7700',
    MEILISEARCH_INDEX: 'docs_custom',
    MEILISEARCH_SEARCH_KEY: 'search-secret',
    MEILISEARCH_INDEX_KEY: 'index-secret',
  }), {
    host: 'http://127.0.0.1:7700',
    index: 'docs_custom',
    searchKey: 'search-secret',
    indexKey: 'index-secret',
  });
  assert.deepEqual(runtimeSearchConfig({
    MEILISEARCH_URL: 'http://127.0.0.1:7700',
    MEILISEARCH_INDEX_KEY: 'index-secret',
  }), { provider: 'meilisearch', options: { host: 'http://127.0.0.1:7700', index: 'kiteframe_docs' } });
});

test('static docs export stays search-unconfigured and secret-free for every provider env setting', async () => {
  const out = mkdtempSync(path.join(os.tmpdir(), 'kiteframe-docs-static-providers-'));
  const saved = new Map(SEARCH_ENV_KEYS.map((key) => [key, process.env[key]]));
  try {
    Object.assign(process.env, {
      DOCS_SEARCH_PROVIDER: 'typesense',
      MEILISEARCH_URL: 'http://127.0.0.1:1',
      MEILISEARCH_SEARCH_KEY: 'STATIC-MEILI-SEARCH-SECRET',
      MEILISEARCH_INDEX_KEY: 'STATIC-MEILI-INDEX-SECRET',
      TYPESENSE_URL: 'http://127.0.0.1:1',
      TYPESENSE_SEARCH_KEY: 'STATIC-TS-SEARCH-SECRET',
      TYPESENSE_INDEX_KEY: 'STATIC-TS-INDEX-SECRET',
      ELASTICSEARCH_URL: 'http://127.0.0.1:1',
      ELASTICSEARCH_SEARCH_KEY: 'STATIC-ES-SEARCH-SECRET',
      ELASTICSEARCH_INDEX_KEY: 'STATIC-ES-INDEX-SECRET',
    });
    const report = await exportApp({ root: path.join(import.meta.dir, '..', 'docs'), out });
    assert.equal(report.skipped.length, 0);
    assert.ok(report.pages.includes('search.html'));
    const html = readFileSync(path.join(out, 'search.html'), 'utf8');
    assert.ok(html.includes('Search is not configured in this build'));
    assert.ok(html.includes('action="/search"'));
    assert.ok(html.includes('disabled'));
    assert.equal(html.includes('class="search-results"'), false);
    for (const secret of [
      'STATIC-MEILI-SEARCH-SECRET', 'STATIC-MEILI-INDEX-SECRET',
      'STATIC-TS-SEARCH-SECRET', 'STATIC-TS-INDEX-SECRET',
      'STATIC-ES-SEARCH-SECRET', 'STATIC-ES-INDEX-SECRET',
    ]) {
      assert.equal(html.includes(secret), false, `static export must not contain ${secret}`);
    }
  } finally {
    for (const [key, value] of saved) {
      if (value === undefined) delete process.env[key]; else process.env[key] = value;
    }
    rmSync(out, { recursive: true, force: true });
  }
});

function freePort() {
  const server = Bun.serve({ hostname: '127.0.0.1', port: 0, fetch: () => new Response('') });
  const port = server.port;
  server.stop(true);
  return port;
}

async function waitForServer(url, child, timeoutMs = 8000) {
  const deadline = Date.now() + timeoutMs;
  while (Date.now() < deadline) {
    try {
      const res = await fetch(url);
      if (res.status === 200) return res;
    } catch { /* not ready yet */ }
    await Bun.sleep(50);
  }
  child.kill();
  const stderr = await new Response(child.stderr).text().catch(() => '');
  const stdout = await new Response(child.stdout).text().catch(() => '');
  throw new Error(`docs server did not start at ${url}: ${stderr} ${stdout}`);
}

function childEnv(overrides) {
  const env = { ...process.env };
  for (const key of SEARCH_ENV_KEYS) delete env[key];
  return { ...env, ...overrides };
}

test('docs server starts unconfigured without search env and queries the selected provider with only its search key', async () => {
  const repo = path.join(import.meta.dir, '..');
  // Unconfigured docs server: /search is static-safe and never calls a service.
  const port = freePort();
  const unconfigured = Bun.spawn(['bun', 'docs/start.js'], {
    cwd: repo,
    env: childEnv({ PORT: String(port) }),
    stdout: 'pipe',
    stderr: 'pipe',
  });
  try {
    const response = await waitForServer(`http://127.0.0.1:${port}/search`, unconfigured);
    const html = await response.text();
    assert.ok(html.includes('Search is not configured in this build'));
    assert.ok(html.includes('disabled'));
    const home = await (await fetch(`http://127.0.0.1:${port}/`)).text();
    assert.ok(home.includes('Build server-rendered apps'));
  } finally {
    unconfigured.kill();
    await unconfigured.exited;
  }

  // Configured docs server with a fake Typesense endpoint: proves provider
  // wiring, search-key-only use, SSR UI and escaping through the real server.
  let calls = 0;
  let seenAuth = null;
  let seenQuery = null;
  const mock = Bun.serve({
    hostname: '127.0.0.1',
    port: 0,
    async fetch(req) {
      const url = new URL(req.url);
      calls += 1;
      seenAuth = req.headers.get('x-typesense-api-key');
      if (req.method !== 'GET' || url.pathname !== '/collections/docs/documents/search') {
        return Response.json({ message: 'unexpected' }, { status: 400 });
      }
      if (seenAuth !== 'TS-RUNTIME-SEARCH-KEY') {
        return Response.json({ message: 'forbidden' }, { status: 401 });
      }
      seenQuery = url.searchParams.get('q');
      return Response.json({
        found: 1,
        hits: [{
          document: { id: 'page-plugins', title: 'Plugins & <script>alert(1)</script>', url: '/plugins' },
          highlight: { content: { snippet: 'Search plugin <script>alert(1)</script> server-only docs' } },
        }],
      });
    },
  });
  const configuredPort = freePort();
  const configured = Bun.spawn(['bun', 'docs/start.js'], {
    cwd: repo,
    env: childEnv({
      PORT: String(configuredPort),
      DOCS_SEARCH_PROVIDER: 'typesense',
      TYPESENSE_URL: `http://127.0.0.1:${mock.port}`,
      TYPESENSE_COLLECTION: 'docs',
      TYPESENSE_SEARCH_KEY: 'TS-RUNTIME-SEARCH-KEY',
      TYPESENSE_INDEX_KEY: 'TS-INDEX-KEY-MUST-NOT-BE-READ',
      ELASTICSEARCH_URL: 'http://127.0.0.1:1',
      ELASTICSEARCH_INDEX_KEY: 'ES-INDEX-KEY-MUST-NOT-BE-READ',
    }),
    stdout: 'pipe',
    stderr: 'pipe',
  });
  try {
    await waitForServer(`http://127.0.0.1:${configuredPort}/`, configured);
    const response = await fetch(`http://127.0.0.1:${configuredPort}/search?q=search%20plugin`);
    assert.equal(response.status, 200);
    const html = await response.text();
    assert.ok(html.includes('class="search-results"'));
    assert.ok(html.includes('Search plugin'));
    assert.ok(html.includes('href="/plugins"'));
    assert.ok(html.includes('1 result for'));
    assert.ok(html.includes('&lt;script&gt;alert(1)&lt;/script&gt;'));
    assert.equal(html.includes('<script>alert(1)</script>'), false);
    assert.equal(html.includes('TS-RUNTIME-SEARCH-KEY'), false);
    assert.equal(html.includes('TS-INDEX-KEY-MUST-NOT-BE-READ'), false);
    assert.equal(html.includes('ES-INDEX-KEY-MUST-NOT-BE-READ'), false);
    assert.equal(seenAuth, 'TS-RUNTIME-SEARCH-KEY');
    assert.equal(seenQuery, 'search plugin');
    assert.equal(calls, 1);
  } finally {
    configured.kill();
    await configured.exited;
    mock.stop(true);
  }
});
