// Optional disposable local Elasticsearch integration test.
// Runs only when ELASTICSEARCH_TEST_URL points at a disposable local instance.
// The default disposable container runs with security disabled; credentials and
// scope separation are covered by contract tests and can be exercised with a
// secured local server separately.
import { test } from 'bun:test';
import assert from 'node:assert/strict';
import { openElasticsearch } from 'kiteframe/framework/search/elasticsearch';
import { reindexDocuments, PUBLIC_PAGES } from '../docs/lib/search-index.js';
import { runIndexSearch } from '../docs/index-search.js';

const BASE = process.env.ELASTICSEARCH_TEST_URL;

async function esRequest(method, path, body) {
  const headers = {};
  if (body !== undefined) headers['content-type'] = 'application/json';
  const res = await fetch(`${BASE}${path}`, {
    method,
    headers,
    body: body === undefined ? undefined : JSON.stringify(body),
  });
  return res;
}

async function deleteIndex(index) {
  try {
    await esRequest('DELETE', `/${encodeURIComponent(index)}`);
  } catch { /* disposable instance */ }
}

test.skipIf(!BASE)('real Elasticsearch: explicit mapping setup, refresh visibility, reindex, inventory, delete and incompatibility', async () => {
  const index = `kiteframe_real_${Date.now()}_${Math.floor(Math.random() * 1e6)}`;
  const adapter = openElasticsearch({ host: BASE, index, requestTimeoutMs: 20_000 });
  try {
    assert.deepEqual(await adapter.setup(), { index });
    assert.deepEqual(await adapter.setup(), { index }, 'explicit setup is repeatable');
    const mappingRes = await esRequest('GET', `/${encodeURIComponent(index)}`);
    assert.equal(mappingRes.status, 200);
    const mapping = await mappingRes.json();
    const props = mapping[index].mappings.properties;
    assert.equal(mapping[index].mappings.dynamic, 'false');
    assert.deepEqual(
      Object.fromEntries(Object.entries(props).map(([name, value]) => [name, value.type])),
      { id: 'keyword', title: 'text', url: 'keyword', content: 'text', headings: 'text', anchors: 'keyword' },
    );

    const d1 = {
      id: 'page-a', title: 'Async indexing guide', url: '/async',
      content: 'Elasticsearch bulk responses must be inspected item by item and writes must refresh for search visibility.',
      headings: ['Indexing'], anchors: ['/async#indexing'],
    };
    const d2 = {
      id: 'page-b', title: 'Legacy loaders', url: '/legacy',
      content: 'Loaders read data through ctx.search and legacyword appears only on this page.',
      headings: ['Loaders'], anchors: [],
    };
    assert.deepEqual(await adapter.index([d1, d2]), { indexed: 2 });
    assert.deepEqual(await adapter.listIds(), ['page-a', 'page-b']);

    // No polling or sleep: refresh=wait_for makes the write visible on return.
    const first = await adapter.query('inspected item by item', { limit: 3 });
    assert.equal(first.limit, 3);
    assert.equal(first.offset, 0);
    assert.ok(first.hits.length >= 1);
    assert.equal(first.hits[0].id, 'page-a');
    assert.equal(first.hits[0].url, '/async');
    assert.deepEqual(Object.keys(first.hits[0]).sort(), ['id', 'snippet', 'title', 'url']);
    assert.ok(first.hits[0].snippet.toLowerCase().includes('inspected'));
    assert.equal(first.hits[0].snippet.includes('<em>'), false, 'snippets stay plain text');
    assert.equal(JSON.stringify(first).includes('page-b'), false);

    // Replacement by id replaces the source document and updates search visibility.
    assert.deepEqual(await adapter.index([{
      ...d1,
      content: 'Replacement content with newfangledterm immediately visible to search.',
    }]), { indexed: 1 });
    assert.equal((await adapter.query('row-by-row')).hits.length, 0);
    const edited = await adapter.query('newfangledterm');
    assert.ok(edited.hits.some((hit) => hit.id === 'page-a'));
    assert.deepEqual((await adapter.listIds()).sort(), ['page-a', 'page-b']);

    // Reindex: edit page-a, add page-c, remove page-b; stale id deleted after upserts.
    const outcome = await reindexDocuments(adapter, [
      { ...d1, content: 'Fresh indexing content with brandnewterm after an edit.' },
      { id: 'page-c', title: 'Fresh page', url: '/fresh', content: 'Brand new content for real reindexing.' },
    ]);
    assert.equal(outcome.indexed, 2);
    assert.equal(outcome.deleted, 1);
    assert.deepEqual(outcome.deletedIds, ['page-b']);
    assert.deepEqual((await adapter.listIds()).sort(), ['page-a', 'page-c']);
    assert.equal((await adapter.query('legacyword')).hits.length, 0, 'removed page is no longer searchable');
    const fresh = await adapter.query('brandnewterm');
    assert.ok(fresh.hits.some((hit) => hit.id === 'page-a'));

    // Query edge behavior against the real engine.
    const noHits = await adapter.query('<script>alert(1)</script> "unterminated');
    assert.equal(noHits.hits.length, 0);
    await assert.rejects(adapter.query('x'.repeat(257)), /256/);
    await assert.rejects(adapter.query('tasks', { limit: 21 }), /limit/);
    await assert.rejects(adapter.query('tasks', { filter: [{ term: { id: 'page-a' } }] }), /Unsupported search option/);

    assert.deepEqual(await adapter.delete(['page-a', 'page-c']), { deleted: 2 });
    assert.deepEqual(await adapter.listIds(), []);
    assert.deepEqual(await adapter.delete(['missing-doc']), { deleted: 0 });

    // Incompatible pre-existing index is rejected without deleting its content.
    const badIndex = `${index}_bad`;
    try {
      const createBad = await esRequest('PUT', `/${badIndex}`, {
        mappings: {
          properties: {
            id: { type: 'keyword' },
            title: { type: 'keyword' },
            url: { type: 'keyword' },
            content: { type: 'text' },
            headings: { type: 'text' },
            anchors: { type: 'keyword' },
          },
        },
      });
      assert.equal(createBad.status, 200, await createBad.text());
      const insertBad = await esRequest('PUT', `/${badIndex}/_doc/keep?refresh=true`, {
        id: 'keep', title: 'still here', url: '/keep', content: 'keep existing', headings: [], anchors: [],
      });
      assert.equal(insertBad.status, 201, await insertBad.text());
      const badAdapter = openElasticsearch({ host: BASE, index: badIndex });
      await assert.rejects(badAdapter.setup(), (err) => err?.code === 'invalid_index' && /title/.test(err.message));
      const inspect = await esRequest('GET', `/${badIndex}/_doc/keep`);
      assert.equal(inspect.status, 200);
      assert.equal((await inspect.json())._source.title, 'still here');
    } finally {
      await deleteIndex(badIndex);
    }
  } finally {
    await adapter.close();
    await deleteIndex(index);
  }
}, 60_000);

test.skipIf(!BASE)('real Elasticsearch: docs indexing command indexes/reindexes explicit public pages', async () => {
  const index = `kiteframe_docs_real_${Date.now()}_${Math.floor(Math.random() * 1e6)}`;
  const adapter = openElasticsearch({ host: BASE, index, requestTimeoutMs: 20_000 });
  try {
    const logs = [];
    const env = {
      DOCS_SEARCH_PROVIDER: 'elasticsearch',
      ELASTICSEARCH_URL: BASE,
      ELASTICSEARCH_INDEX: index,
      ELASTICSEARCH_SEARCH_KEY: 'SHOULD-NOT-BE-READ-BY-INDEXER',
    };
    const first = await runIndexSearch({ env, log: (line) => logs.push(line) });
    assert.equal(first.indexed, PUBLIC_PAGES.length);
    assert.equal(first.deleted, 0);
    assert.match(logs[0], new RegExp(`Indexed ${PUBLIC_PAGES.length} docs pages into "${index}"`));

    const hits = await adapter.query('search plugin', { limit: 10 });
    assert.ok(hits.hits.length >= 1);
    assert.ok(hits.hits.some((hit) => hit.url === '/plugins'), JSON.stringify(hits.hits));
    assert.equal(hits.hits.every((hit) => Object.keys(hit).sort().join(',') === 'id,snippet,title,url'), true);
    assert.equal(JSON.stringify(hits).includes('SHOULD-NOT-BE-READ-BY-INDEXER'), false);

    const second = await runIndexSearch({ env, log: () => {} });
    assert.equal(second.indexed, PUBLIC_PAGES.length);
    assert.equal(second.deleted, 0);
    const listed = await adapter.listIds();
    assert.equal(listed.length, PUBLIC_PAGES.length);
    assert.deepEqual(listed, [...listed].sort());
  } finally {
    await adapter.close();
    await deleteIndex(index);
  }
}, 60_000);
