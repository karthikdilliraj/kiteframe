// Optional disposable local Meilisearch integration test.
// Runs only when MEILISEARCH_TEST_URL points at a disposable local instance.
// If MEILISEARCH_TEST_KEY is set it is used only to create scoped test keys and
// clean up the temporary indexes; no shared or production service is expected.
import { test } from 'bun:test';
import assert from 'node:assert/strict';
import { openMeilisearch } from 'kiteframe/framework/search/meilisearch';
import { reindexDocuments, collectDocsDocuments, PUBLIC_PAGES } from '../docs/lib/search-index.js';
import { runIndexSearch } from '../docs/index-search.js';

const BASE = process.env.MEILISEARCH_TEST_URL;
const MASTER = process.env.MEILISEARCH_TEST_KEY || '';

async function createScopedKey(index, actions, description) {
  if (!MASTER) return undefined;
  const res = await fetch(`${BASE}/keys`, {
    method: 'POST',
    headers: { authorization: `Bearer ${MASTER}`, 'content-type': 'application/json' },
    body: JSON.stringify({ description, actions, indexes: [index], expiresAt: null }),
  });
  if (!res.ok) throw new Error(`create key failed: ${res.status} ${await res.text()}`);
  return (await res.json()).key;
}

async function waitTask(taskUid) {
  const deadline = Date.now() + 10_000;
  while (Date.now() < deadline) {
    const res = await fetch(`${BASE}/tasks/${taskUid}`, { headers: MASTER ? { authorization: `Bearer ${MASTER}` } : {} });
    if (res.ok) {
      const task = await res.json();
      if (task.status === 'succeeded') return task;
      if (task.status === 'failed' || task.status === 'canceled') throw new Error(`cleanup task failed: ${JSON.stringify(task.error)}`);
    }
    await Bun.sleep(20);
  }
  throw new Error('cleanup task timed out');
}

test.skipIf(!BASE)('real Meilisearch: scoped keys, task completion, search mapping, reindex and stale deletion', async () => {
  const index = `kiteframe_real_${Date.now()}_${Math.floor(Math.random() * 1e6)}`;
  const searchKey = await createScopedKey(index, ['search'], 'kiteframe test search');
  const indexKey = await createScopedKey(index, ['indexes.*', 'settings.*', 'documents.*', 'tasks.get'], 'kiteframe test indexing');
  const adapter = openMeilisearch({ host: BASE, index, searchKey, indexKey, taskPollMs: 20, taskTimeoutMs: 20_000 });
  const cleanup = async () => {
    try {
      const headers = MASTER || indexKey ? { authorization: `Bearer ${MASTER || indexKey}` } : {};
      const res = await fetch(`${BASE}/indexes/${encodeURIComponent(index)}`, { method: 'DELETE', headers });
      if (res.ok || res.status === 202) await waitTask((await res.json()).taskUid);
    } catch { /* disposable instance */ }
  };
  try {
    const d1 = {
      id: 'page-a', title: 'Async task guide', url: '/async',
      content: 'Meilisearch write operations are asynchronous tasks that must be awaited before deletion.',
      headings: ['Tasks'], anchors: ['/async#tasks'],
    };
    const d2 = {
      id: 'page-b', title: 'Legacy loaders', url: '/legacy',
      content: 'Loaders read data through ctx.search and legacyword appears only on this page.',
      headings: ['Loaders'], anchors: [],
    };
    await adapter.setup();
    await adapter.setup(); // explicit setup is repeatable
    assert.deepEqual(await adapter.index([d1, d2]), { indexed: 2 });
    assert.deepEqual((await adapter.listIds()).sort(), ['page-a', 'page-b']);

    const first = await adapter.query('asynchronous tasks', { limit: 3 });
    assert.equal(first.limit, 3);
    assert.ok(first.hits.length >= 1);
    assert.equal(first.hits[0].id, 'page-a');
    assert.equal(first.hits[0].url, '/async');
    assert.deepEqual(Object.keys(first.hits[0]).sort(), ['id', 'snippet', 'title', 'url']);
    assert.ok(first.hits[0].snippet.toLowerCase().includes('asynchronous'));
    assert.equal(first.hits[0].snippet.includes('<em>'), false, 'snippets stay plain text');

    if (searchKey && indexKey) {
      const searchWrite = await fetch(`${BASE}/indexes/${index}/documents`, {
        method: 'POST',
        headers: { authorization: `Bearer ${searchKey}`, 'content-type': 'application/json' },
        body: '[]',
      });
      assert.equal(searchWrite.status, 403, 'scoped search key cannot index');
      const indexSearch = await fetch(`${BASE}/indexes/${index}/search`, {
        method: 'POST',
        headers: { authorization: `Bearer ${indexKey}`, 'content-type': 'application/json' },
        body: JSON.stringify({ q: 'tasks' }),
      });
      assert.equal(indexSearch.status, 403, 'scoped indexing key cannot search');
    }

    // Reindex: edit page-a, add page-c, remove page-b; stale id is deleted after upserts complete.
    const outcome = await reindexDocuments(adapter, [
      { ...d1, content: 'Fresh indexing content with newfangledterm after an edit.' },
      { id: 'page-c', title: 'Fresh page', url: '/fresh', content: 'Brand new content for the real integration test.' },
    ]);
    assert.equal(outcome.indexed, 2);
    assert.equal(outcome.deleted, 1);
    assert.deepEqual(outcome.deletedIds, ['page-b']);
    assert.deepEqual((await adapter.listIds()).sort(), ['page-a', 'page-c']);
    assert.equal((await adapter.query('legacyword')).hits.length, 0, 'removed page is no longer searchable');
    const edited = await adapter.query('newfangledterm');
    assert.ok(edited.hits.some((hit) => hit.id === 'page-a'));

    // Provider/query edge behavior against the real engine.
    const noHits = await adapter.query('<script>alert(1)</script> "unterminated');
    assert.equal(noHits.hits.length, 0);
    await assert.rejects(adapter.query('x'.repeat(257)), /256/);
    await assert.rejects(adapter.query('tasks', { limit: 21 }), /limit/);
    await assert.rejects(adapter.query('tasks', { filter: 'id = page-a' }), /Unsupported search option/);

    await adapter.delete(['page-a', 'page-c']);
    assert.deepEqual(await adapter.listIds(), []);
  } finally {
    await adapter.close();
    await cleanup();
  }
});

test.skipIf(!BASE)('real Meilisearch: docs indexing command indexes/reindexes explicit public pages', async () => {
  const index = `kiteframe_docs_real_${Date.now()}_${Math.floor(Math.random() * 1e6)}`;
  const searchKey = await createScopedKey(index, ['search'], 'kiteframe docs test search');
  const indexKey = await createScopedKey(index, ['indexes.*', 'settings.*', 'documents.*', 'tasks.get'], 'kiteframe docs test indexing');
  const adapter = openMeilisearch({ host: BASE, index, searchKey, indexKey, taskPollMs: 20, taskTimeoutMs: 20_000 });
  const cleanup = async () => {
    try {
      const headers = MASTER || indexKey ? { authorization: `Bearer ${MASTER || indexKey}` } : {};
      const res = await fetch(`${BASE}/indexes/${encodeURIComponent(index)}`, { method: 'DELETE', headers });
      if (res.ok || res.status === 202) await waitTask((await res.json()).taskUid);
    } catch { /* disposable instance */ }
  };
  try {
    const logs = [];
    const first = await runIndexSearch({
      env: { MEILISEARCH_URL: BASE, MEILISEARCH_INDEX: index, MEILISEARCH_INDEX_KEY: indexKey || '' },
      log: (line) => logs.push(line),
    });
    assert.equal(first.indexed, PUBLIC_PAGES.length);
    assert.equal(first.deleted, 0);
    assert.match(logs[0], new RegExp(`Indexed ${PUBLIC_PAGES.length} docs pages`));

    const hits = await adapter.query('search plugin', { limit: 10 });
    assert.ok(hits.hits.length >= 1);
    assert.ok(hits.hits.some((hit) => hit.url === '/plugins'), JSON.stringify(hits.hits));
    assert.equal(hits.hits.every((hit) => Object.keys(hit).sort().join(',') === 'id,snippet,title,url'), true);
    assert.equal(JSON.stringify(hits).includes('SEARCH_KEY'), false);

    const second = await runIndexSearch({
      env: { MEILISEARCH_URL: BASE, MEILISEARCH_INDEX: index, MEILISEARCH_INDEX_KEY: indexKey || '' },
      log: () => {},
    });
    assert.equal(second.indexed, PUBLIC_PAGES.length);
    assert.equal(second.deleted, 0);
    const listed = await adapter.listIds();
    assert.equal(listed.length, PUBLIC_PAGES.length);
  } finally {
    await adapter.close();
    await cleanup();
  }
});
