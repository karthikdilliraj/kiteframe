// Search plugin + Meilisearch adapter contract tests (no external service).
import { test } from 'bun:test';
import assert from 'node:assert/strict';
import { mkdtempSync, mkdirSync, writeFileSync } from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { createRouter } from '../framework/router.js';
import { search } from 'kiteframe/framework/plugins/search';
import { openMeilisearch, SearchError } from 'kiteframe/framework/search/meilisearch';

async function startMeiliMock(options = {}) {
  const state = {
    exists: options.exists ?? true,
    primaryKey: Object.hasOwn(options, 'primaryKey') ? options.primaryKey : 'id',
    docs: new Map((options.documents ?? []).map((doc) => [doc.id, doc])),
    taskPlan: options.taskPlan ?? null,
    search: options.search ?? null,
    failRequests: options.failRequests ?? null,
    delayMs: options.delayMs ?? 0,
    nextTask: 1,
    tasks: new Map(),
    createdTasks: [],
  };
  const calls = [];
  const enqueue = (type, extra = {}) => {
    const taskUid = state.nextTask++;
    const task = { uid: taskUid, indexUid: extra.indexUid ?? 'docs', type, status: 'enqueued', polls: 0, ...extra };
    state.tasks.set(taskUid, task);
    state.createdTasks.push(task);
    return Response.json({ taskUid, indexUid: task.indexUid, status: 'enqueued', type, enqueuedAt: new Date().toISOString() }, { status: 202 });
  };
  const server = Bun.serve({
    hostname: '127.0.0.1',
    port: 0,
    async fetch(req) {
      const url = new URL(req.url);
      const pathname = url.pathname;
      const method = req.method;
      let body = null;
      if (method !== 'GET' && method !== 'HEAD') {
        try { body = await req.json(); } catch { body = null; }
      }
      const info = { method, path: pathname, headers: Object.fromEntries(req.headers), body };
      calls.push(info);
      if (state.delayMs) await Bun.sleep(state.delayMs);
      if (state.failRequests) {
        const custom = await state.failRequests(info);
        if (custom instanceof Response) return custom;
      }
      if (method === 'GET' && pathname === '/health') return Response.json({ status: 'available' });
      if (method === 'GET' && /^\/indexes\/[^/]+$/.test(pathname)) {
        if (!state.exists) {
          return Response.json({ message: `Index \`${'docs'}\` not found.`, code: 'index_not_found', type: 'invalid_request' }, { status: 404 });
        }
        return Response.json({ uid: decodeURIComponent(pathname.split('/')[2]), primaryKey: state.primaryKey });
      }
      if (method === 'POST' && pathname === '/indexes') {
        if (state.exists) {
          return enqueue('indexCreation');
        }
        state.exists = true;
        state.primaryKey = body?.primaryKey ?? null;
        return enqueue('indexCreation');
      }
      if (method === 'PATCH' && /^\/indexes\/[^/]+$/.test(pathname)) {
        if (!state.exists) return Response.json({ message: 'Index not found', code: 'index_not_found' }, { status: 404 });
        if (body && Object.hasOwn(body, 'primaryKey')) state.primaryKey = body.primaryKey;
        return enqueue('indexUpdate');
      }
      if (method === 'PATCH' && /^\/indexes\/[^/]+\/settings$/.test(pathname)) {
        if (!state.exists) return Response.json({ message: 'Index not found', code: 'index_not_found' }, { status: 404 });
        return enqueue('settingsUpdate');
      }
      if (method === 'POST' && /^\/indexes\/[^/]+\/documents$/.test(pathname)) {
        if (!state.exists) return Response.json({ message: 'Index not found', code: 'index_not_found' }, { status: 404 });
        if (!Array.isArray(body)) return Response.json({ message: 'Invalid body', code: 'malformed_payload' }, { status: 400 });
        for (const doc of body) state.docs.set(doc.id, doc);
        return enqueue('documentAdditionOrUpdate');
      }
      if (method === 'POST' && /^\/indexes\/[^/]+\/documents\/delete-batch$/.test(pathname)) {
        if (!state.exists) return Response.json({ message: 'Index not found', code: 'index_not_found' }, { status: 404 });
        for (const id of body ?? []) state.docs.delete(id);
        return enqueue('documentDeletion');
      }
      if (method === 'POST' && /^\/indexes\/[^/]+\/documents\/fetch$/.test(pathname)) {
        if (!state.exists) return Response.json({ message: 'Index not found', code: 'index_not_found' }, { status: 404 });
        const offset = body?.offset ?? 0;
        const limit = body?.limit ?? 20;
        const all = [...state.docs.values()];
        return Response.json({
          results: all.slice(offset, offset + limit).map((doc) => ({ id: doc.id })),
          offset,
          limit,
          total: all.length,
        });
      }
      if (method === 'POST' && /^\/indexes\/[^/]+\/search$/.test(pathname)) {
        if (!state.exists) return Response.json({ message: 'Index not found', code: 'index_not_found' }, { status: 404 });
        if (state.search) return Response.json(await state.search(body, state.docs));
        const q = String(body?.q ?? '').toLowerCase();
        const terms = q.split(/\s+/).filter(Boolean);
        const matched = [...state.docs.values()].filter((doc) => {
          const haystack = `${doc.title} ${(doc.headings ?? []).join(' ')} ${doc.content}`.toLowerCase();
          return terms.every((term) => haystack.includes(term));
        });
        const offset = body?.offset ?? 0;
        const limit = body?.limit ?? 20;
        return Response.json({
          hits: matched.slice(offset, offset + limit).map((doc) => ({
            ...doc,
            _formatted: { content: doc.content.slice(0, 100) },
          })),
          query: body?.q,
          offset,
          limit,
          estimatedTotalHits: matched.length,
          processingTimeMs: 0,
        });
      }
      if (method === 'GET' && /^\/tasks\/\d+$/.test(pathname)) {
        const task = state.tasks.get(Number(pathname.split('/')[2]));
        if (!task) return Response.json({ message: 'Task not found', code: 'task_not_found' }, { status: 404 });
        task.polls += 1;
        let outcome = null;
        if (typeof state.taskPlan === 'function') outcome = state.taskPlan(task);
        else if (state.taskPlan && state.taskPlan[task.type]) {
          const plan = state.taskPlan[task.type];
          outcome = typeof plan === 'function' ? plan(task) : plan;
        }
        if (!outcome) outcome = task.polls < 2 ? { status: 'processing' } : { status: 'succeeded' };
        if (typeof outcome === 'string') outcome = { status: outcome };
        task.status = outcome.status;
        if (outcome.error) task.error = outcome.error;
        const { polls, ...view } = task;
        return Response.json(view);
      }
      return Response.json({ message: `Unexpected ${method} ${pathname}`, code: 'bad_request' }, { status: 400 });
    },
  });
  return {
    url: `http://127.0.0.1:${server.port}`,
    calls,
    state,
    stop: () => server.stop(true),
  };
}

const doc = (id, title = `Title ${id}`, content = `Content for ${id} with loaders`) => ({
  id,
  title,
  url: `/${id}`,
  content,
  headings: [`${title} heading`],
});

test('Meilisearch config is validated without making requests', () => {
  assert.throws(() => openMeilisearch(), /options object/);
  assert.throws(() => openMeilisearch({ index: 'docs' }), /host/);
  assert.throws(() => openMeilisearch({ host: 'ftp://localhost:7700', index: 'docs' }), /http/);
  assert.throws(() => openMeilisearch({ host: 'http://user:pass@localhost:7700', index: 'docs' }), /credentials/);
  assert.throws(() => openMeilisearch({ host: 'http://localhost:7700/prefix', index: 'docs' }), /origin/);
  assert.throws(() => openMeilisearch({ host: 'http://localhost:7700?x=1', index: 'docs' }), /query string/);
  assert.throws(() => openMeilisearch({ host: 'http://localhost:7700', index: 'bad/index' }), /index/);
  assert.throws(() => openMeilisearch({ host: 'http://localhost:7700', index: ''.padEnd(1, 'a'), searchKey: '' }), /searchKey/);
  assert.throws(() => openMeilisearch({ host: 'http://localhost:7700', index: 'docs', indexKey: 'bad\nkey' }), /indexKey/);
  assert.throws(() => openMeilisearch({ host: 'http://localhost:7700', index: 'docs', requestTimeoutMs: 0 }), /requestTimeoutMs/);
  assert.throws(() => openMeilisearch({ host: 'http://localhost:7700', index: 'docs', taskTimeoutMs: -1 }), /taskTimeoutMs/);
  assert.throws(() => openMeilisearch({ host: 'http://localhost:7700', index: 'docs', maxLimit: 51 }), /maxLimit/);
  assert.throws(() => openMeilisearch({ host: 'http://localhost:7700', index: 'docs', secret: 'oops' }), /unknown option/);
  const adapter = openMeilisearch({ host: 'http://localhost:7700/', index: 'docs' });
  assert.deepEqual(Object.keys(adapter).sort(), ['close', 'delete', 'index', 'listIds', 'query', 'setup']);
});

test('document and query validation rejects unsafe or malformed inputs before network calls', async () => {
  const adapter = openMeilisearch({ host: 'http://127.0.0.1:1', index: 'docs' });
  const invalidDocs = [
    [{}, /id/],
    [{ ...doc('a'), id: '/a' }, /id/],
    [{ ...doc('a'), id: 'has space' }, /id/],
    [{ ...doc('a'), id: 'x'.repeat(129) }, /id/],
    [{ ...doc('a'), title: '   ' }, /title/],
    [{ ...doc('a'), title: 'x'.repeat(501) }, /title/],
    [{ ...doc('a'), url: 'javascript:alert(1)' }, /url/],
    [{ ...doc('a'), url: '//evil.example/x' }, /url/],
    [{ ...doc('a'), url: 'https://user:pass@example.com' }, /url/],
    [{ ...doc('a'), content: '' }, /content/],
    [{ ...doc('a'), content: 'x'.repeat(100_001) }, /content/],
    [{ ...doc('a'), content: 'ok', body: 'also' }, /both content and body/],
    [{ ...doc('a'), secret: 'do-not-index' }, /unsupported field/],
    [{ ...doc('a'), headings: 'nope' }, /headings/],
    [{ ...doc('a'), headings: ['ok', ''] }, /headings/],
    [{ ...doc('a'), anchors: ['/a'] }, /fragment/],
    [{ ...doc('a'), anchors: ['/b#x'] }, /must point/],
    [{ ...doc('a'), anchors: ['javascript:alert(1)#x'] }, /anchors/],
  ];
  for (const [value, expected] of invalidDocs) {
    await assert.rejects(adapter.index([value]), expected);
  }
  await assert.rejects(adapter.index('nope'), /array/);
  await assert.rejects(adapter.index([doc('a'), doc('a')]), /Duplicate document id/);
  // body is accepted as an alias for content
  const alias = openMeilisearch({ host: 'http://127.0.0.1:1', index: 'docs' });
  const mock = await startMeiliMock();
  try {
    const live = openMeilisearch({ host: mock.url, index: 'docs' });
    await live.index([{ id: 'alias', title: 'Alias', url: '/alias', body: 'Body text' }]);
    assert.equal(mock.calls.find((c) => c.method === 'POST' && c.path.endsWith('/documents')).body[0].content, 'Body text');
    await alias.close();
    await live.close();
  } finally {
    await mock.stop();
  }

  for (const [args, expected] of [
    [[123], /string/],
    [['   '], /empty/],
    [['x'.repeat(257)], /256/],
    [['ok', { limit: 0 }], /limit/],
    [['ok', { limit: 21 }], /limit/],
    [['ok', { limit: 1.5 }], /limit/],
    [['ok', { offset: -1 }], /offset/],
    [['ok', { offset: 1001 }], /offset/],
    [['ok', { filter: 'private = true' }], /Unsupported search option "filter"/],
    [['ok', { sort: ['title:asc'] }], /Unsupported search option "sort"/],
    [['ok', null], /options/],
  ]) {
    await assert.rejects(adapter.query(...args), expected);
  }
  await assert.rejects(adapter.delete(['/bad']), /ids/);
  await assert.rejects(adapter.delete('bad'), /array/);
});

test('query sends bounded body to the configured index with the search key and maps only safe hits', async () => {
  let seen = null;
  const mock = await startMeiliMock({
    documents: [doc('a'), doc('b'), doc('c')],
    search(body) {
      seen = body;
      return {
        hits: [
          {
            id: 'a', title: '<img src=x onerror=alert(1)>', url: '/a',
            content: 'ignored full content', secret: 'LEAK',
            _formatted: { content: 'Cropped <b>loaders</b> snippet' },
          },
          { id: 'b', title: 'Bad URL', url: 'javascript:alert(1)', content: 'should drop' },
          { id: 'bad id', title: 'Bad id', url: '/bad', content: 'should drop' },
          { id: 'c', title: 'Fallback', url: 'https://example.com/c', content: 'Fallback content '.repeat(40) },
          { id: 'extra', title: 'Over limit', url: '/extra', content: 'should not exceed limit' },
        ],
        query: body.q,
        estimatedTotalHits: 7,
        processingTimeMs: 1,
      };
    },
  });
  try {
    const adapter = openMeilisearch({
      host: mock.url,
      index: 'docs_prod',
      searchKey: 'search-secret-key',
      indexKey: 'index-secret-key',
    });
    const query = '<script>alert("x")</script> & loaders';
    const result = await adapter.query(query, { limit: 2, offset: 1 });
    assert.equal(mock.calls.length, 1);
    const call = mock.calls[0];
    assert.equal(call.method, 'POST');
    assert.equal(call.path, '/indexes/docs_prod/search');
    assert.equal(call.headers.authorization, 'Bearer search-secret-key');
    assert.equal(call.body.q, query, 'HTML-looking query text is passed as data, not markup');
    assert.equal(call.body.limit, 2);
    assert.equal(call.body.offset, 1);
    assert.deepEqual(call.body.attributesToRetrieve, ['id', 'title', 'url', 'content']);
    assert.deepEqual(call.body.attributesToCrop, ['content']);
    assert.deepEqual(call.body.attributesToHighlight, []);
    assert.equal('filter' in call.body, false);
    assert.equal('sort' in call.body, false);
    assert.equal('index' in call.body, false);
    assert.deepEqual(result, {
      query,
      limit: 2,
      offset: 1,
      total: 7,
      hits: [
        { id: 'a', title: '<img src=x onerror=alert(1)>', url: '/a', snippet: 'Cropped <b>loaders</b> snippet' },
        { id: 'c', title: 'Fallback', url: 'https://example.com/c', snippet: result.hits[1].snippet },
      ],
    });
    assert.ok(result.hits[1].snippet.endsWith('…'));
    assert.equal('secret' in result.hits[0], false);
    assert.equal(JSON.stringify(result).includes('index-secret-key'), false);
    assert.equal(JSON.stringify(result).includes('search-secret-key'), false);
    assert.equal(seen.q, query);
  } finally {
    await mock.stop();
  }
});

test('scope separation: searchKey never writes, indexKey never queries, apiKey/no-key fallbacks work', async () => {
  const mock = await startMeiliMock();
  try {
    const searchOnly = openMeilisearch({ host: mock.url, index: 'docs', searchKey: 's-key' });
    await assert.rejects(searchOnly.setup(), (err) => err instanceof SearchError && err.code === 'invalid_config');
    await assert.rejects(searchOnly.index([doc('a')]), (err) => err instanceof SearchError && err.code === 'invalid_config');
    await assert.rejects(searchOnly.delete(['a']), (err) => err instanceof SearchError && err.code === 'invalid_config');
    await assert.rejects(searchOnly.listIds(), (err) => err instanceof SearchError && err.code === 'invalid_config');
    assert.equal(mock.calls.length, 0, 'no request was attempted with the wrong credential scope');
    await searchOnly.query('loaders');
    assert.equal(mock.calls.at(-1).headers.authorization, 'Bearer s-key');

    const indexOnly = openMeilisearch({ host: mock.url, index: 'docs', indexKey: 'i-key' });
    await assert.rejects(indexOnly.query('loaders'), (err) => err instanceof SearchError && err.code === 'invalid_config');
    assert.equal(mock.calls.at(-1).path, '/indexes/docs/search', 'no new request for rejected query');
    await indexOnly.setup();
    assert.ok(mock.calls.some((c) => c.method === 'PATCH' && c.path.endsWith('/settings') && c.headers.authorization === 'Bearer i-key'));

    const shared = openMeilisearch({ host: mock.url, index: 'docs', apiKey: 'shared-key' });
    await shared.query('loaders');
    assert.equal(mock.calls.at(-1).headers.authorization, 'Bearer shared-key');
    await shared.index([doc('a')]);
    assert.equal(mock.calls.at(-1).headers.authorization, 'Bearer shared-key');

    const local = openMeilisearch({ host: mock.url, index: 'docs' });
    await local.query('loaders');
    assert.equal(mock.calls.at(-1).headers.authorization, undefined);
    await local.index([doc('b')]);
    assert.equal(mock.calls.at(-1).headers.authorization, undefined);
  } finally {
    await mock.stop();
  }
});

test('setup creates/reuses the index explicitly and waits for settings/index tasks', async () => {
  const mock = await startMeiliMock({ exists: false, primaryKey: null });
  try {
    const adapter = openMeilisearch({ host: mock.url, index: 'docs', indexKey: 'i-key', taskPollMs: 2 });
    assert.deepEqual(await adapter.setup(), { index: 'docs' });
    const summary = mock.calls.map((c) => `${c.method} ${c.path}`);
    assert.deepEqual(summary.slice(0, 2), ['GET /indexes/docs', 'POST /indexes']);
    assert.deepEqual(mock.calls[1].body, { uid: 'docs', primaryKey: 'id' });
    const settingsCall = mock.calls.find((c) => c.method === 'PATCH' && c.path === '/indexes/docs/settings');
    assert.ok(settingsCall);
    assert.deepEqual(settingsCall.body.searchableAttributes, ['title', 'headings', 'content']);
    assert.ok(settingsCall.body.displayedAttributes.includes('url'));
    assert.equal(settingsCall.headers.authorization, 'Bearer i-key');
    // both tasks were polled until succeeded
    const taskPolls = mock.calls.filter((c) => c.method === 'GET' && c.path.startsWith('/tasks/'));
    assert.ok(taskPolls.length >= 4, 'enqueued/processing/succeeded polling for creation and settings');
    assert.deepEqual(mock.state.createdTasks.map((t) => t.type), ['indexCreation', 'settingsUpdate']);
    assert.equal(mock.state.createdTasks.every((t) => t.status === 'succeeded'), true);

    // Second setup on the existing index skips create and still applies settings.
    mock.calls.length = 0;
    await adapter.setup();
    assert.equal(mock.calls.some((c) => c.method === 'POST' && c.path === '/indexes'), false);
    assert.ok(mock.calls.some((c) => c.method === 'PATCH' && c.path === '/indexes/docs/settings'));
  } finally {
    await mock.stop();
  }
});

test('setup fills a missing primary key and rejects an incompatible existing index', async () => {
  const mock = await startMeiliMock({ exists: true, primaryKey: null });
  try {
    const adapter = openMeilisearch({ host: mock.url, index: 'docs', indexKey: 'i-key', taskPollMs: 1 });
    await adapter.setup();
    assert.equal(mock.state.primaryKey, 'id');
    assert.ok(mock.calls.some((c) => c.method === 'PATCH' && c.path === '/indexes/docs' && c.body.primaryKey === 'id'));
  } finally {
    await mock.stop();
  }
  const wrong = await startMeiliMock({ exists: true, primaryKey: 'slug' });
  try {
    const adapter = openMeilisearch({ host: wrong.url, index: 'docs', indexKey: 'i-key' });
    await assert.rejects(adapter.setup(), (err) => err instanceof SearchError && err.code === 'invalid_index');
    assert.equal(wrong.calls.some((c) => c.method === 'PATCH'), false);
  } finally {
    await wrong.stop();
  }
});

test('write operations wait for tasks and propagate failed, canceled and timed-out tasks', async () => {
  const mock = await startMeiliMock({
    taskPlan(task) {
      if (task.type === 'documentAdditionOrUpdate') {
        return task.polls >= 3
          ? { status: 'failed', error: { code: 'invalid_document_id', message: 'Document identifier is invalid' } }
          : { status: 'processing' };
      }
      if (task.type === 'documentDeletion') return { status: 'canceled' };
      if (task.type === 'settingsUpdate') {
        return task.polls >= 2
          ? { status: 'failed', error: { code: 'invalid_settings_searchable_attributes', message: 'bad setting' } }
          : { status: 'enqueued' };
      }
      return undefined;
    },
  });
  try {
    const adapter = openMeilisearch({ host: mock.url, index: 'docs', indexKey: 'i-key', taskPollMs: 1 });
    await assert.rejects(adapter.index([doc('a')]), (err) => {
      assert.ok(err instanceof SearchError);
      assert.equal(err.code, 'task_failed');
      assert.equal(err.providerCode, 'invalid_document_id');
      assert.equal(typeof err.taskUid, 'number');
      assert.match(err.message, /document indexing task/);
      assert.match(err.message, /invalid_document_id/);
      return true;
    });
    assert.equal(mock.calls.filter((c) => c.method === 'GET' && c.path.startsWith('/tasks/')).length, 3, 'polled until failed');
    await assert.rejects(adapter.delete(['a']), (err) => err instanceof SearchError && err.code === 'task_canceled');
    await assert.rejects(adapter.setup(), (err) => err instanceof SearchError
      && err.code === 'task_failed' && err.providerCode === 'invalid_settings_searchable_attributes');
  } finally {
    await mock.stop();
  }

  const slow = await startMeiliMock({ taskPlan: () => ({ status: 'processing' }) });
  try {
    const adapter = openMeilisearch({
      host: slow.url, index: 'docs', indexKey: 'i-key',
      taskPollMs: 2, taskTimeoutMs: 25, requestTimeoutMs: 50,
    });
    await assert.rejects(adapter.index([doc('a')]), (err) => err instanceof SearchError && err.code === 'task_timeout');
  } finally {
    await slow.stop();
  }

  const invalidTask = await startMeiliMock({ failRequests: ({ method, path }) => {
    if (method === 'POST' && path === '/indexes') return Response.json({ ok: true });
    return null;
  }, exists: false });
  try {
    const adapter = openMeilisearch({ host: invalidTask.url, index: 'docs', indexKey: 'i-key', taskPollMs: 1 });
    await assert.rejects(adapter.setup(), (err) => err instanceof SearchError && err.code === 'invalid_response');
  } finally {
    await invalidTask.stop();
  }
});

test('indexing batches documents and waits on each task; delete batches ids; listIds paginates', async () => {
  const mock = await startMeiliMock({ taskPollMs: 1 });
  try {
    const adapter = openMeilisearch({ host: mock.url, index: 'docs', indexKey: 'i-key', taskPollMs: 1 });
    const many = Array.from({ length: 205 }, (_, i) => doc(`doc-${i}`, `Doc ${i}`));
    const res = await adapter.index(many);
    assert.deepEqual(res, { indexed: 205 });
    const docPosts = mock.calls.filter((c) => c.method === 'POST' && c.path === '/indexes/docs/documents');
    assert.deepEqual(docPosts.map((c) => c.body.length), [100, 100, 5]);
    assert.equal(mock.state.docs.size, 205);
    // Each batch waited for its own succeeded task before the next POST.
    assert.equal(mock.state.createdTasks.filter((t) => t.type === 'documentAdditionOrUpdate').length, 3);
    assert.equal(mock.calls.filter((c) => c.method === 'GET' && c.path.startsWith('/tasks/')).length, 6);

    assert.deepEqual(await adapter.index([]), { indexed: 0 });
    mock.calls.length = 0;
    const ids = await adapter.delete(Array.from({ length: 501 }, (_, i) => `doc-${i}`));
    assert.deepEqual(ids, { deleted: 501 });
    const deletePosts = mock.calls.filter((c) => c.method === 'POST' && c.path === '/indexes/docs/documents/delete-batch');
    assert.deepEqual(deletePosts.map((c) => c.body.length), [500, 1]);
    assert.deepEqual(await adapter.delete([]), { deleted: 0 });
    assert.deepEqual(await adapter.delete(['x', 'x']), { deleted: 1 });
    assert.equal(mock.state.docs.size, 0);

    // listIds paginates through >1000 documents in bounded pages.
    mock.state.docs.clear();
    for (let i = 0; i < 1005; i++) mock.state.docs.set(`id-${i}`, doc(`id-${i}`));
    mock.calls.length = 0;
    const listed = await adapter.listIds();
    assert.equal(listed.length, 1005);
    assert.equal(listed[0], 'id-0');
    assert.equal(listed.at(-1), 'id-1004');
    const fetches = mock.calls.filter((c) => c.path === '/indexes/docs/documents/fetch');
    assert.equal(fetches.length, 2);
    assert.deepEqual(fetches[0].body, { fields: ['id'], limit: 1000, offset: 0 });
    assert.deepEqual(fetches[1].body, { fields: ['id'], limit: 1000, offset: 1000 });
  } finally {
    await mock.stop();
  }
});

test('provider HTTP errors, invalid responses, network errors and timeouts become safe SearchError values', async () => {
  const mock = await startMeiliMock({
    failRequests: ({ method, path, body }) => {
      if (method === 'POST' && path.endsWith('/search') && body.q === 'http-fail') {
        return Response.json({ message: 'boom from provider', code: 'internal', type: 'internal' }, { status: 500 });
      }
      if (method === 'POST' && path.endsWith('/search') && body.q === 'bad-json') {
        return new Response('<html>not json</html>', { status: 200, headers: { 'content-type': 'text/html' } });
      }
      if (method === 'POST' && path.endsWith('/search') && body.q === 'bad-shape') {
        return Response.json({ hits: 'nope' });
      }
      return null;
    },
  });
  try {
    const adapter = openMeilisearch({ host: mock.url, index: 'docs', searchKey: 'very-secret-key', requestTimeoutMs: 200 });
    await assert.rejects(adapter.query('http-fail'), (err) => {
      assert.ok(err instanceof SearchError);
      assert.equal(err.code, 'http');
      assert.equal(err.status, 500);
      assert.equal(err.providerCode, 'internal');
      assert.equal(err.message.includes('very-secret-key'), false);
      assert.equal(err.message.includes('boom from provider'), true);
      return true;
    });
    await assert.rejects(adapter.query('bad-json'), (err) => err instanceof SearchError && err.code === 'invalid_response');
    await assert.rejects(adapter.query('bad-shape'), (err) => err instanceof SearchError && err.code === 'invalid_response');

    const dead = openMeilisearch({ host: 'http://127.0.0.1:1', index: 'docs', searchKey: 'very-secret-key', requestTimeoutMs: 200 });
    await assert.rejects(dead.query('loaders'), (err) => {
      assert.ok(err instanceof SearchError);
      assert.equal(err.code, 'network');
      assert.equal(err.message.includes('very-secret-key'), false);
      assert.equal('cause' in err, true);
      return true;
    });

    await adapter.close();
    await assert.rejects(adapter.query('loaders'), (err) => err instanceof SearchError && err.code === 'closed');
    await assert.rejects(adapter.setup(), (err) => err instanceof SearchError && err.code === 'closed');
  } finally {
    await mock.stop();
  }

  const slow = await startMeiliMock({ delayMs: 120 });
  try {
    const adapter = openMeilisearch({ host: slow.url, index: 'docs', searchKey: 's-key', requestTimeoutMs: 20 });
    await assert.rejects(adapter.query('loaders'), (err) => err instanceof SearchError && err.code === 'timeout');
  } finally {
    await slow.stop();
  }
});

test('search(adapter) exposes a server-only service outside cache keys and without secrets', async () => {
  assert.throws(() => search(null), /adapter/);
  assert.throws(() => search({}), /query\(\)/);
  assert.throws(() => search({ query: 'nope' }), /query\(\)/);

  const dir = mkdtempSync(path.join(os.tmpdir(), 'kiteframe-search-plugin-'));
  const pages = path.join(dir, 'pages');
  mkdirSync(pages, { recursive: true });
  mkdirSync(path.join(dir, 'layouts'), { recursive: true });
  writeFileSync(path.join(dir, 'layouts', 'default.html'), '<html><head></head><body><main k-html="children"></main></body></html>');
  writeFileSync(path.join(pages, 'index.html'), '<p k-text="count"></p><p k-text="has"></p><p k-text="keys"></p><p k-text="serviceKeys"></p><p k-text="serialized"></p><p k-text="title"></p><p k-text="snippet"></p>');
  writeFileSync(path.join(pages, 'index.page.js'), 'export default { cache: 60, layout: false };');
  writeFileSync(path.join(pages, 'index.loader.js'), `
    let calls = 0;
    export const loader = async ({ ctx }) => {
      const result = await ctx.search.query('loaders', { limit: 2 });
      return {
        count: ++calls,
        has: typeof ctx.search?.query === 'function',
        keys: Object.keys(ctx).sort().join(','),
        serviceKeys: Object.keys(ctx.search).sort().join(','),
        serialized: JSON.stringify(ctx.search),
        title: result.hits[0].title,
        snippet: result.hits[0].snippet,
      };
    };
  `);
  writeFileSync(path.join(pages, 'submit.html'), '<p>x</p>');
  writeFileSync(path.join(pages, 'submit.action.js'), `
    export const action = async ({ form, ctx }) => {
      const result = await ctx.search.query(form.get('q'), { limit: 1 });
      return new Response(JSON.stringify(result.hits[0]), { headers: { 'content-type': 'application/json' } });
    };
  `);

  let closes = 0;
  const adapter = {
    secret: 'TOP-SECRET-TOKEN',
    async query(text) {
      assert.equal(text, 'loaders');
      return {
        query: text, limit: 2, offset: 0, total: 1,
        hits: [{
          id: 'page-a', title: '<img src=x onerror=alert(1)>', url: '/plugins',
          snippet: '<script>alert("snippet")</script>', private: 'PRIVATE-DATA',
        }],
      };
    },
    async setup() { return { index: 'docs' }; },
    async index() { return { indexed: 0 }; },
    async delete() { return { deleted: 0 }; },
    async listIds() { return []; },
    async close() { closes += 1; },
  };
  const keys = [];
  const values = new Map();
  const router = await createRouter({
    root: dir,
    plugins: [search(adapter)],
    middleware: [() => ({ themeChoice: 'sample' })],
    cacheStore: {
      get(key) { keys.push(key); return values.get(key); },
      set(key, value) { values.set(key, value); },
    },
  });
  try {
    const request = () => router.handle(new Request('http://kite.test/'));
    const first = await (await request()).text();
    const second = await (await request()).text();
    assert.equal(first, second, 'second request is a page-cache hit');
    assert.match(first, /<p>1<\/p>/, 'loader ran only once');
    assert.match(first, /<p>true<\/p>/);
    assert.match(first, /<p>themeChoice<\/p>/, 'ctx.search is non-enumerable');
    assert.match(first, /<p>delete,index,listIds,query,setup<\/p>/, 'only public adapter methods are exposed');
    assert.match(first, /<p>\{\}<\/p>/, 'adapter state and secrets do not serialize');
    assert.equal(first.includes('TOP-SECRET-TOKEN'), false);
    assert.equal(first.includes('PRIVATE-DATA'), false, 'loader must return only safe fields it chooses');
    assert.equal(first.includes('<img src=x'), false, 'title is escaped by k-text');
    assert.equal(first.includes('<script>alert'), false, 'snippet is escaped by k-text');
    assert.ok(first.includes('&lt;img src=x onerror=alert(1)&gt;'));
    assert.ok(first.includes('&lt;script&gt;alert("snippet")&lt;/script&gt;'));
    assert.deepEqual(keys, ['/||themeChoice:"sample"', '/||themeChoice:"sample"']);
    assert.equal(keys.some((key) => key.includes('search') || key.includes('TOP-SECRET')), false);

    const action = await router.handle(new Request('http://kite.test/submit', {
      method: 'POST',
      headers: { 'content-type': 'application/x-www-form-urlencoded' },
      body: 'q=loaders',
    }));
    assert.equal(action.status, 200);
    const payload = await action.json();
    assert.deepEqual(Object.keys(payload).sort(), ['id', 'snippet', 'title', 'url'], 'plugin strips extra adapter fields');
    assert.equal(JSON.stringify(payload).includes('PRIVATE-DATA'), false);
  } finally {
    await router.close();
    await router.close();
    assert.equal(closes, 1, 'adapter close runs once through router lifecycle');
  }
});

test('search(adapter) supports a minimal adapter with only query', async () => {
  let closed = false;
  const plugin = search({ query: async () => ({ hits: [], total: 0, limit: 10, offset: 0 }), close: () => { closed = true; } });
  assert.equal(Object.keys(plugin.serverContext.search).join(','), 'query');
  assert.equal(plugin.name, 'search');
  await plugin.close();
  assert.equal(closed, true);
});
