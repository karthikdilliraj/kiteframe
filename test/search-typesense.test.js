// Typesense adapter contract tests (no external service).
import { test } from 'bun:test';
import assert from 'node:assert/strict';
import { existsSync, readFileSync } from 'node:fs';
import path from 'node:path';
import packageJson from '../package.json' with { type: 'json' };
import { openTypesense, SearchError } from 'kiteframe/framework/search/typesense';
import { SearchError as MeiliSearchError } from 'kiteframe/framework/search/meilisearch';

const DEFAULT_FIELDS = [
  { name: 'title', type: 'string', index: true, store: true },
  { name: 'url', type: 'string', index: false, store: true },
  { name: 'content', type: 'string', index: true, store: true },
  { name: 'headings', type: 'string[]', index: true, store: true, optional: true },
  { name: 'anchors', type: 'string[]', index: false, store: true, optional: true },
];

async function startTypesenseMock(options = {}) {
  const state = {
    exists: options.exists ?? true,
    fields: options.fields ?? DEFAULT_FIELDS,
    docs: new Map((options.documents ?? []).map((doc) => [doc.id, doc])),
    failRequests: options.failRequests ?? null,
    importPlan: options.importPlan ?? null,
    search: options.search ?? null,
    delayMs: options.delayMs ?? 0,
    collectionName: options.collectionName ?? 'docs',
  };
  const calls = [];
  const server = Bun.serve({
    hostname: '127.0.0.1',
    port: 0,
    async fetch(req) {
      const url = new URL(req.url);
      const pathname = url.pathname;
      const method = req.method;
      let text = '';
      if (method !== 'GET' && method !== 'HEAD') {
        text = await req.text();
      }
      let body = null;
      if (text && (req.headers.get('content-type') ?? '').includes('json')) {
        try { body = JSON.parse(text); } catch { body = null; }
      }
      const info = {
        method,
        path: pathname,
        search: url.search,
        query: url.searchParams,
        headers: Object.fromEntries(req.headers),
        body,
        text,
      };
      calls.push(info);
      if (state.delayMs) await Bun.sleep(state.delayMs);
      if (state.failRequests) {
        const custom = await state.failRequests(info);
        if (custom instanceof Response) return custom;
      }
      if (method === 'GET' && pathname === '/health') return Response.json({ ok: true });
      if (method === 'GET' && /^\/collections\/[^/]+$/.test(pathname)) {
        if (!state.exists) return Response.json({ message: 'Collection not found', code: 404 }, { status: 404 });
        return Response.json({
          name: decodeURIComponent(pathname.split('/')[2]),
          fields: state.fields,
          num_documents: state.docs.size,
        });
      }
      if (method === 'POST' && pathname === '/collections') {
        if (state.exists) {
          return Response.json({ message: `A collection with name \`${body?.name}\` already exists.` }, { status: 409 });
        }
        state.exists = true;
        state.fields = (body?.fields ?? []).map((field) => ({
          index: true,
          store: true,
          ...field,
        }));
        return Response.json({ name: body?.name, fields: state.fields }, { status: 201 });
      }
      if (method === 'POST' && /^\/collections\/[^/]+\/documents\/import$/.test(pathname)) {
        if (!state.exists) return Response.json({ message: 'Collection not found', code: 404 }, { status: 404 });
        const batch = text.split('\n').filter((line) => line.trim()).map((line) => JSON.parse(line));
        let results = null;
        if (state.importPlan) {
          const planned = await state.importPlan({ batch, info, state });
          if (planned instanceof Response) return planned;
          if (Array.isArray(planned)) results = planned;
        }
        const lines = [];
        for (let i = 0; i < batch.length; i++) {
          const planned = results ? results[i] : { success: true };
          if (!planned || typeof planned !== 'object') {
            lines.push(String(planned ?? ''));
            continue;
          }
          if (planned.success) state.docs.set(batch[i].id, batch[i]);
          lines.push(JSON.stringify(planned.success ? { id: batch[i].id, success: true, ...planned } : planned));
        }
        return new Response(`${lines.join('\n')}\n`, {
          status: 200,
          headers: { 'content-type': 'text/plain' },
        });
      }
      if (method === 'DELETE' && /^\/collections\/[^/]+\/documents$/.test(pathname)) {
        if (!state.exists) return Response.json({ message: 'Collection not found', code: 404 }, { status: 404 });
        const filter = url.searchParams.get('filter_by') ?? '';
        const match = /^id:\[(.*)\]$/.exec(filter);
        if (!match) return Response.json({ message: 'Invalid filter_by', code: 400 }, { status: 400 });
        const ids = match[1].split(',').filter(Boolean);
        let numDeleted = 0;
        for (const id of ids) {
          if (state.docs.delete(id)) numDeleted += 1;
        }
        return Response.json({ num_deleted: numDeleted });
      }
      if (method === 'GET' && /^\/collections\/[^/]+\/documents\/export$/.test(pathname)) {
        if (!state.exists) return Response.json({ message: 'Collection not found', code: 404 }, { status: 404 });
        const lines = [...state.docs.values()].map((doc) => JSON.stringify({ id: doc.id }));
        return new Response(lines.length ? `${lines.join('\n')}\n` : '', {
          status: 200,
          headers: { 'content-type': 'text/plain' },
        });
      }
      if (method === 'GET' && /^\/collections\/[^/]+\/documents\/search$/.test(pathname)) {
        if (!state.exists) return Response.json({ message: 'Collection not found', code: 404 }, { status: 404 });
        if (state.search) {
          const custom = await state.search(url.searchParams, state.docs);
          return custom instanceof Response ? custom : Response.json(custom);
        }
        const q = (url.searchParams.get('q') ?? '').toLowerCase();
        const terms = q.split(/\s+/).filter(Boolean);
        const matched = [...state.docs.values()].filter((doc) => {
          const haystack = `${doc.title} ${(doc.headings ?? []).join(' ')} ${doc.content}`.toLowerCase();
          return terms.every((term) => haystack.includes(term));
        });
        const offset = Number(url.searchParams.get('offset') ?? 0);
        const limit = Number(url.searchParams.get('limit') ?? 10);
        const startTag = url.searchParams.get('highlight_start_tag') ?? '<mark>';
        const endTag = url.searchParams.get('highlight_end_tag') ?? '</mark>';
        const hits = matched.slice(offset, offset + limit).map((doc) => {
          const term = terms[0] ?? '';
          const at = doc.content.toLowerCase().indexOf(term);
          const snippet = at >= 0
            ? `${doc.content.slice(0, at)}${startTag}${doc.content.slice(at, at + term.length)}${endTag}${doc.content.slice(at + term.length)}`
            : doc.content.slice(0, 120);
          return {
            document: { id: doc.id, title: doc.title, url: doc.url },
            highlight: { content: { snippet } },
            highlights: [{ field: 'content', snippet }],
          };
        });
        return Response.json({ found: matched.length, hits, page: 1, out_of: state.docs.size });
      }
      return Response.json({ message: `Unexpected ${method} ${pathname}`, code: 400 }, { status: 400 });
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

test('Typesense config is validated without making requests', () => {
  assert.throws(() => openTypesense(), /options object/);
  assert.throws(() => openTypesense({ collection: 'docs' }), /host/);
  assert.throws(() => openTypesense({ host: 'ftp://localhost:8108', collection: 'docs' }), /http/);
  assert.throws(() => openTypesense({ host: 'http://user:pass@localhost:8108', collection: 'docs' }), /credentials/);
  assert.throws(() => openTypesense({ host: 'http://localhost:8108/prefix', collection: 'docs' }), /origin/);
  assert.throws(() => openTypesense({ host: 'http://localhost:8108?x=1', collection: 'docs' }), /query string/);
  assert.throws(() => openTypesense({ host: 'http://localhost:8108', collection: 'bad/name' }), /collection/);
  assert.throws(() => openTypesense({ host: 'http://localhost:8108', collection: 'docs', searchKey: '' }), /searchKey/);
  assert.throws(() => openTypesense({ host: 'http://localhost:8108', collection: 'docs', indexKey: 'bad\nkey' }), /indexKey/);
  assert.throws(() => openTypesense({ host: 'http://localhost:8108', collection: 'docs', requestTimeoutMs: 0 }), /requestTimeoutMs/);
  assert.throws(() => openTypesense({ host: 'http://localhost:8108', collection: 'docs', maxLimit: 51 }), /maxLimit/);
  assert.throws(() => openTypesense({ host: 'http://localhost:8108', collection: 'docs', queryBy: [] }), /queryBy/);
  assert.throws(() => openTypesense({ host: 'http://localhost:8108', collection: 'docs', queryBy: ['id'] }), /queryBy/);
  assert.throws(() => openTypesense({ host: 'http://localhost:8108', collection: 'docs', queryBy: ['title', 'title'] }), /duplicate/);
  assert.throws(() => openTypesense({ host: 'http://localhost:8108', collection: 'docs', queryBy: 'title' }), /queryBy/);
  assert.throws(() => openTypesense({ host: 'http://localhost:8108', collection: 'docs', secret: 'oops' }), /unknown option/);
  const adapter = openTypesense({ host: 'http://localhost:8108/', collection: 'docs' });
  assert.deepEqual(Object.keys(adapter).sort(), ['close', 'delete', 'index', 'listIds', 'query', 'setup']);
  assert.equal(SearchError, MeiliSearchError, 'adapters share the same SearchError class');
});

test('Typesense rejects malformed or oversized documents and queries before network calls', async () => {
  const adapter = openTypesense({ host: 'http://127.0.0.1:1', collection: 'docs' });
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
  for (const [args, expected] of [
    [[123], /string/],
    [['   '], /empty/],
    [['x'.repeat(257)], /256/],
    [['ok', { limit: 0 }], /limit/],
    [['ok', { limit: 21 }], /limit/],
    [['ok', { limit: 1.5 }], /limit/],
    [['ok', { offset: -1 }], /offset/],
    [['ok', { offset: 1001 }], /offset/],
    [['ok', { filter_by: 'private:true' }], /Unsupported search option "filter_by"/],
    [['ok', { sort_by: 'title:asc' }], /Unsupported search option "sort_by"/],
    [['ok', null], /options/],
  ]) {
    await assert.rejects(adapter.query(...args), expected);
  }
  await assert.rejects(adapter.delete(['/bad']), /ids/);
  await assert.rejects(adapter.delete('bad'), /array/);
});

test('Typesense query sends bounded params with the search key and maps only safe plain-text hits', async () => {
  let seen = null;
  const mock = await startTypesenseMock({
    search(params) {
      seen = params;
      const start = params.get('highlight_start_tag');
      const end = params.get('highlight_end_tag');
      return {
        found: 7,
        hits: [
          {
            document: { id: 'a', title: '<img src=x onerror=alert(1)>', url: '/a', content: 'FULL-SECRET-CONTENT' },
            highlight: {
              title: { snippet: `Alpha ${start}loaders${end}` },
              content: { snippet: `Use ${start}loaders${end} with <script>literal</script>` },
            },
            highlights: [{ field: 'content', snippet: 'ignored duplicate' }],
            secret: 'LEAK',
          },
          { document: { id: 'b', title: 'Bad URL', url: 'javascript:alert(1)' }, highlight: { content: { snippet: 'drop' } } },
          { document: { id: 'bad id', title: 'Bad id', url: '/bad' }, highlight: { content: { snippet: 'drop' } } },
          {
            document: { id: 'c', title: 'Fallback title', url: 'https://example.com/c' },
            highlight: { title: { snippet: `Fallback ${start}loaders${end}` } },
          },
          { document: { id: 'extra', title: 'Over limit', url: '/extra' }, highlight: { content: { snippet: 'drop' } } },
        ],
      };
    },
  });
  try {
    const adapter = openTypesense({
      host: mock.url,
      collection: 'docs_prod',
      searchKey: 'search-secret-key',
      indexKey: 'index-secret-key',
    });
    const query = '<script>alert("x")</script> & loaders';
    const result = await adapter.query(query, { limit: 2, offset: 1 });
    assert.equal(mock.calls.length, 1);
    const call = mock.calls[0];
    assert.equal(call.method, 'GET');
    assert.equal(call.path, '/collections/docs_prod/documents/search');
    assert.equal(call.headers['x-typesense-api-key'], 'search-secret-key');
    assert.equal(call.query.get('q'), query, 'HTML-looking query text is passed as data');
    assert.equal(call.query.get('query_by'), 'title,headings,content');
    assert.equal(call.query.get('include_fields'), 'id,title,url');
    assert.equal(call.query.get('limit'), '2');
    assert.equal(call.query.get('offset'), '1');
    assert.equal(call.query.has('filter_by'), false);
    assert.equal(call.query.has('sort_by'), false);
    assert.equal(call.query.has('collection'), false);
    assert.deepEqual(result, {
      query,
      limit: 2,
      offset: 1,
      total: 7,
      hits: [
        { id: 'a', title: '<img src=x onerror=alert(1)>', url: '/a', snippet: 'Use loaders with <script>literal</script>' },
        { id: 'c', title: 'Fallback title', url: 'https://example.com/c', snippet: 'Fallback loaders' },
      ],
    });
    assert.equal(JSON.stringify(result).includes('search-secret-key'), false);
    assert.equal(JSON.stringify(result).includes('index-secret-key'), false);
    assert.equal(JSON.stringify(result).includes('LEAK'), false);
    assert.equal(JSON.stringify(result).includes('FULL-SECRET'), false);
    assert.ok(seen.get('q') === query);

    // queryBy is validated, server-configured and used for query_by/highlight_fields.
    const custom = openTypesense({ host: mock.url, collection: 'docs_prod', searchKey: 's-key', queryBy: ['content', 'title'] });
    await custom.query('loaders');
    const customCall = mock.calls.at(-1);
    assert.equal(customCall.query.get('query_by'), 'content,title');
    assert.equal(customCall.query.get('highlight_fields'), 'content,title');
  } finally {
    await mock.stop();
  }
});

test('Typesense scope separation: searchKey never writes, indexKey never queries, apiKey/no-key fallbacks work', async () => {
  const mock = await startTypesenseMock();
  try {
    const searchOnly = openTypesense({ host: mock.url, collection: 'docs', searchKey: 's-key' });
    await assert.rejects(searchOnly.setup(), (err) => err instanceof SearchError && err.code === 'invalid_config');
    await assert.rejects(searchOnly.index([doc('a')]), (err) => err instanceof SearchError && err.code === 'invalid_config');
    await assert.rejects(searchOnly.delete(['a']), (err) => err instanceof SearchError && err.code === 'invalid_config');
    await assert.rejects(searchOnly.listIds(), (err) => err instanceof SearchError && err.code === 'invalid_config');
    assert.equal(mock.calls.length, 0, 'no request attempted with the wrong credential scope');
    await searchOnly.query('loaders');
    assert.equal(mock.calls.at(-1).headers['x-typesense-api-key'], 's-key');

    const indexOnly = openTypesense({ host: mock.url, collection: 'docs', indexKey: 'i-key' });
    await assert.rejects(indexOnly.query('loaders'), (err) => err instanceof SearchError && err.code === 'invalid_config');
    assert.equal(mock.calls.at(-1).path, '/collections/docs/documents/search', 'no new request for rejected query');
    await indexOnly.setup();
    assert.ok(mock.calls.some((c) => c.method === 'GET' && c.path === '/collections/docs' && c.headers['x-typesense-api-key'] === 'i-key'));

    const shared = openTypesense({ host: mock.url, collection: 'docs', apiKey: 'shared-key' });
    await shared.query('loaders');
    assert.equal(mock.calls.at(-1).headers['x-typesense-api-key'], 'shared-key');
    await shared.index([doc('a')]);
    assert.equal(mock.calls.at(-1).headers['x-typesense-api-key'], 'shared-key');

    const local = openTypesense({ host: mock.url, collection: 'docs' });
    await local.query('loaders');
    assert.equal(mock.calls.at(-1).headers['x-typesense-api-key'], undefined);
    await local.index([doc('b')]);
    assert.equal(mock.calls.at(-1).headers['x-typesense-api-key'], undefined);
  } finally {
    await mock.stop();
  }
});

test('Typesense setup creates/reuses an explicit schema and rejects incompatible collections without touching data', async () => {
  const mock = await startTypesenseMock({ exists: false, collectionName: 'docs' });
  try {
    const adapter = openTypesense({ host: mock.url, collection: 'docs', indexKey: 'i-key', requestTimeoutMs: 500 });
    assert.deepEqual(await adapter.setup(), { index: 'docs' });
    assert.equal(mock.calls[0].method, 'GET');
    assert.equal(mock.calls[0].path, '/collections/docs');
    const create = mock.calls.find((c) => c.method === 'POST' && c.path === '/collections');
    assert.ok(create);
    assert.equal(create.headers['x-typesense-api-key'], 'i-key');
    assert.equal(create.body.name, 'docs');
    const byName = new Map(create.body.fields.map((f) => [f.name, f]));
    assert.deepEqual([...byName.keys()].sort(), ['anchors', 'content', 'headings', 'title', 'url']);
    assert.equal(byName.get('title').type, 'string');
    assert.equal(byName.get('content').type, 'string');
    assert.equal(byName.get('url').type, 'string');
    assert.equal(byName.get('url').index, false);
    assert.equal(byName.get('headings').type, 'string[]');
    assert.equal(byName.get('anchors').type, 'string[]');
    assert.equal(byName.get('anchors').index, false);

    mock.calls.length = 0;
    await adapter.setup();
    assert.equal(mock.calls.some((c) => c.method === 'POST' && c.path === '/collections'), false, 'second setup is idempotent');
    assert.equal(mock.calls.length, 1);
  } finally {
    await mock.stop();
  }

  // Concurrent create race: GET misses, POST reports already exists, GET validates existing.
  let firstGet = true;
  const race = await startTypesenseMock({
    exists: true,
    failRequests: ({ method, path: p }) => {
      if (method === 'GET' && p === '/collections/docs' && firstGet) {
        firstGet = false;
        return Response.json({ message: 'Not found' }, { status: 404 });
      }
      return null;
    },
  });
  try {
    const adapter = openTypesense({ host: race.url, collection: 'docs', indexKey: 'i-key' });
    assert.deepEqual(await adapter.setup(), { index: 'docs' });
    assert.ok(race.calls.some((c) => c.method === 'POST' && c.path === '/collections'));
    assert.equal(race.calls.filter((c) => c.method === 'GET' && c.path === '/collections/docs').length, 2);
  } finally {
    await race.stop();
  }

  const incompatible = [
    { fields: DEFAULT_FIELDS.map((f) => (f.name === 'title' ? { ...f, type: 'int32' } : f)), pattern: /title.*int32.*expected "string"/ },
    { fields: DEFAULT_FIELDS.filter((f) => f.name !== 'content'), pattern: /missing required field "content"/ },
    { fields: DEFAULT_FIELDS.map((f) => (f.name === 'content' ? { ...f, index: false } : f)), pattern: /content.*not indexed/ },
    { fields: DEFAULT_FIELDS.map((f) => (f.name === 'url' ? { ...f, store: false } : f)), pattern: /url.*store=false/ },
  ];
  for (const { fields, pattern } of incompatible) {
    const existing = await startTypesenseMock({
      exists: true,
      fields,
      documents: [doc('keep')],
    });
    try {
      const adapter = openTypesense({ host: existing.url, collection: 'docs', indexKey: 'i-key' });
      await assert.rejects(adapter.setup(), (err) => {
        assert.ok(err instanceof SearchError);
        assert.equal(err.code, 'invalid_index');
        assert.match(err.message, pattern);
        return true;
      });
      assert.equal(existing.calls.some((c) => c.method !== 'GET'), false, 'incompatible setup must not mutate the collection');
      assert.deepEqual([...existing.state.docs.keys()], ['keep'], 'existing content is preserved');
    } finally {
      await existing.stop();
    }
  }
});

test('Typesense import batches documents, checks every row even on HTTP 200 and surfaces partial failure', async () => {
  const mock = await startTypesenseMock({ importPlan({ batch }) {
    if (batch.length === 3 && batch[0]?.id === 'a') {
      return [
        { success: true },
        { success: false, error: 'Bad field value', document: { secret: 'LEAK-DOCUMENT' } },
        { success: true },
      ];
    }
    return null;
  } });
  try {
    const adapter = openTypesense({ host: mock.url, collection: 'docs', indexKey: 'i-key' });
    const bodyAlias = openTypesense({ host: mock.url, collection: 'docs', indexKey: 'i-key' });
    await bodyAlias.index([{ id: 'alias', title: 'Alias', url: '/alias', body: 'Body text' }]);
    const aliasCall = mock.calls.at(-1);
    const imported = aliasCall.text.split('\n').filter(Boolean).map((line) => JSON.parse(line));
    assert.equal(imported[0].content, 'Body text');

    mock.calls.length = 0;
    const many = Array.from({ length: 205 }, (_, i) => doc(`doc-${i}`, `Doc ${i}`));
    const result = await adapter.index(many);
    assert.deepEqual(result, { indexed: 205 });
    const imports = mock.calls.filter((c) => c.method === 'POST' && c.path === '/collections/docs/documents/import');
    assert.deepEqual(imports.map((c) => c.text.split('\n').filter(Boolean).length), [100, 100, 5]);
    assert.equal(imports.every((c) => c.query.get('action') === 'upsert'), true);
    assert.equal(imports.every((c) => c.query.get('dirty_values') === 'reject'), true);
    assert.equal(imports.every((c) => c.headers['x-typesense-api-key'] === 'i-key'), true);
    assert.equal(mock.state.docs.size, 206);

    mock.calls.length = 0;
    assert.deepEqual(await adapter.index([]), { indexed: 0 });
    assert.equal(mock.calls.length, 0);

    mock.calls.length = 0;
    await assert.rejects(adapter.index([doc('a'), doc('b'), doc('c')]), (err) => {
      assert.ok(err instanceof SearchError);
      assert.equal(err.code, 'import_failed');
      assert.match(err.message, /failed for 1 of 3 documents/);
      assert.match(err.message, /row 1/);
      assert.match(err.message, /id "b"/);
      assert.match(err.message, /Bad field value/);
      assert.equal(err.message.includes('LEAK-DOCUMENT'), false);
      return true;
    });
    assert.equal(mock.calls.filter((c) => c.path.endsWith('/import')).length, 1, 'stops after a failed batch');
    assert.equal(mock.state.docs.has('a'), true);
    assert.equal(mock.state.docs.has('b'), false);
    assert.equal(mock.state.docs.has('c'), true);

    // Malformed/mismatched import responses are invalid_response.
    const malformed = await startTypesenseMock({
      importPlan: () => new Response('not-json\nnot-json\n', { status: 200 }),
    });
    try {
      const a = openTypesense({ host: malformed.url, collection: 'docs', indexKey: 'i-key' });
      await assert.rejects(a.index([doc('a'), doc('b')]), (err) => err instanceof SearchError && err.code === 'invalid_response');
    } finally {
      await malformed.stop();
    }
    const short = await startTypesenseMock({ importPlan: () => [{ success: true }] });
    try {
      const a = openTypesense({ host: short.url, collection: 'docs', indexKey: 'i-key' });
      await assert.rejects(a.index([doc('a'), doc('b')]), (err) => err instanceof SearchError && err.code === 'invalid_response');
    } finally {
      await short.stop();
    }
    const badShape = await startTypesenseMock({ importPlan: () => [{ success: 'yes' }, { success: true }] });
    try {
      const a = openTypesense({ host: badShape.url, collection: 'docs', indexKey: 'i-key' });
      await assert.rejects(a.index([doc('a'), doc('b')]), (err) => err instanceof SearchError && err.code === 'invalid_response');
    } finally {
      await badShape.stop();
    }
  } finally {
    await mock.stop();
  }
});

test('Typesense delete batches bounded filter queries and listIds exports a complete sorted inventory', async () => {
  const mock = await startTypesenseMock();
  try {
    const adapter = openTypesense({ host: mock.url, collection: 'docs', indexKey: 'i-key' });
    const ids = Array.from({ length: 150 }, (_, i) => `${'x'.repeat(100)}${String(i).padStart(4, '0')}`);
    assert.deepEqual(await adapter.index(ids.map((id) => doc(id))), { indexed: 150 });
    mock.calls.length = 0;
    const deleted = await adapter.delete(ids);
    assert.deepEqual(deleted, { deleted: 150 });
    const deletes = mock.calls.filter((c) => c.method === 'DELETE');
    assert.ok(deletes.length >= 2, 'large id sets are split into bounded requests');
    for (const call of deletes) {
      assert.ok(call.path.length + call.search.length <= 1900, `request target bounded: ${call.path.length + call.search.length}`);
      const filter = call.query.get('filter_by');
      const matched = /^id:\[(.*)\]$/.exec(filter);
      assert.ok(matched);
      assert.ok(matched[1].split(',').length <= 100);
    }
    assert.deepEqual(await adapter.delete([]), { deleted: 0 });
    assert.deepEqual(await adapter.delete(['missing', 'missing']), { deleted: 0 });
    assert.equal(mock.state.docs.size, 0);

    // Inventory of >1000 docs is complete, sorted and fetched with a bounded export request.
    mock.state.docs.clear();
    for (let i = 1004; i >= 0; i--) {
      const id = `id-${String(i).padStart(4, '0')}`;
      mock.state.docs.set(id, doc(id));
    }
    mock.calls.length = 0;
    const listed = await adapter.listIds();
    assert.equal(listed.length, 1005);
    assert.equal(listed[0], 'id-0000');
    assert.equal(listed.at(-1), 'id-1004');
    assert.deepEqual(listed, [...listed].sort());
    const exportCalls = mock.calls.filter((c) => c.path === '/collections/docs/documents/export');
    assert.equal(exportCalls.length, 1);
    assert.equal(exportCalls[0].query.get('include_fields'), 'id');
    assert.equal(exportCalls[0].headers['x-typesense-api-key'], 'i-key');
    assert.deepEqual(await adapter.listIds(), listed, 'inventory is stable across reruns');
  } finally {
    await mock.stop();
  }

  const tooMany = await startTypesenseMock({
    failRequests: ({ method, path: p }) => {
      if (method === 'GET' && p === '/collections/docs/documents/export') {
        const lines = Array.from({ length: 10_001 }, (_, i) => JSON.stringify({ id: `id-${i}` }));
        return new Response(`${lines.join('\n')}\n`, { status: 200 });
      }
      return null;
    },
  });
  try {
    const adapter = openTypesense({ host: tooMany.url, collection: 'docs', indexKey: 'i-key' });
    await assert.rejects(adapter.listIds(), (err) => err instanceof SearchError && err.code === 'too_many_documents');
  } finally {
    await tooMany.stop();
  }

  for (const [body, pattern] of [
    ['{"id":"ok"}\nnot-json\n', /invalid JSONL/],
    ['{"id":"ok"}\n{"id":"bad id"}\n', /invalid document id/],
    ['{"id":"dup"}\n{"id":"dup"}\n', /duplicate/],
  ]) {
    const bad = await startTypesenseMock({
      failRequests: ({ method, path: p }) => {
        if (method === 'GET' && p === '/collections/docs/documents/export') {
          return new Response(body, { status: 200 });
        }
        return null;
      },
    });
    try {
      const adapter = openTypesense({ host: bad.url, collection: 'docs', indexKey: 'i-key' });
      await assert.rejects(adapter.listIds(), (err) => err instanceof SearchError && err.code === 'invalid_response' && pattern.test(err.message));
    } finally {
      await bad.stop();
    }
  }
});

test('Typesense HTTP errors, invalid responses, network errors, timeouts and close become safe SearchError values', async () => {
  const mock = await startTypesenseMock({
    failRequests: ({ method, path: p, query }) => {
      if (method === 'GET' && p.endsWith('/search') && query.get('q') === 'http-fail') {
        return Response.json({ message: 'boom from provider', code: 'internal' }, { status: 500 });
      }
      if (method === 'GET' && p.endsWith('/search') && query.get('q') === 'bad-json') {
        return new Response('<html>not json</html>', { status: 200, headers: { 'content-type': 'text/html' } });
      }
      if (method === 'GET' && p.endsWith('/search') && query.get('q') === 'bad-shape') {
        return Response.json({ hits: 'nope' });
      }
      if (method === 'GET' && p.endsWith('/search') && query.get('q') === 'bad-found') {
        return Response.json({ hits: [], found: -1 });
      }
      if (method === 'POST' && p.endsWith('/import')) {
        return Response.json({ message: 'import rejected', code: 'bad_import' }, { status: 400 });
      }
      return null;
    },
  });
  try {
    const adapter = openTypesense({
      host: mock.url, collection: 'docs', searchKey: 'very-secret-key', indexKey: 'very-secret-index-key', requestTimeoutMs: 200,
    });
    await assert.rejects(adapter.query('http-fail'), (err) => {
      assert.ok(err instanceof SearchError);
      assert.equal(err.code, 'http');
      assert.equal(err.status, 500);
      assert.equal(err.providerCode, 'internal');
      assert.equal(err.message.includes('very-secret-key'), false);
      assert.equal(err.message.includes('very-secret-index-key'), false);
      assert.equal(err.message.includes('boom from provider'), true);
      return true;
    });
    await assert.rejects(adapter.query('bad-json'), (err) => err instanceof SearchError && err.code === 'invalid_response');
    await assert.rejects(adapter.query('bad-shape'), (err) => err instanceof SearchError && err.code === 'invalid_response');
    await assert.rejects(adapter.query('bad-found'), (err) => err instanceof SearchError && err.code === 'invalid_response');
    await assert.rejects(adapter.index([doc('a')]), (err) => err instanceof SearchError && err.code === 'http'
      && err.status === 400 && err.providerCode === 'bad_import');

    const dead = openTypesense({ host: 'http://127.0.0.1:1', collection: 'docs', searchKey: 'very-secret-key', requestTimeoutMs: 200 });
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

  const slow = await startTypesenseMock({ delayMs: 120 });
  try {
    const adapter = openTypesense({ host: slow.url, collection: 'docs', searchKey: 's-key', requestTimeoutMs: 20 });
    await assert.rejects(adapter.query('loaders'), (err) => err instanceof SearchError && err.code === 'timeout');
  } finally {
    await slow.stop();
  }
});

test('Typesense adapter has public package exports and TS declarations', () => {
  const pkgRoot = path.join(import.meta.dir, '..');
  assert.deepEqual(packageJson.exports['./framework/search/typesense'], {
    types: './types/framework/search/typesense.d.ts',
    default: './framework/search/typesense.js',
  });
  assert.ok(existsSync(path.join(pkgRoot, typesPath(packageJson, './framework/search/typesense'))));
  assert.ok(existsSync(path.join(pkgRoot, packageJson.exports['./framework/search/typesense'].default)));
  assert.equal(
    import.meta.resolve('kiteframe/framework/search/typesense'),
    new URL('framework/search/typesense.js', `file://${pkgRoot}/`).href,
  );
  const types = readFileSync(path.join(pkgRoot, 'types/framework/search/typesense.d.ts'), 'utf8');
  assert.match(types, /export interface TypesenseOptions/);
  assert.match(types, /export function openTypesense\(options: TypesenseOptions\): TypesenseSearchAdapter/);
  assert.match(types, /export class SearchError extends Error/);
});

function typesPath(json, subpath) {
  return json.exports[subpath].types;
}
