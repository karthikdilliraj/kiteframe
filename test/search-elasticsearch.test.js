// Elasticsearch adapter contract tests (no external service).
import { test } from 'bun:test';
import assert from 'node:assert/strict';
import { existsSync, readFileSync } from 'node:fs';
import path from 'node:path';
import packageJson from '../package.json' with { type: 'json' };
import { openElasticsearch, SearchError } from 'kiteframe/framework/search/elasticsearch';
import { SearchError as MeiliSearchError } from 'kiteframe/framework/search/meilisearch';

const DEFAULT_MAPPING = {
  dynamic: 'false',
  properties: {
    id: { type: 'keyword' },
    title: { type: 'text' },
    url: { type: 'keyword', index: false, doc_values: false },
    content: { type: 'text' },
    headings: { type: 'text' },
    anchors: { type: 'keyword', index: false, doc_values: false },
  },
};

async function startEsMock(options = {}) {
  const indexName = options.indexName ?? 'docs';
  const state = {
    exists: options.exists ?? true,
    mappings: options.mappings ?? DEFAULT_MAPPING,
    settings: options.settings ?? { number_of_shards: '1', number_of_replicas: '1' },
    docs: new Map((options.documents ?? []).map((doc) => [doc.id, doc])),
    bulkPlan: options.bulkPlan ?? null,
    search: options.search ?? null,
    failRequests: options.failRequests ?? null,
    delayMs: options.delayMs ?? 0,
  };
  const calls = [];

  async function handleBulk(info) {
    const lines = info.text.split('\n').filter((line) => line.trim());
    const items = [];
    for (let i = 0; i < lines.length; i++) {
      const actionLine = JSON.parse(lines[i]);
      const action = Object.hasOwn(actionLine, 'index') ? 'index' : 'delete';
      const meta = actionLine[action];
      const id = meta?._id;
      let item;
      if (action === 'index') {
        const source = JSON.parse(lines[++i]);
        item = { _index: indexName, _id: id, _version: 1, result: 'created', status: 201 };
        if (state.bulkPlan) {
          const override = await state.bulkPlan({ action, id, source, state });
          if (override instanceof Response) return override;
          if (override) item = { ...item, ...override };
        }
        if (!item.error && Number.isInteger(item.status) && item.status >= 200 && item.status < 300) {
          state.docs.set(id, source);
        }
        items.push({ index: item });
      } else {
        const existed = state.docs.has(id);
        item = {
          _index: indexName, _id: id, _version: 1,
          result: existed ? 'deleted' : 'not_found',
          status: existed ? 200 : 404,
        };
        if (state.bulkPlan) {
          const override = await state.bulkPlan({ action, id, state });
          if (override instanceof Response) return override;
          if (override) item = { ...item, ...override };
        }
        if (!item.error && Number.isInteger(item.status) && item.status >= 200 && item.status < 300) {
          state.docs.delete(id);
        }
        items.push({ delete: item });
      }
    }
    const errors = items.some((entry) => {
      const result = entry.index ?? entry.delete;
      return Boolean(result.error)
        || (Number.isInteger(result.status) && result.status >= 300 && !(result.status === 404 && result.result === 'not_found'));
    });
    return { took: 1, errors, items };
  }

  function defaultSearch(body) {
    const query = body?.query?.multi_match?.query ?? '';
    const terms = String(query).toLowerCase().split(/\s+/).filter(Boolean);
    const matched = [...state.docs.values()].filter((doc) => {
      const haystack = `${doc.title} ${(doc.headings ?? []).join(' ')} ${doc.content}`.toLowerCase();
      return terms.every((term) => haystack.includes(term));
    });
    const from = body?.from ?? 0;
    const size = body?.size ?? 10;
    const hits = matched.slice(from, from + size).map((doc) => ({
      _index: indexName,
      _id: doc.id,
      _score: 1,
      _source: { id: doc.id, title: doc.title, url: doc.url },
      highlight: { content: [doc.content.slice(0, 140)] },
    }));
    return {
      took: 1,
      timed_out: false,
      _shards: { total: 1, successful: 1, skipped: 0, failed: 0 },
      hits: { total: { value: matched.length, relation: 'eq' }, hits },
    };
  }

  const server = Bun.serve({
    hostname: '127.0.0.1',
    port: 0,
    async fetch(req) {
      const url = new URL(req.url);
      const pathname = url.pathname;
      const method = req.method;
      let text = '';
      if (method !== 'GET' && method !== 'HEAD') text = await req.text();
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
      const indexRoute = `/${indexName}`;
      if (method === 'GET' && pathname === indexRoute) {
        if (!state.exists) {
          return Response.json({
            error: {
              root_cause: [{ type: 'index_not_found_exception', reason: `no such index [${indexName}]` }],
              type: 'index_not_found_exception',
              reason: `no such index [${indexName}]`,
            },
            status: 404,
          }, { status: 404 });
        }
        return Response.json({
          [indexName]: {
            aliases: {},
            mappings: state.mappings,
            settings: { index: state.settings },
          },
        });
      }
      if (method === 'PUT' && pathname === indexRoute) {
        if (state.exists) {
          return Response.json({
            error: {
              root_cause: [{ type: 'resource_already_exists_exception', reason: `index [${indexName}] already exists` }],
              type: 'resource_already_exists_exception',
              reason: `index [${indexName}] already exists`,
            },
            status: 400,
          }, { status: 400 });
        }
        state.exists = true;
        state.mappings = body?.mappings ?? { properties: {} };
        state.settings = {
          number_of_shards: String(body?.settings?.number_of_shards ?? 1),
          number_of_replicas: String(body?.settings?.number_of_replicas ?? 1),
        };
        return Response.json({ acknowledged: true, shards_acknowledged: true, index: indexName });
      }
      if (method === 'POST' && pathname === `${indexRoute}/_bulk`) {
        if (!state.exists) {
          return Response.json({
            error: { type: 'index_not_found_exception', reason: `no such index [${indexName}]` },
            status: 404,
          }, { status: 404 });
        }
        const result = await handleBulk(info);
        return result instanceof Response ? result : Response.json(result);
      }
      if (method === 'POST' && pathname === `${indexRoute}/_search`) {
        if (!state.exists) {
          return Response.json({
            error: { type: 'index_not_found_exception', reason: `no such index [${indexName}]` },
            status: 404,
          }, { status: 404 });
        }
        if (state.search) {
          const custom = await state.search(body, state, info);
          return custom instanceof Response ? custom : Response.json(custom);
        }
        if (body?.query === undefined && Array.isArray(body?.sort)) {
          let rows = [...state.docs.values()].map((doc) => ({ id: doc.id }));
          rows.sort((a, b) => (a.id < b.id ? -1 : a.id > b.id ? 1 : 0));
          if (Array.isArray(body.search_after) && body.search_after.length) {
            const after = body.search_after[0];
            rows = rows.filter((row) => row.id > after);
          }
          const size = body.size ?? 10;
          const page = rows.slice(0, size);
          return Response.json({
            took: 1,
            timed_out: false,
            _shards: { total: 1, successful: 1, failed: 0 },
            hits: {
              total: { value: rows.length, relation: 'eq' },
              hits: page.map((row) => ({ _index: indexName, _id: row.id, _source: { id: row.id } })),
            },
          });
        }
        return Response.json(defaultSearch(body));
      }
      return Response.json({ error: { type: 'unexpected', reason: `Unexpected ${method} ${pathname}` }, status: 400 }, { status: 400 });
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

test('Elasticsearch config is validated without making requests', () => {
  assert.throws(() => openElasticsearch(), /options object/);
  assert.throws(() => openElasticsearch({ index: 'docs' }), /host/);
  assert.throws(() => openElasticsearch({ host: 'ftp://localhost:9200', index: 'docs' }), /http/);
  assert.throws(() => openElasticsearch({ host: 'http://user:pass@localhost:9200', index: 'docs' }), /credentials/);
  assert.throws(() => openElasticsearch({ host: 'http://localhost:9200/prefix', index: 'docs' }), /origin/);
  assert.throws(() => openElasticsearch({ host: 'http://localhost:9200?x=1', index: 'docs' }), /query string/);
  for (const badIndex of ['', 'Docs', 'bad/index', '_hidden', '-bad', '.system', 'a..b', 'docs.', 'has space', 'bad:name']) {
    assert.throws(() => openElasticsearch({ host: 'http://localhost:9200', index: badIndex }), /index/, badIndex);
  }
  assert.throws(() => openElasticsearch({ host: 'http://localhost:9200', index: 'docs', searchKey: '' }), /searchKey/);
  assert.throws(() => openElasticsearch({ host: 'http://localhost:9200', index: 'docs', indexKey: 'bad\nkey' }), /indexKey/);
  assert.throws(() => openElasticsearch({ host: 'http://localhost:9200', index: 'docs', requestTimeoutMs: 0 }), /requestTimeoutMs/);
  assert.throws(() => openElasticsearch({ host: 'http://localhost:9200', index: 'docs', maxLimit: 51 }), /maxLimit/);
  assert.throws(() => openElasticsearch({ host: 'http://localhost:9200', index: 'docs', searchFields: [] }), /searchFields/);
  assert.throws(() => openElasticsearch({ host: 'http://localhost:9200', index: 'docs', searchFields: ['id'] }), /searchFields/);
  assert.throws(() => openElasticsearch({ host: 'http://localhost:9200', index: 'docs', searchFields: ['title', 'title'] }), /duplicate/);
  assert.throws(() => openElasticsearch({ host: 'http://localhost:9200', index: 'docs', searchFields: 'title' }), /searchFields/);
  assert.throws(() => openElasticsearch({ host: 'http://localhost:9200', index: 'docs', refresh: 'false' }), /refresh/);
  assert.throws(() => openElasticsearch({ host: 'http://localhost:9200', index: 'docs', refresh: false }), /refresh/);
  assert.throws(() => openElasticsearch({ host: 'http://localhost:9200', index: 'docs', numberOfShards: 0 }), /numberOfShards/);
  assert.throws(() => openElasticsearch({ host: 'http://localhost:9200', index: 'docs', numberOfShards: 17 }), /numberOfShards/);
  assert.throws(() => openElasticsearch({ host: 'http://localhost:9200', index: 'docs', numberOfShards: 1.5 }), /numberOfShards/);
  assert.throws(() => openElasticsearch({ host: 'http://localhost:9200', index: 'docs', numberOfReplicas: -1 }), /numberOfReplicas/);
  assert.throws(() => openElasticsearch({ host: 'http://localhost:9200', index: 'docs', numberOfReplicas: 17 }), /numberOfReplicas/);
  assert.throws(() => openElasticsearch({ host: 'http://localhost:9200', index: 'docs', secret: 'oops' }), /unknown option/);
  const adapter = openElasticsearch({ host: 'http://localhost:9200/', index: 'docs' });
  assert.deepEqual(Object.keys(adapter).sort(), ['close', 'delete', 'index', 'listIds', 'query', 'setup']);
  assert.equal(SearchError, MeiliSearchError, 'adapters share the same SearchError class');
});

test('Elasticsearch rejects malformed or oversized documents and queries before network calls', async () => {
  const adapter = openElasticsearch({ host: 'http://127.0.0.1:1', index: 'docs' });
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
    [['ok', { filter: [{ term: { id: 'a' } }] }], /Unsupported search option "filter"/],
    [['ok', { sort: ['id'] }], /Unsupported search option "sort"/],
    [['ok', { query: { match_all: {} } }], /Unsupported search option "query"/],
    [['ok', null], /options/],
  ]) {
    await assert.rejects(adapter.query(...args), expected);
  }
  await assert.rejects(adapter.delete(['/bad']), /ids/);
  await assert.rejects(adapter.delete('bad'), /array/);
});

test('Elasticsearch query uses fixed multi_match/text DSL, highlights plain snippets and maps only safe hits', async () => {
  let seen = null;
  const mock = await startEsMock({
    indexName: 'docs_prod',
    search(body) {
      seen = body;
      return {
        took: 2,
        timed_out: false,
        _shards: { total: 1, successful: 1, failed: 0 },
        hits: {
          total: { value: 7, relation: 'eq' },
          hits: [
            {
              _id: 'a',
              _source: { id: 'a', title: '<img src=x onerror=alert(1)>', url: '/a', content: 'FULL-SECRET-CONTENT' },
              highlight: { content: ['Use loaders with <script>literal</script>'] },
              secret: 'LEAK',
            },
            {
              _id: 'b',
              _source: { id: 'b', title: 'Bad URL', url: 'javascript:alert(1)' },
              highlight: { content: ['drop'] },
            },
            {
              _id: 'bad id',
              _source: { id: 'bad id', title: 'Bad id', url: '/bad' },
              highlight: { content: ['drop'] },
            },
            {
              _id: 'c',
              _source: { id: 'c', title: 'Fallback', url: 'https://example.com/c' },
              highlight: { content: ['Fallback content '.repeat(40)] },
            },
            {
              _id: 'extra',
              _source: { id: 'extra', title: 'Over limit', url: '/extra' },
              highlight: { content: ['drop'] },
            },
          ],
        },
      };
    },
  });
  try {
    const adapter = openElasticsearch({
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
    assert.equal(call.path, '/docs_prod/_search');
    assert.equal(call.headers.authorization, 'ApiKey search-secret-key');
    assert.equal(call.body.size, 2);
    assert.equal(call.body.from, 1);
    assert.equal(call.body.track_total_hits, true);
    assert.deepEqual(call.body._source, ['id', 'title', 'url']);
    assert.equal(call.body.query.multi_match.query, query, 'HTML-looking query text is data, not DSL');
    assert.deepEqual(call.body.query.multi_match.fields, ['title^4', 'headings^2', 'content']);
    assert.equal(call.body.query.multi_match.type, 'best_fields');
    assert.equal('query_string' in call.body.query, false);
    assert.equal('filter' in call.body, false);
    assert.equal('sort' in call.body, false);
    assert.equal(call.body.highlight.pre_tags[0], '');
    assert.equal(call.body.highlight.post_tags[0], '');
    assert.equal(call.body.highlight.encoder, 'default');
    assert.deepEqual(call.body.highlight.fields.content, {
      fragment_size: 280,
      number_of_fragments: 1,
      no_match_size: 280,
    });
    assert.deepEqual(result, {
      query,
      limit: 2,
      offset: 1,
      total: 7,
      hits: [
        { id: 'a', title: '<img src=x onerror=alert(1)>', url: '/a', snippet: 'Use loaders with <script>literal</script>' },
        { id: 'c', title: 'Fallback', url: 'https://example.com/c', snippet: result.hits[1].snippet },
      ],
    });
    assert.ok(result.hits[1].snippet.endsWith('…'));
    assert.equal(JSON.stringify(result).includes('search-secret-key'), false);
    assert.equal(JSON.stringify(result).includes('index-secret-key'), false);
    assert.equal(JSON.stringify(result).includes('LEAK'), false);
    assert.equal(JSON.stringify(result).includes('FULL-SECRET'), false);
    assert.equal(JSON.stringify(result).includes('<em>'), false, 'snippets stay plain text');
    assert.equal(seen.size, 2);

    const custom = openElasticsearch({ host: mock.url, index: 'docs_prod', searchKey: 's-key', searchFields: ['content', 'title'] });
    await custom.query('loaders');
    assert.deepEqual(mock.calls.at(-1).body.query.multi_match.fields, ['content', 'title^4']);
  } finally {
    await mock.stop();
  }
});

test('Elasticsearch scope separation: searchKey never writes, indexKey never queries, apiKey/no-key fallbacks work', async () => {
  const mock = await startEsMock();
  try {
    const searchOnly = openElasticsearch({ host: mock.url, index: 'docs', searchKey: 's-key' });
    await assert.rejects(searchOnly.setup(), (err) => err instanceof SearchError && err.code === 'invalid_config');
    await assert.rejects(searchOnly.index([doc('a')]), (err) => err instanceof SearchError && err.code === 'invalid_config');
    await assert.rejects(searchOnly.delete(['a']), (err) => err instanceof SearchError && err.code === 'invalid_config');
    await assert.rejects(searchOnly.listIds(), (err) => err instanceof SearchError && err.code === 'invalid_config');
    assert.equal(mock.calls.length, 0, 'no request attempted with the wrong credential scope');
    await searchOnly.query('loaders');
    assert.equal(mock.calls.at(-1).headers.authorization, 'ApiKey s-key');

    const indexOnly = openElasticsearch({ host: mock.url, index: 'docs', indexKey: 'i-key' });
    await assert.rejects(indexOnly.query('loaders'), (err) => err instanceof SearchError && err.code === 'invalid_config');
    assert.equal(mock.calls.length, 1, 'no new request for rejected query');
    await indexOnly.setup();
    assert.equal(mock.calls.at(-1).method, 'GET');
    assert.equal(mock.calls.at(-1).headers.authorization, 'ApiKey i-key');

    const shared = openElasticsearch({ host: mock.url, index: 'docs', apiKey: 'shared-key' });
    await shared.query('loaders');
    assert.equal(mock.calls.at(-1).headers.authorization, 'ApiKey shared-key');
    await shared.index([doc('a')]);
    assert.equal(mock.calls.at(-1).headers.authorization, 'ApiKey shared-key');

    const local = openElasticsearch({ host: mock.url, index: 'docs' });
    await local.query('loaders');
    assert.equal(mock.calls.at(-1).headers.authorization, undefined);
    await local.index([doc('b')]);
    assert.equal(mock.calls.at(-1).headers.authorization, undefined);
  } finally {
    await mock.stop();
  }
});

test('Elasticsearch setup creates/reuses explicit mappings and rejects incompatible pre-existing indices without mutation', async () => {
  const mock = await startEsMock({ exists: false });
  try {
    const adapter = openElasticsearch({
      host: mock.url, index: 'docs', indexKey: 'i-key', numberOfShards: 3, numberOfReplicas: 0,
    });
    assert.deepEqual(await adapter.setup(), { index: 'docs' });
    assert.equal(mock.calls[0].method, 'GET');
    assert.equal(mock.calls[0].path, '/docs');
    const put = mock.calls.find((c) => c.method === 'PUT' && c.path === '/docs');
    assert.ok(put);
    assert.equal(put.query.get('wait_for_active_shards'), '1');
    assert.equal(put.headers.authorization, 'ApiKey i-key');
    assert.deepEqual(put.body.settings, { number_of_shards: 3, number_of_replicas: 0 });
    assert.equal(put.body.mappings.dynamic, false);
    assert.deepEqual(put.body.mappings.properties, {
      id: { type: 'keyword' },
      title: { type: 'text' },
      url: { type: 'keyword', index: false, doc_values: false },
      content: { type: 'text' },
      headings: { type: 'text' },
      anchors: { type: 'keyword', index: false, doc_values: false },
    });

    mock.calls.length = 0;
    await adapter.setup();
    assert.equal(mock.calls.some((c) => c.method === 'PUT'), false, 'second setup is idempotent');
    assert.equal(mock.calls.length, 1);
  } finally {
    await mock.stop();
  }

  // Concurrent setup race: GET misses, PUT already exists, fallback GET validates.
  let firstGet = true;
  const race = await startEsMock({
    exists: true,
    failRequests: ({ method, path: p }) => {
      if (method === 'GET' && p === '/docs' && firstGet) {
        firstGet = false;
        return Response.json({
          error: { type: 'index_not_found_exception', reason: 'no such index [docs]' },
          status: 404,
        }, { status: 404 });
      }
      return null;
    },
  });
  try {
    const adapter = openElasticsearch({ host: race.url, index: 'docs', indexKey: 'i-key' });
    assert.deepEqual(await adapter.setup(), { index: 'docs' });
    assert.ok(race.calls.some((c) => c.method === 'PUT' && c.path === '/docs'));
    assert.equal(race.calls.filter((c) => c.method === 'GET' && c.path === '/docs').length, 2);
  } finally {
    await race.stop();
  }

  const incompatible = [
    {
      mappings: { properties: DEFAULT_MAPPING.properties },
      pattern: /missing required field mapping "id"/,
      drop: 'id',
    },
    {
      mappings: DEFAULT_MAPPING,
      pattern: /missing required field mapping "content"/,
      drop: 'content',
    },
    {
      mappings: {
        ...DEFAULT_MAPPING,
        properties: { ...DEFAULT_MAPPING.properties, title: { type: 'keyword' } },
      },
      pattern: /title.*keyword.*expected "text"/,
    },
    {
      mappings: { dynamic: 'true' },
      pattern: /no explicit field mappings/,
    },
  ];
  for (const entry of incompatible) {
    let mappings = entry.mappings;
    if (entry.drop) {
      const properties = { ...mappings.properties };
      delete properties[entry.drop];
      mappings = { ...mappings, properties };
    }
    const existing = await startEsMock({
      exists: true,
      mappings,
      documents: [doc('keep')],
    });
    try {
      const adapter = openElasticsearch({ host: existing.url, index: 'docs', indexKey: 'i-key' });
      await assert.rejects(adapter.setup(), (err) => {
        assert.ok(err instanceof SearchError);
        assert.equal(err.code, 'invalid_index');
        assert.match(err.message, entry.pattern);
        return true;
      });
      assert.equal(existing.calls.some((c) => c.method !== 'GET'), false, 'incompatible setup must not mutate the index');
      assert.deepEqual([...existing.state.docs.keys()], ['keep'], 'existing content is preserved');
    } finally {
      await existing.stop();
    }
  }

  // Explicitly configured shard/replica settings must match an existing index.
  const mismatched = await startEsMock({ exists: true, settings: { number_of_shards: '1', number_of_replicas: '2' } });
  try {
    const adapter = openElasticsearch({
      host: mismatched.url, index: 'docs', indexKey: 'i-key', numberOfShards: 3, numberOfReplicas: 0,
    });
    await assert.rejects(adapter.setup(), (err) => err instanceof SearchError && err.code === 'invalid_index' && /number_of_shards/.test(err.message));
    assert.equal(mismatched.calls.some((c) => c.method !== 'GET'), false);
  } finally {
    await mismatched.stop();
  }
  const replicas = await startEsMock({ exists: true, settings: { number_of_shards: '1', number_of_replicas: '2' } });
  try {
    const adapter = openElasticsearch({ host: replicas.url, index: 'docs', indexKey: 'i-key', numberOfReplicas: 0 });
    await assert.rejects(adapter.setup(), (err) => err instanceof SearchError && err.code === 'invalid_index' && /number_of_replicas/.test(err.message));
  } finally {
    await replicas.stop();
  }
});

test('Elasticsearch bulk indexing batches, inspects every item on HTTP 200 and surfaces partial failures', async () => {
  let failOnce = true;
  const mock = await startEsMock({
    bulkPlan({ action, id }) {
      if (action === 'index' && id === 'doc-150' && failOnce) {
        failOnce = false;
        return {
          status: 400,
          result: 'failed',
          error: { type: 'mapper_parsing_exception', reason: 'failed to parse field [content]' },
        };
      }
      return null;
    },
  });
  try {
    const adapter = openElasticsearch({ host: mock.url, index: 'docs', indexKey: 'i-key' });
    const alias = openElasticsearch({ host: mock.url, index: 'docs', indexKey: 'i-key' });
    await alias.index([{ id: 'alias', title: 'Alias', url: '/alias', body: 'Body text' }]);
    const aliasBulk = mock.calls.at(-1);
    const aliasLines = aliasBulk.text.split('\n').filter(Boolean).map((line) => JSON.parse(line));
    assert.deepEqual(aliasLines[0], { index: { _id: 'alias' } });
    assert.equal(aliasLines[1].content, 'Body text');
    mock.state.docs.delete('alias');
    mock.calls.length = 0;

    const many = Array.from({ length: 205 }, (_, i) => doc(`doc-${i}`, `Doc ${i}`));
    await assert.rejects(adapter.index(many), (err) => {
      assert.ok(err instanceof SearchError);
      assert.equal(err.code, 'bulk_failed');
      assert.equal(err.status, 400);
      assert.equal(err.providerCode, 'mapper_parsing_exception');
      assert.match(err.message, /failed for 1 of 100 documents/);
      assert.match(err.message, /row 50/);
      assert.match(err.message, /id "doc-150"/);
      assert.match(err.message, /mapper_parsing_exception/);
      assert.match(err.message, /failed to parse field/);
      return true;
    });
    const bulks = mock.calls.filter((c) => c.method === 'POST' && c.path === '/docs/_bulk');
    assert.equal(bulks.length, 2, 'stops after the failed batch');
    assert.deepEqual(bulks.map((c) => c.text.split('\n').filter(Boolean).length / 2), [100, 100]);
    assert.equal(bulks.every((c) => c.query.get('refresh') === 'wait_for'), true);
    assert.equal(bulks.every((c) => c.headers.authorization === 'ApiKey i-key'), true);
    assert.equal(mock.state.docs.size, 199, 'successful items stay indexed; later batches are not sent');
    assert.equal(mock.state.docs.has('doc-150'), false);
    const firstAction = JSON.parse(bulks[0].text.split('\n')[0]);
    assert.deepEqual(firstAction, { index: { _id: 'doc-0' } });

    // A clean full run is repeatable and returns the indexed count.
    mock.calls.length = 0;
    const fresh = openElasticsearch({ host: mock.url, index: 'docs', indexKey: 'i-key', refresh: 'true' });
    const all = Array.from({ length: 205 }, (_, i) => doc(`clean-${i}`, `Clean ${i}`));
    assert.deepEqual(await fresh.index(all), { indexed: 205 });
    const cleanBulks = mock.calls.filter((c) => c.method === 'POST' && c.path === '/docs/_bulk');
    assert.deepEqual(cleanBulks.map((c) => c.text.split('\n').filter(Boolean).length / 2), [100, 100, 5]);
    assert.equal(cleanBulks.every((c) => c.query.get('refresh') === 'true'), true);
    assert.equal(mock.state.docs.size, 404);
    mock.calls.length = 0;
    assert.deepEqual(await fresh.index([]), { indexed: 0 });
    assert.equal(mock.calls.length, 0);
  } finally {
    await mock.stop();
  }

  for (const responseBody of [
    { errors: false, items: [{ index: { status: 201, _id: 'a' } }] },
    { errors: false, items: [null, null] },
    { errors: false, items: 'nope' },
  ]) {
    const bad = await startEsMock({
      failRequests: ({ method, path: p }) => {
        if (method === 'POST' && p === '/docs/_bulk') return Response.json(responseBody);
        return null;
      },
    });
    try {
      const adapter = openElasticsearch({ host: bad.url, index: 'docs', indexKey: 'i-key' });
      await assert.rejects(adapter.index([doc('a'), doc('b')]), (err) => err instanceof SearchError && err.code === 'invalid_response');
    } finally {
      await bad.stop();
    }
  }
});

test('Elasticsearch delete uses bulk actions and listIds pages search_after inventory completely and stably', async () => {
  const mock = await startEsMock();
  try {
    const adapter = openElasticsearch({ host: mock.url, index: 'docs', indexKey: 'i-key' });
    const ids = Array.from({ length: 501 }, (_, i) => `doc-${String(i).padStart(4, '0')}`);
    assert.deepEqual(await adapter.index(ids.map((id) => doc(id))), { indexed: 501 });
    mock.calls.length = 0;
    assert.deepEqual(await adapter.delete(ids), { deleted: 501 });
    const deletes = mock.calls.filter((c) => c.method === 'POST' && c.path === '/docs/_bulk');
    assert.deepEqual(deletes.map((c) => c.text.split('\n').filter(Boolean).length), [500, 1]);
    assert.equal(deletes.every((c) => c.query.get('refresh') === 'wait_for'), true);
    assert.equal(deletes.every((c) => c.headers.authorization === 'ApiKey i-key'), true);
    assert.deepEqual(JSON.parse(deletes[0].text.split('\n')[0]), { delete: { _id: 'doc-0000' } });
    assert.equal(mock.state.docs.size, 0);

    assert.deepEqual(await adapter.delete([]), { deleted: 0 });
    await adapter.index([doc('present'), doc('x')]);
    assert.deepEqual(await adapter.delete(['present', 'missing']), { deleted: 1 }, 'missing documents are successful no-ops and not counted');
    assert.deepEqual(await adapter.delete(['x', 'x']), { deleted: 1 }, 'duplicate ids are de-duplicated');
    assert.equal(mock.state.docs.size, 0);

    // Inventory >1000 docs: sorted pagination with search_after, bounded pages.
    mock.state.docs.clear();
    for (let i = 1004; i >= 0; i--) {
      const id = `id-${String(i).padStart(4, '0')}`;
      mock.state.docs.set(id, { id });
    }
    mock.calls.length = 0;
    const listed = await adapter.listIds();
    assert.equal(listed.length, 1005);
    assert.equal(listed[0], 'id-0000');
    assert.equal(listed.at(-1), 'id-1004');
    assert.deepEqual(listed, [...listed].sort());
    const inventoryCalls = mock.calls.filter((c) => c.method === 'POST' && c.path === '/docs/_search');
    assert.equal(inventoryCalls.length, 2);
    assert.equal(inventoryCalls[0].body.size, 1000);
    assert.deepEqual(inventoryCalls[0].body._source, ['id']);
    assert.deepEqual(inventoryCalls[0].body.sort, [{ id: { order: 'asc' } }]);
    assert.equal(inventoryCalls[0].body.track_total_hits, false);
    assert.equal('search_after' in inventoryCalls[0].body, false);
    assert.equal(inventoryCalls[1].body.size, 1000);
    assert.deepEqual(inventoryCalls[1].body.search_after, ['id-0999']);
    assert.equal(inventoryCalls.every((c) => c.headers.authorization === 'ApiKey i-key'), true);
    assert.deepEqual(await adapter.listIds(), listed, 'inventory is stable across reruns');
  } finally {
    await mock.stop();
  }

  // More than listedIds documents is rejected as too_many_documents.
  const tooMany = await startEsMock({
    exists: true,
    search(body) {
      const start = Array.isArray(body.search_after)
        ? Number(String(body.search_after[0]).split('-')[1]) + 1
        : 0;
      const hits = Array.from({ length: body.size }, (_, i) => ({
        _id: `id-${start + i}`,
        _source: { id: `id-${String(start + i).padStart(5, '0')}` },
      }));
      return { hits: { total: { value: 20_000, relation: 'eq' }, hits } };
    },
  });
  try {
    const adapter = openElasticsearch({ host: tooMany.url, index: 'docs', indexKey: 'i-key' });
    await assert.rejects(adapter.listIds(), (err) => err instanceof SearchError && err.code === 'too_many_documents');
  } finally {
    await tooMany.stop();
  }

  for (const custom of [
    (body) => ({
      hits: {
        total: { value: 2, relation: 'eq' },
        hits: [
          { _id: 'a', _source: { id: 'a' } },
          { _id: 'a', _source: { id: 'a' } },
        ],
      },
    }),
    (body) => ({
      hits: {
        total: { value: 1, relation: 'eq' },
        hits: [{ _id: 'bad id', _source: { id: 'bad id' } }],
      },
    }),
    (body) => ({ hits: 'nope' }),
  ]) {
    const bad = await startEsMock({ search: custom });
    try {
      const adapter = openElasticsearch({ host: bad.url, index: 'docs', indexKey: 'i-key' });
      await assert.rejects(adapter.listIds(), (err) => err instanceof SearchError && err.code === 'invalid_response');
    } finally {
      await bad.stop();
    }
  }

  const deleteFailure = await startEsMock({
    documents: [doc('ok'), doc('bad')],
    bulkPlan({ action, id }) {
      if (action === 'delete' && id === 'bad') {
        return { status: 403, result: 'failed', error: { type: 'security_exception', reason: 'denied' } };
      }
      return null;
    },
  });
  try {
    const adapter = openElasticsearch({ host: deleteFailure.url, index: 'docs', indexKey: 'i-key' });
    await assert.rejects(adapter.delete(['ok', 'bad']), (err) => {
      assert.ok(err instanceof SearchError);
      assert.equal(err.code, 'bulk_failed');
      assert.equal(err.status, 403);
      assert.equal(err.providerCode, 'security_exception');
      assert.match(err.message, /bulk deletion failed for 1 of 2/);
      assert.match(err.message, /id "bad"/);
      return true;
    });
  } finally {
    await deleteFailure.stop();
  }
});

test('Elasticsearch HTTP errors, invalid responses, search timeouts, network errors, timeouts and close are safe', async () => {
  const mock = await startEsMock({
    failRequests: ({ method, path: p, body }) => {
      if (method === 'POST' && p === '/docs/_search' && body?.query?.multi_match?.query === 'http-fail') {
        return Response.json({
          error: { type: 'internal_error', reason: 'boom from provider', root_cause: [] },
          status: 500,
        }, { status: 500 });
      }
      if (method === 'POST' && p === '/docs/_search' && body?.query?.multi_match?.query === 'bad-json') {
        return new Response('<html>not json</html>', { status: 200, headers: { 'content-type': 'text/html' } });
      }
      if (method === 'POST' && p === '/docs/_search' && body?.query?.multi_match?.query === 'bad-shape') {
        return Response.json({ hits: { total: { value: 0 }, hits: 'nope' } });
      }
      if (method === 'POST' && p === '/docs/_search' && body?.query?.multi_match?.query === 'timed-out') {
        return Response.json({ timed_out: true, _shards: { failed: 0 }, hits: { total: { value: 0 }, hits: [] } });
      }
      if (method === 'POST' && p === '/docs/_search' && body?.query?.multi_match?.query === 'shard-failed') {
        return Response.json({ timed_out: false, _shards: { failed: 1 }, hits: { total: { value: 0 }, hits: [] } });
      }
      if (method === 'POST' && p === '/docs/_bulk') {
        return Response.json({
          error: { type: 'cluster_block_exception', reason: 'blocked write' },
          status: 500,
        }, { status: 500 });
      }
      return null;
    },
  });
  try {
    const adapter = openElasticsearch({
      host: mock.url, index: 'docs', searchKey: 'very-secret-key', indexKey: 'very-secret-index-key', requestTimeoutMs: 200,
    });
    await assert.rejects(adapter.query('http-fail'), (err) => {
      assert.ok(err instanceof SearchError);
      assert.equal(err.code, 'http');
      assert.equal(err.status, 500);
      assert.equal(err.providerCode, 'internal_error');
      assert.equal(err.message.includes('very-secret-key'), false);
      assert.equal(err.message.includes('very-secret-index-key'), false);
      assert.equal(err.message.includes('boom from provider'), true);
      return true;
    });
    await assert.rejects(adapter.query('bad-json'), (err) => err instanceof SearchError && err.code === 'invalid_response');
    await assert.rejects(adapter.query('bad-shape'), (err) => err instanceof SearchError && err.code === 'invalid_response');
    await assert.rejects(adapter.query('timed-out'), (err) => err instanceof SearchError && err.code === 'search_timeout');
    await assert.rejects(adapter.query('shard-failed'), (err) => err instanceof SearchError && err.code === 'shard_failed');
    await assert.rejects(adapter.index([doc('a')]), (err) => err instanceof SearchError && err.code === 'http'
      && err.status === 500 && err.providerCode === 'cluster_block_exception'
      && err.message.includes('very-secret-index-key') === false);

    const dead = openElasticsearch({ host: 'http://127.0.0.1:1', index: 'docs', searchKey: 'very-secret-key', requestTimeoutMs: 200 });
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

  const slow = await startEsMock({ delayMs: 120 });
  try {
    const adapter = openElasticsearch({ host: slow.url, index: 'docs', searchKey: 's-key', requestTimeoutMs: 20 });
    await assert.rejects(adapter.query('loaders'), (err) => err instanceof SearchError && err.code === 'timeout');
  } finally {
    await slow.stop();
  }
});

test('Elasticsearch adapter has public package exports and TS declarations', () => {
  const pkgRoot = path.join(import.meta.dir, '..');
  assert.deepEqual(packageJson.exports['./framework/search/elasticsearch'], {
    types: './types/framework/search/elasticsearch.d.ts',
    default: './framework/search/elasticsearch.js',
  });
  assert.ok(existsSync(path.join(pkgRoot, packageJson.exports['./framework/search/elasticsearch'].types)));
  assert.ok(existsSync(path.join(pkgRoot, packageJson.exports['./framework/search/elasticsearch'].default)));
  assert.equal(
    import.meta.resolve('kiteframe/framework/search/elasticsearch'),
    new URL('framework/search/elasticsearch.js', `file://${pkgRoot}/`).href,
  );
  const types = readFileSync(path.join(pkgRoot, 'types/framework/search/elasticsearch.d.ts'), 'utf8');
  assert.match(types, /export interface ElasticsearchOptions/);
  assert.match(types, /export function openElasticsearch\(options: ElasticsearchOptions\): ElasticsearchSearchAdapter/);
  assert.match(types, /export class SearchError extends Error/);
});
