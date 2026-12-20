import { test } from 'bun:test';
import assert from 'node:assert/strict';
import { mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { Database } from 'bun:sqlite';
import { openSQLite } from 'kiteframe/framework/database/sqlite';
import { database } from 'kiteframe/framework/plugins/database';
import { createRouter } from '../framework/router.js';
import { startDemo } from '../app/start.js';

const baseline = {
  models: {
    notes: {
      fields: {
        id: { type: 'integer', primaryKey: true, required: true },
        title: { type: 'text', required: true, default: "Ada's note" },
        pinned: { type: 'boolean', required: true, default: false },
        score: { type: 'real', default: 1.5 },
        raw: { type: 'blob', default: null },
      },
      indexes: { notes_by_pin: { fields: ['pinned', 'id'] } },
    },
  },
};
const target = structuredClone(baseline);
target.models.notes.fields.tag = { type: 'text' };
target.models.notes.indexes.notes_by_tag = { fields: ['tag'], unique: true };

const addTag = { id: '001_add_tag', statements: ['ALTER TABLE notes ADD COLUMN tag TEXT'] };
const tagExisting = {
  id: '002_tag_existing',
  statements: [
    { sql: 'UPDATE notes SET tag = ? WHERE id = ?', params: ["imported; Ada's", 1] },
    'CREATE UNIQUE INDEX notes_by_tag ON notes(tag)',
  ],
};
const plan = [addTag, tagExisting];

function temporaryDirectory() {
  const dir = mkdtempSync(path.join(os.tmpdir(), 'kite-db-'));
  return { dir, filename: path.join(dir, 'app.db'), remove: () => rmSync(dir, { recursive: true, force: true }) };
}

test('SQLite initializes once, creates declared indexes and applies literal defaults', () => {
  const db = openSQLite({ filename: ':memory:' });
  try {
    assert.equal(db.status(baseline).state, 'empty');
    assert.equal(db.client.query('SELECT COUNT(*) n FROM sqlite_schema').get().n, 0);
    assert.equal(db.initialize(baseline).state, 'ready');
    db.client.query('INSERT INTO notes DEFAULT VALUES').run();
    assert.equal(db.initialize(baseline).state, 'ready');
    assert.deepEqual(db.client.query('SELECT * FROM notes').get(), {
      id: 1, title: "Ada's note", pinned: 0, score: 1.5, raw: null,
    });
    assert.throws(() => db.client.query('INSERT INTO notes(pinned) VALUES (?)').run(2), /CHECK/);
    assert.deepEqual(db.client.query('PRAGMA index_info(notes_by_pin)').all().map((row) => row.name), ['pinned', 'id']);
  } finally {
    db.close();
  }
});

test('SQLite rejects invalid schema before DDL and reports incompatible existing definitions', () => {
  const db = openSQLite({ filename: ':memory:' });
  try {
    for (const invalid of [
      { models: { 'unsafe; DROP TABLE notes': baseline.models.notes } },
      { models: { sqlite_notes: baseline.models.notes } },
      { models: { notes: { ...baseline.models.notes, references: {} } } },
      { models: { notes: { fields: { id: { type: 'uuid', primaryKey: true } } } } },
      { models: { notes: { fields: { id: { type: 'integer', primaryKey: true } } } } },
      { models: { notes: { fields: { ...baseline.models.notes.fields, foo: { type: 'text', default: {} } } } } },
      { models: { notes: { ...baseline.models.notes, indexes: { idx: { fields: ['missing'] } } } } },
      { models: { notes: { ...baseline.models.notes, indexes: { NOTES: { fields: ['id'] } } } } },
    ]) assert.throws(() => db.initialize(invalid), /schema|SQLite table and index names/);
    assert.equal(db.status(baseline).state, 'empty');

    db.initialize(baseline);
    db.client.query('INSERT INTO notes DEFAULT VALUES').run();
    db.client.query('DROP INDEX notes_by_pin').run();
    db.client.query('CREATE INDEX notes_by_pin ON notes (pinned DESC, id)').run();
    db.client.query('CREATE TABLE unrelated (id INTEGER)').run();
    assert.deepEqual(db.status(baseline).drift, [
      'Definition differs for index "notes_by_pin"', 'Unexpected table "unrelated"',
    ]);
    assert.throws(() => db.initialize(baseline), /Definition differs/);
    assert.equal(db.client.query('SELECT title FROM notes').get().title, "Ada's note");
  } finally {
    db.close();
  }
});

test('SQLite plans without writing and records successful migrations in order', () => {
  const location = temporaryDirectory();
  const db = openSQLite(location);
  try {
    assert.throws(() => db.migrate(target, plan), /Initialize the baseline/);
    db.initialize(baseline);
    db.client.query('INSERT INTO notes DEFAULT VALUES').run();
    const reader = openSQLite({ filename: location.filename, readonly: true });
    try {
      const status = reader.status(target, plan);
      assert.equal(status.state, 'pending');
      assert.deepEqual(status.pending, plan.map(({ id }) => id));
      assert.equal(reader.client.query("SELECT name FROM sqlite_schema WHERE name = '_kiteframe_migrations'").get(), null);
    } finally {
      reader.close();
    }
    const result = db.migrate(target, plan);
    assert.deepEqual(result, { state: 'ready', drift: [], historyError: null, applied: plan.map(({ id }) => id), pending: [] });
    assert.equal(db.client.query('SELECT tag FROM notes').get().tag, "imported; Ada's");
    assert.deepEqual(db.migrate(target, plan), result);
    assert.match(db.status(target, [...plan].reverse()).historyError, /order and IDs/);
    assert.throws(() => db.migrate(target, [tagExisting]), /order and IDs/);
  } finally {
    db.close();
    location.remove();
  }
});

test('SQLite rolls back schema, data and migration tracking after any failure', () => {
  const db = openSQLite({ filename: ':memory:' });
  try {
    db.initialize(baseline);
    db.client.query('INSERT INTO notes DEFAULT VALUES').run();
    assert.throws(() => db.migrate(target, [addTag, {
      id: '002_failure',
      statements: ["UPDATE notes SET title = 'overwritten'", 'INSERT INTO missing VALUES (1)'],
    }]), /no such table/);
    assert.equal(db.status(baseline).state, 'ready');
    assert.equal(db.client.query('SELECT title FROM notes').get().title, "Ada's note");
    assert.equal(db.client.query("SELECT name FROM sqlite_schema WHERE name = '_kiteframe_migrations'").get(), null);

    assert.throws(() => db.migrate(target, [addTag]), /Missing index/);
    assert.equal(db.status(baseline).state, 'ready');
    assert.throws(() => db.migrate(target, [{ id: '001', statements: ['ALTER TABLE notes ADD tag TEXT; COMMIT'] }]), /one DDL/);
    assert.equal(db.migrate(target, plan).state, 'ready');
  } finally {
    db.close();
  }
});

test('concurrent SQLite initializers and migrations serialize across Bun processes', async () => {
  const location = temporaryDirectory();
  const source = `
    import { openSQLite } from ${JSON.stringify(import.meta.resolve('kiteframe/framework/database/sqlite'))};
    const db = openSQLite({ filename: ${JSON.stringify(location.filename)} });
    try {
      if (process.argv[2] === 'init') db.initialize(${JSON.stringify(baseline)});
      else db.migrate(${JSON.stringify(target)}, ${JSON.stringify(plan)});
    } finally { db.close(); }
  `;
  const worker = path.join(location.dir, 'worker.js');
  writeFileSync(worker, source);
  async function runTogether(mode) {
    const workers = Array.from({ length: 4 }, () => Bun.spawn([process.execPath, worker, mode], { stderr: 'pipe' }));
    const results = await Promise.all(workers.map(async (child) => [await child.exited, await child.stderr.text()]));
    for (const [code, error] of results) assert.equal(code, 0, error);
  }
  try {
    await runTogether('init');
    const db = openSQLite(location);
    try {
      db.client.query('INSERT INTO notes DEFAULT VALUES').run();
      await runTogether('migrate');
      assert.equal(db.status(target, plan).state, 'ready');
      assert.equal(db.client.query('SELECT COUNT(*) n FROM _kiteframe_migrations').get().n, 2);
      assert.equal(db.client.query('SELECT COUNT(*) n FROM notes').get().n, 1);
    } finally {
      db.close();
    }
  } finally {
    location.remove();
  }
});

test('database plugin exposes one server-side client and preserves page cache keys', async () => {
  const location = temporaryDirectory();
  const pages = path.join(location.dir, 'pages');
  await Bun.write(path.join(pages, 'index.html'), '<p k-text="title"></p>');
  await Bun.write(path.join(pages, 'index.page.js'), 'export default { cache: 60, layout: false };');
  await Bun.write(path.join(pages, 'index.loader.js'), `
    export const loader = ({ ctx }) => ({
      title: ctx.db.query('SELECT title FROM notes').get().title + '/' + Object.keys(ctx).join(','),
    });
  `);
  const adapter = openSQLite(location);
  adapter.initialize(baseline);
  adapter.client.query('INSERT INTO notes(title) VALUES (?)').run('Original');
  const keys = [];
  const values = new Map();
  const router = await createRouter({
    root: location.dir,
    plugins: [database(adapter)],
    middleware: [() => ({ themeChoice: 'sample' })],
    cacheStore: {
      get(key) { keys.push(key); return values.get(key); },
      set(key, value) { values.set(key, value); },
    },
  });
  try {
    const request = () => router.handle(new Request('http://kite.test/'));
    assert.match(await (await request()).text(), /Original\/themeChoice/);
    adapter.client.query('UPDATE notes SET title = ?').run('Changed');
    assert.match(await (await request()).text(), /Original\/themeChoice/);
    assert.deepEqual(keys, ['/||themeChoice:"sample"', '/||themeChoice:"sample"']);
  } finally {
    await router.close();
    await router.close();
    assert.throws(() => adapter.client.query('SELECT 1').get(), /closed/i);
    location.remove();
  }
});

function oldDemoDatabase(filename) {
  const db = new Database(filename);
  try {
    db.run(`CREATE TABLE IF NOT EXISTS users (
      id INTEGER PRIMARY KEY,
      email TEXT UNIQUE NOT NULL,
      name TEXT NOT NULL,
      password_hash TEXT NOT NULL,
      role TEXT NOT NULL DEFAULT 'user'
    );`);
    db.run(`CREATE TABLE IF NOT EXISTS todos (
      id INTEGER PRIMARY KEY,
      user_id INTEGER NOT NULL,
      title TEXT NOT NULL,
      done INTEGER NOT NULL DEFAULT 0
    );`);
    const user = db.query('INSERT INTO users (id, email, name, password_hash) VALUES (?, ?, ?, ?)');
    const hash = Bun.password.hashSync('test-password');
    user.run(12, 'legacy-a@example.test', 'Legacy A', hash);
    user.run(34, 'legacy-b@example.test', 'Legacy B', hash);
    const todo = db.query('INSERT INTO todos (id, user_id, title) VALUES (?, ?, ?)');
    todo.run(56, 12, 'Original legacy todo A');
    todo.run(78, 34, 'Original legacy todo B');
    return db.query('SELECT name, sql FROM sqlite_schema ORDER BY name').all();
  } finally {
    db.close();
  }
}

async function login(server, email, password) {
  const result = await fetch(new URL('/login', server.url), {
    method: 'POST', body: new URLSearchParams({ email, password }), redirect: 'manual',
  });
  assert.equal(result.status, 303);
  const cookie = result.headers.get('set-cookie');
  assert.ok(cookie);
  return cookie.split(';', 1)[0];
}

test('the real todos SSR and actions preserve legacy rows, auth, CSRF and user isolation', async () => {
  const location = temporaryDirectory();
  const before = oldDemoDatabase(location.filename);
  let server;
  try {
    server = await startDemo({ ...location, port: 0, secret: 'temp-test-secret' });
    const url = new URL('/todos', server.url);
    const unauthenticated = await fetch(url, { redirect: 'manual' });
    assert.equal(unauthenticated.status, 303);
    assert.match(unauthenticated.headers.get('location'), /^\/login/);

    const ada = await login(server, 'legacy-a@example.test', 'test-password');
    const bob = await login(server, 'legacy-b@example.test', 'test-password');
    const get = (cookie) => fetch(url, { headers: { cookie } }).then((res) => res.text());
    const page = await get(ada);
    assert.match(page, /Original legacy todo A/);
    assert.doesNotMatch(page, /Original legacy todo B|temp-test-secret/);
    const csrf = page.match(/name="_csrf" value="([^"]+)"/)?.[1];
    assert.ok(csrf);
    const post = (fields) => fetch(url, {
      method: 'POST', headers: { cookie: ada }, body: new URLSearchParams(fields), redirect: 'manual',
    });
    assert.equal((await post({ intent: 'add', title: 'Blocked todo' })).status, 403);
    assert.equal((await post({ _csrf: csrf, intent: 'add', title: 'New Ada todo' })).status, 303);
    assert.equal((await post({ _csrf: csrf, intent: 'delete', id: '78' })).status, 303);
    const adaPage = await get(ada);
    assert.match(adaPage, /New Ada todo/);
    assert.doesNotMatch(adaPage, /Blocked todo/);
    const bobPage = await get(bob);
    assert.match(bobPage, /Original legacy todo B/);
    assert.doesNotMatch(bobPage, /New Ada todo/);

    const reader = new Database(location.filename, { readonly: true });
    try {
      assert.deepEqual(reader.query('SELECT name, sql FROM sqlite_schema ORDER BY name').all(), before);
      assert.deepEqual(reader.query('SELECT id FROM users ORDER BY id').all(), [{ id: 12 }, { id: 34 }]);
      assert.equal(reader.query('SELECT COUNT(*) n FROM todos').get().n, 3);
    } finally {
      reader.close();
    }
  } finally {
    await server?.stop();
    location.remove();
  }
});

test('the real demo seeds the fresh SQLite database once across server restarts', async () => {
  const location = temporaryDirectory();
  let server;
  try {
    for (let i = 0; i < 2; i++) {
      server = await startDemo({ ...location, port: 0, secret: 'temp-test-secret' });
      const cookie = await login(server, 'ada@kite.dev', 'kite123');
      const page = await fetch(new URL('/todos', server.url), { headers: { cookie } }).then((res) => res.text());
      assert.match(page, /Review the logged-out flow/);
      const reader = new Database(location.filename, { readonly: true });
      try {
        assert.equal(reader.query('SELECT COUNT(*) n FROM users').get().n, 2);
        assert.equal(reader.query('SELECT COUNT(*) n FROM todos').get().n, 4);
      } finally {
        reader.close();
      }
      await server.stop();
      server = null;
    }
  } finally {
    await server?.stop();
    location.remove();
  }
});
