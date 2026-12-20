// Optional disposable local Typesense integration test.
// Runs only when TYPESENSE_TEST_URL points at a disposable local instance and
// TYPESENSE_TEST_KEY is its admin/bootstrap key. The admin key is used only to
// create scoped test keys, check cleanup and clean up the temporary collection.
import { test } from 'bun:test';
import assert from 'node:assert/strict';
import { openTypesense } from 'kiteframe/framework/search/typesense';
import { reindexDocuments, PUBLIC_PAGES } from '../docs/lib/search-index.js';
import { runIndexSearch } from '../docs/index-search.js';

const BASE = process.env.TYPESENSE_TEST_URL;
const MASTER = process.env.TYPESENSE_TEST_KEY || '';

async function createScopedKey(collection, actions, description) {
  const res = await fetch(`${BASE}/keys`, {
    method: 'POST',
    headers: { 'x-typesense-api-key': MASTER, 'content-type': 'application/json' },
    body: JSON.stringify({
      description,
      actions,
      collections: [collection],
      expires_at: Math.floor(Date.now() / 1000) + 3600,
    }),
  });
  if (!res.ok) throw new Error(`create key failed: ${res.status} ${await res.text()}`);
  return (await res.json()).value;
}

async function adminRequest(method, path, body) {
  const headers = { 'x-typesense-api-key': MASTER };
  if (body !== undefined) headers['content-type'] = 'application/json';
  const res = await fetch(`${BASE}${path}`, {
    method,
    headers,
    body: body === undefined ? undefined : JSON.stringify(body),
  });
  return res;
}

async function cleanupCollection(collection) {
  try {
    await adminRequest('DELETE', `/collections/${encodeURIComponent(collection)}`);
  } catch { /* disposable instance */ }
}

test.skipIf(!BASE || !MASTER)('real Typesense: scoped keys, schema setup, upsert/search, reindex, stale delete and incompatibility', async () => {
  const collection = `kiteframe_real_${Date.now()}_${Math.floor(Math.random() * 1e6)}`;
  const searchKey = await createScopedKey(collection, ['documents:search'], 'kiteframe test search');
  const indexKey = await createScopedKey(
    collection,
    ['collections:get', 'collections:create', 'documents:import', 'documents:delete', 'documents:export'],
    'kiteframe test indexing',
  );
  const adapter = openTypesense({
    host: BASE,
    collection,
    searchKey,
    indexKey,
    requestTimeoutMs: 20_000,
  });
  try {
    assert.deepEqual(await adapter.setup(), { index: collection });
    assert.deepEqual(await adapter.setup(), { index: collection }, 'explicit setup is repeatable');
    const schemaRes = await adminRequest('GET', `/collections/${encodeURIComponent(collection)}`);
    assert.equal(schemaRes.status, 200);
    const schema = await schemaRes.json();
    assert.deepEqual(
      schema.fields.map((f) => [f.name, f.type, f.index]).sort(),
      [
        ['anchors', 'string[]', false],
        ['content', 'string', true],
        ['headings', 'string[]', true],
        ['title', 'string', true],
        ['url', 'string', false],
      ].sort(),
    );

    const d1 = {
      id: 'page-a', title: 'Async indexing guide', url: '/async',
      content: 'Typesense import results must be checked row by row even when the HTTP status is 200.',
      headings: ['Imports'], anchors: ['/async#imports'],
    };
    const d2 = {
      id: 'page-b', title: 'Legacy loaders', url: '/legacy',
      content: 'Loaders read data through ctx.search and legacyword appears only on this page.',
      headings: ['Loaders'], anchors: [],
    };
    assert.deepEqual(await adapter.index([d1, d2]), { indexed: 2 });
    assert.deepEqual(await adapter.listIds(), ['page-a', 'page-b']);

    const first = await adapter.query('checked row by row', { limit: 3 });
    assert.equal(first.limit, 3);
    assert.equal(first.offset, 0);
    assert.ok(first.hits.length >= 1);
    assert.equal(first.hits[0].id, 'page-a');
    assert.equal(first.hits[0].url, '/async');
    assert.deepEqual(Object.keys(first.hits[0]).sort(), ['id', 'snippet', 'title', 'url']);
    assert.ok(first.hits[0].snippet.toLowerCase().includes('checked'));
    assert.equal(first.hits[0].snippet.includes('<mark>'), false, 'snippets stay plain text');
    assert.equal(first.hits[0].snippet.includes('__KFHL_'), false);
    assert.equal(JSON.stringify(first).includes(searchKey), false);
    assert.equal(JSON.stringify(first).includes(indexKey), false);

    // Scoped keys are separate in the real engine as well as inside the adapter.
    const searchWrite = await fetch(`${BASE}/collections/${collection}/documents/import?action=upsert`, {
      method: 'POST',
      headers: { 'x-typesense-api-key': searchKey, 'content-type': 'text/plain' },
      body: '{"id":"nope","title":"x","url":"/x","content":"x"}\n',
    });
    assert.ok(searchWrite.status === 401 || searchWrite.status === 403, `search key cannot index: ${searchWrite.status}`);
    const indexSearch = await fetch(
      `${BASE}/collections/${collection}/documents/search?q=tasks&query_by=title,headings,content`,
      { headers: { 'x-typesense-api-key': indexKey } },
    );
    assert.ok(indexSearch.status === 401 || indexSearch.status === 403, `index key cannot search: ${indexSearch.status}`);

    // Upsert replaces the whole document; stale fields/terms disappear.
    assert.deepEqual(await adapter.index([{
      ...d1,
      content: 'Replacement content with newfangledterm immediately visible to search.',
    }]), { indexed: 1 });
    assert.equal((await adapter.query('row-by-row-async')).hits.length, 0);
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
    await assert.rejects(adapter.query('tasks', { filter_by: 'id:page-a' }), /Unsupported search option/);

    assert.deepEqual(await adapter.delete(['page-a', 'page-c']), { deleted: 2 });
    assert.deepEqual(await adapter.listIds(), []);
    assert.deepEqual(await adapter.delete(['missing-doc']), { deleted: 0 });

    // Incompatible pre-existing collection is rejected without deleting content.
    const badCollection = `${collection}_bad`;
    try {
      const createBad = await adminRequest('POST', '/collections', {
        name: badCollection,
        fields: [{ name: 'title', type: 'int32' }],
      });
      assert.equal(createBad.status, 201, await createBad.text());
      const insertBad = await adminRequest('POST', `/collections/${badCollection}/documents?action=upsert`, {
        id: 'keep', title: 7,
      });
      assert.ok(insertBad.status === 200 || insertBad.status === 201, await insertBad.text());
      const badIndexKey = await createScopedKey(badCollection, ['collections:get'], 'kiteframe test bad indexing');
      const badAdapter = openTypesense({ host: BASE, collection: badCollection, indexKey: badIndexKey });
      await assert.rejects(badAdapter.setup(), (err) => err?.code === 'invalid_index' && /title/.test(err.message));
      const inspect = await adminRequest('GET', `/collections/${badCollection}/documents/export`);
      assert.equal(inspect.status, 200);
      assert.match(await inspect.text(), /"id":"keep"/, 'existing document remains after rejected setup');
    } finally {
      await cleanupCollection(badCollection);
    }
  } finally {
    await adapter.close();
    await cleanupCollection(collection);
  }
}, 30_000);

test.skipIf(!BASE || !MASTER)('real Typesense: docs indexing command indexes/reindexes explicit public pages', async () => {
  const collection = `kiteframe_docs_real_${Date.now()}_${Math.floor(Math.random() * 1e6)}`;
  const searchKey = await createScopedKey(collection, ['documents:search'], 'kiteframe docs test search');
  const indexKey = await createScopedKey(
    collection,
    ['collections:get', 'collections:create', 'documents:import', 'documents:delete', 'documents:export'],
    'kiteframe docs test indexing',
  );
  const adapter = openTypesense({ host: BASE, collection, searchKey, indexKey, requestTimeoutMs: 20_000 });
  try {
    const logs = [];
    const env = {
      DOCS_SEARCH_PROVIDER: 'typesense',
      TYPESENSE_URL: BASE,
      TYPESENSE_COLLECTION: collection,
      TYPESENSE_INDEX_KEY: indexKey,
      TYPESENSE_SEARCH_KEY: 'SHOULD-NOT-BE-READ-BY-INDEXER',
    };
    const first = await runIndexSearch({ env, log: (line) => logs.push(line) });
    assert.equal(first.indexed, PUBLIC_PAGES.length);
    assert.equal(first.deleted, 0);
    assert.match(logs[0], new RegExp(`Indexed ${PUBLIC_PAGES.length} docs pages into "${collection}"`));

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
    await cleanupCollection(collection);
  }
}, 30_000);
