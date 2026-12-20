// Real PostgreSQL integration tests against a disposable local cluster.
// Skips only when PostgreSQL server binaries are unavailable; set
// KITEFRAME_PG_BIN to a PostgreSQL bin directory to run them explicitly.
import { test, beforeAll, afterAll } from 'bun:test';
import assert from 'node:assert/strict';
import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { createServer } from 'node:net';
import os from 'node:os';
import path from 'node:path';
import { spawnSync } from 'node:child_process';
import { SQL } from 'bun';
import { openPostgres } from 'kiteframe/framework/database/postgres';
import { database } from 'kiteframe/framework/plugins/database';
import { createRouter } from '../framework/router.js';
import { portableBaseline, portableTarget, postgresMigrations } from './database-fixtures.js';

function findPostgresBin() {
  const candidates = [
    process.env.KITEFRAME_PG_BIN,
    (() => {
      const probe = spawnSync('pg_config', ['--bindir'], { encoding: 'utf8' });
      return probe.status === 0 ? probe.stdout.trim() : null;
    })(),
    '/opt/homebrew/opt/postgresql@18/bin',
    '/opt/homebrew/opt/postgresql@17/bin',
    '/opt/homebrew/opt/postgresql@16/bin',
    '/usr/lib/postgresql/17/bin',
    '/usr/lib/postgresql/16/bin',
    '/opt/homebrew/bin',
    '/usr/local/bin',
  ].filter(Boolean);
  for (const dir of candidates) {
    if (
      ['initdb', 'pg_ctl', 'postgres'].every((name) => existsSync(path.join(dir, name)))
    ) return dir;
  }
  return null;
}

const pgBin = findPostgresBin();
const pgTest = pgBin ? test : test.skip;
let cluster = null;
let baseUrl = null;
let testUrl = null;
let admin = null;

function run(bin, args, options = {}) {
  const result = spawnSync(path.join(pgBin, bin), args, {
    encoding: 'utf8',
    env: { ...process.env, LC_ALL: 'C', ...options.env },
  });
  if (result.status !== 0) {
    throw new Error(`${bin} ${args.join(' ')} failed (${result.status}): ${result.stderr || result.stdout}`);
  }
  return result;
}

function freePort() {
  return new Promise((resolve, reject) => {
    const server = createServer();
    server.once('error', reject);
    server.listen(0, '127.0.0.1', () => {
      const { port } = server.address();
      server.close(() => resolve(port));
    });
  });
}

beforeAll(async () => {
  if (!pgBin) return;
  const dir = mkdtempSync(path.join(os.tmpdir(), 'kiteframe-pg-'));
  const dataDir = path.join(dir, 'data');
  const socketDir = path.join(dir, 'socket');
  const logFile = path.join(dir, 'postgres.log');
  mkdirSync(socketDir);
  try {
    run('initdb', ['-D', dataDir, '-A', 'trust', '-U', 'postgres', '--no-locale', '--encoding=UTF8']);
    const port = await freePort();
    try {
      run('pg_ctl', [
        '-D', dataDir, '-l', logFile, '-w',
        '-o', `-k ${socketDir} -h 127.0.0.1 -p ${port}`,
        'start',
      ]);
    } catch (error) {
      const log = existsSync(logFile) ? readFileSync(logFile, 'utf8') : '';
      throw new Error(`${error.message}\n${log}`);
    }
    cluster = { dir, dataDir, socketDir, port, logFile };
    baseUrl = `postgres://postgres@127.0.0.1:${port}`;
    admin = new SQL({ url: `${baseUrl}/postgres` });
    await admin.unsafe('CREATE DATABASE kiteframe_test');
    testUrl = `${baseUrl}/kiteframe_test`;
  } catch (error) {
    rmSync(dir, { recursive: true, force: true });
    cluster = null;
    throw error;
  }
});

afterAll(async () => {
  if (admin) await admin.close();
  admin = null;
  if (cluster) {
    try {
      run('pg_ctl', ['-D', cluster.dataDir, '-m', 'immediate', '-w', 'stop']);
    } finally {
      rmSync(cluster.dir, { recursive: true, force: true });
    }
  }
});

async function removeSchema(schema) {
  await admin.unsafe(`DROP SCHEMA IF EXISTS "${schema}" CASCADE`);
}

async function scalar(sql) {
  const rows = await sql;
  return rows[0];
}

const defaultsSchema = {
  models: {
    entries: {
      fields: {
        id: { type: 'integer', primaryKey: true, required: true },
        label: { type: 'text', required: true, default: "Ada's note" },
        approved: { type: 'boolean', required: true, default: false },
        weight: { type: 'real', default: -1.5 },
        note: { type: 'text', default: 'back\\slash' },
        blank: { type: 'text', default: '' },
        optional: { type: 'blob', default: null },
      },
      indexes: { entries_by_approved: { fields: ['approved', 'id'] } },
    },
  },
};

pgTest('PostgreSQL initializes once, maps native types/defaults/constraints and preserves rows', async () => {
  const schema = 'init_case';
  const adapter = openPostgres({ url: testUrl, schema });
  try {
    const before = await adapter.status(portableBaseline);
    assert.equal(before.state, 'empty');
    const absent = await scalar(adapter.client.unsafe(
      'SELECT to_regnamespace($1) AS ns, to_regclass($2) AS notes',
      [schema, `${schema}.notes`],
    ));
    assert.deepEqual(absent, { ns: null, notes: null }, 'status is read-only on an absent schema');

    assert.deepEqual(await adapter.initialize(portableBaseline), {
      state: 'ready', drift: [], historyError: null, applied: [], pending: [],
    });
    assert.deepEqual(await adapter.initialize(portableBaseline), {
      state: 'ready', drift: [], historyError: null, applied: [], pending: [],
    });
    const leaked = await scalar(adapter.client.unsafe(
      'SELECT to_regclass(\'public.notes\') AS public_notes, to_regclass($1) AS managed_notes',
      [`${schema}.notes`],
    ));
    assert.deepEqual(leaked, { public_notes: null, managed_notes: `${schema}.notes` });

    await adapter.client.unsafe(
      `INSERT INTO "${schema}"."accounts" ("id", "email", "name", "active", "rating", "avatar")
       VALUES ($1, $2, $3, $4, $5, decode('010203', 'hex'))`,
      [7, 'ada@example.test', 'Ada', true, 2.5],
    );
    await adapter.client.unsafe(
      `INSERT INTO "${schema}"."notes" ("slug", "account_id", "title", "pinned", "score", "raw")
       VALUES ($1, $2, $3, $4, $5, decode('aabb', 'hex'))`,
      ['first', 7, 'First', false, 1.25],
    );
    const account = await scalar(adapter.client.unsafe(
      `SELECT "id"::text AS id, "email", "active", "rating", encode("avatar", 'hex') AS avatar
       FROM "${schema}"."accounts" WHERE "email" = $1`,
      ['ada@example.test'],
    ));
    assert.deepEqual(account, {
      id: '7', email: 'ada@example.test', active: true, rating: 2.5, avatar: '010203',
    });
    await assert.rejects(
      adapter.client.unsafe(
        `INSERT INTO "${schema}"."accounts" ("id", "email", "name", "active") VALUES (8, $1, 'Dup', true)`,
        ['ada@example.test'],
      ),
      /duplicate key|unique/i,
    );
    await assert.rejects(
      adapter.client.unsafe(
        `INSERT INTO "${schema}"."accounts" ("id", "email", "name") VALUES (9, 'x@example.test', 'Missing')`,
      ),
      /null value|not-null/i,
    );
    await assert.rejects(
      adapter.client.unsafe(
        `INSERT INTO "${schema}"."accounts" ("id", "email", "name", "active") VALUES (10, 'y@example.test', 'Bad', 1)`,
      ),
      /boolean|type/i,
    );
    await assert.rejects(
      adapter.client.unsafe(
        `INSERT INTO "${schema}"."notes" ("slug", "account_id", "title", "pinned") VALUES ('first', 7, 'Dup', false)`,
      ),
      /duplicate key/i,
    );
    const indexes = await adapter.client.unsafe(
      `SELECT indexname FROM pg_indexes WHERE schemaname = $1 ORDER BY indexname`,
      [schema],
    );
    assert.deepEqual(indexes.map((row) => row.indexname), [
      'accounts_by_active', 'accounts_email_key', 'accounts_pkey', 'notes_by_account',
      'notes_by_pin', 'notes_pkey',
    ]);

    // Re-initializing an existing deployment must not rewrite data or indexes.
    assert.equal((await adapter.initialize(portableBaseline)).state, 'ready');
    assert.equal(
      (await scalar(adapter.client.unsafe(`SELECT "title" FROM "${schema}"."notes" WHERE "slug" = 'first'`))).title,
      'First',
    );
    await adapter.client.unsafe(`INSERT INTO "${schema}"."notes" ("slug", "account_id", "title", "pinned") VALUES ('second', 7, 'Second', true)`);
    assert.equal((await adapter.initialize(portableBaseline)).state, 'ready');
    assert.equal((await scalar(adapter.client.unsafe(`SELECT COUNT(*)::int AS n FROM "${schema}"."notes"`))).n, 2);

    const defaults = openPostgres({ url: testUrl, schema: 'defaults_case' });
    try {
      assert.equal((await defaults.initialize(defaultsSchema)).state, 'ready');
      const row = await scalar(defaults.client.unsafe(
        `INSERT INTO "defaults_case"."entries" DEFAULT VALUES
         RETURNING "id"::text AS id, "label", "approved", "weight", "note", "blank", "optional"`,
      ));
      assert.deepEqual(row, {
        id: '1', label: "Ada's note", approved: false, weight: -1.5,
        note: 'back\\slash', blank: '', optional: null,
      });
      assert.equal((await defaults.initialize(defaultsSchema)).state, 'ready');
      await assert.rejects(
        defaults.client.unsafe(`INSERT INTO "defaults_case"."entries" ("label", "approved") VALUES ('x', 1)`),
        /boolean|type/i,
      );
      // A changed default is schema drift and prevents initialize from adopting it.
      await defaults.client.unsafe(`ALTER TABLE "defaults_case"."entries" ALTER COLUMN "label" SET DEFAULT 'different'`);
      const drift = await defaults.status(defaultsSchema);
      assert.equal(drift.state, 'drift');
      assert.ok(drift.drift.includes('Definition differs for table "entries"'));
      await assert.rejects(defaults.initialize(defaultsSchema), /Definition differs/);
    } finally {
      await defaults.close();
      await removeSchema('defaults_case');
    }
  } finally {
    await adapter.close();
    await removeSchema(schema);
  }
});

pgTest('PostgreSQL status is read-only, detects drift only in the managed schema, and initialize refuses drift', async () => {
  const schema = 'drift_case';
  const adapter = openPostgres({ url: testUrl, schema });
  try {
    await adapter.initialize(portableBaseline);
    await adapter.client.unsafe(
      `INSERT INTO "${schema}"."notes" ("slug", "account_id", "title", "pinned") VALUES ('kept', 1, 'Kept', false)`,
    );
    const pending = await adapter.status(portableTarget, postgresMigrations);
    assert.equal(pending.state, 'pending');
    assert.deepEqual(pending.pending, ['001_add_summary', '002_fill_summary']);
    assert.ok(pending.drift.includes('Definition differs for table "notes"'));
    assert.ok(pending.drift.includes('Missing index "notes_by_summary"'));
    const noHistory = await scalar(adapter.client.unsafe(
      'SELECT to_regclass($1) AS history',
      [`${schema}._kiteframe_migrations`],
    ));
    assert.equal(noHistory.history, null, 'status never creates the history table');

    await adapter.client.unsafe(`DROP INDEX "${schema}"."accounts_by_active"`);
    await adapter.client.unsafe(`CREATE INDEX "accounts_by_active" ON "${schema}"."accounts" ("active" DESC, "id")`);
    await adapter.client.unsafe(`ALTER TABLE "${schema}"."accounts" ALTER COLUMN "name" DROP NOT NULL`);
    await adapter.client.unsafe(`CREATE TABLE "${schema}"."intruder" ("id" INTEGER)`);
    await adapter.client.unsafe('CREATE SCHEMA IF NOT EXISTS outside_schema');
    await adapter.client.unsafe('CREATE TABLE outside_schema."accounts" ("id" INTEGER)');
    await adapter.client.unsafe('CREATE TABLE public."outside_table" ("id" INTEGER)');

    const drift = await adapter.status(portableBaseline);
    assert.equal(drift.state, 'drift');
    assert.deepEqual([...drift.drift].sort(), [
      'Definition differs for index "accounts_by_active"',
      'Definition differs for table "accounts"',
      'Unexpected table "intruder"',
    ].sort());
    await assert.rejects(adapter.initialize(portableBaseline), /Definition differs/);
    const kept = await scalar(adapter.client.unsafe(
      `SELECT "title" FROM "${schema}"."notes" WHERE "slug" = 'kept'`,
    ));
    assert.equal(kept.title, 'Kept', 'failed initialize leaves existing rows alone');

    // An unrelated index inside the managed schema is unexpected drift.
    await adapter.client.unsafe(`CREATE INDEX "stray_idx" ON "${schema}"."notes" ("title")`);
    const stray = await adapter.status(portableBaseline);
    assert.ok(stray.drift.includes('Unexpected index "stray_idx"'));
  } finally {
    await adapter.close();
    await removeSchema(schema);
    await admin.unsafe('DROP SCHEMA IF EXISTS outside_schema CASCADE');
    await admin.unsafe('DROP TABLE IF EXISTS public."outside_table"');
  }
});

pgTest('PostgreSQL migrations are explicit, idempotent, transactional and validate the target', async () => {
  const schema = 'mig_case';
  const adapter = openPostgres({ url: testUrl, schema });
  try {
    assert.equal((await adapter.status(portableTarget, postgresMigrations)).state, 'empty');
    await assert.rejects(adapter.migrate(portableTarget, postgresMigrations), /Initialize the baseline/);
    assert.equal((await adapter.status(portableBaseline)).state, 'empty');
    await adapter.initialize(portableBaseline);
    await adapter.client.unsafe(
      `INSERT INTO "${schema}"."notes" ("slug", "account_id", "title", "pinned") VALUES ('first', 3, 'First', false)`,
    );

    const planned = await adapter.status(portableTarget, postgresMigrations);
    assert.equal(planned.state, 'pending');
    assert.deepEqual(planned.pending, ['001_add_summary', '002_fill_summary']);
    assert.deepEqual(planned.applied, []);
    assert.equal(
      (await scalar(adapter.client.unsafe('SELECT to_regclass($1) AS history', [`${schema}._kiteframe_migrations`]))).history,
      null,
    );

    const result = await adapter.migrate(portableTarget, postgresMigrations);
    assert.deepEqual(result, {
      state: 'ready', drift: [], historyError: null,
      applied: ['001_add_summary', '002_fill_summary'], pending: [],
    });
    const migrated = await scalar(adapter.client.unsafe(
      `SELECT "summary", "title" FROM "${schema}"."notes" WHERE "slug" = 'first'`,
    ));
    assert.deepEqual(migrated, { summary: 'imported', title: 'First' });
    assert.deepEqual(await adapter.migrate(portableTarget, postgresMigrations), result);
    assert.equal(
      (await scalar(adapter.client.unsafe(`SELECT COUNT(*)::int AS n FROM "${schema}"."_kiteframe_migrations"`))).n,
      2,
    );
    await assert.rejects(
      adapter.status(portableTarget, [...postgresMigrations].reverse()).then((status) => {
        assert.match(status.historyError, /order and IDs/);
        return adapter.migrate(portableTarget, [...postgresMigrations].reverse());
      }),
      /order and IDs/,
    );
  } finally {
    await adapter.close();
    await removeSchema(schema);
  }

  const failSchema = 'fail_case';
  const failing = openPostgres({ url: testUrl, schema: failSchema });
  try {
    await failing.initialize(portableBaseline);
    await failing.client.unsafe(
      `INSERT INTO "${failSchema}"."notes" ("slug", "account_id", "title", "pinned") VALUES ('first', 3, 'First', false)`,
    );
    await assert.rejects(
      failing.migrate(portableTarget, [
        postgresMigrations[0],
        {
          id: '002_fill_summary',
          statements: [
            { sql: "UPDATE notes SET title = 'overwritten' WHERE slug = $1", params: ['first'] },
            'INSERT INTO missing_table ("id") VALUES (1)',
          ],
        },
      ]),
      /missing_table/,
    );
    assert.deepEqual(await failing.status(portableBaseline), {
      state: 'ready', drift: [], historyError: null, applied: [], pending: [],
    });
    assert.equal(
      (await scalar(failing.client.unsafe(`SELECT "title" FROM "${failSchema}"."notes" WHERE "slug" = 'first'`))).title,
      'First',
    );
    assert.equal(
      (await scalar(failing.client.unsafe('SELECT to_regclass($1) AS history', [`${failSchema}._kiteframe_migrations`]))).history,
      null,
      'failed migration rolls back history table creation too',
    );

    // Statements can succeed yet the requested target is not met; nothing commits.
    await assert.rejects(
      failing.migrate(portableTarget, [postgresMigrations[0]]),
      /Missing index "notes_by_summary"/,
    );
    assert.deepEqual(await failing.status(portableBaseline), {
      state: 'ready', drift: [], historyError: null, applied: [], pending: [],
    });
    assert.equal(
      (await scalar(failing.client.unsafe(
        `SELECT COUNT(*)::int AS n FROM information_schema.columns
         WHERE table_schema = $1 AND table_name = 'notes' AND column_name = 'summary'`,
        [failSchema],
      ))).n,
      0,
    );

    for (const statement of [
      'ALTER TABLE notes ADD COLUMN summary TEXT; COMMIT',
      'BEGIN',
      'CREATE INDEX CONCURRENTLY notes_by_summary ON notes(summary)',
    ]) {
      await assert.rejects(
        failing.migrate(portableTarget, [{ id: '001_add_summary', statements: [statement] }]),
        /one transactional DDL/,
      );
    }
    assert.equal((await failing.migrate(portableTarget, postgresMigrations)).state, 'ready');
    const fixed = await scalar(failing.client.unsafe(
      `SELECT "summary", "title" FROM "${failSchema}"."notes" WHERE "slug" = 'first'`,
    ));
    assert.deepEqual(fixed, { summary: 'imported', title: 'First' });
  } finally {
    await failing.close();
    await removeSchema(failSchema);
  }
});

pgTest('concurrent PostgreSQL initializers and migrations serialize across processes', async () => {
  const schema = 'conc_case';
  const location = mkdtempSync(path.join(os.tmpdir(), 'kiteframe-pg-worker-'));
  const source = `
    import { openPostgres } from ${JSON.stringify(import.meta.resolve('kiteframe/framework/database/postgres'))};
    const adapter = openPostgres({ url: ${JSON.stringify(testUrl)}, schema: ${JSON.stringify(schema)} });
    try {
      if (process.argv[2] === 'init') await adapter.initialize(${JSON.stringify(portableBaseline)});
      else await adapter.migrate(${JSON.stringify(portableTarget)}, ${JSON.stringify(postgresMigrations)});
    } finally { await adapter.close(); }
  `;
  const worker = path.join(location, 'worker.js');
  writeFileSync(worker, source);
  async function runTogether(mode) {
    const workers = Array.from({ length: 4 }, () => Bun.spawn([process.execPath, worker, mode], {
      stdout: 'pipe', stderr: 'pipe',
    }));
    const results = await Promise.all(workers.map(async (child) => [
      await child.exited, await child.stderr.text(),
    ]));
    for (const [code, error] of results) assert.equal(code, 0, error);
  }
  const adapter = openPostgres({ url: testUrl, schema });
  try {
    await runTogether('init');
    assert.equal((await adapter.status(portableBaseline)).state, 'ready');
    await adapter.client.unsafe(
      `INSERT INTO "${schema}"."notes" ("slug", "account_id", "title", "pinned") VALUES ('first', 3, 'First', false)`,
    );
    await runTogether('migrate');
    assert.equal((await adapter.status(portableTarget, postgresMigrations)).state, 'ready');
    assert.equal(
      (await scalar(adapter.client.unsafe(`SELECT COUNT(*)::int AS n FROM "${schema}"."_kiteframe_migrations"`))).n,
      2,
    );
    assert.equal(
      (await scalar(adapter.client.unsafe(`SELECT COUNT(*)::int AS n FROM "${schema}"."notes"`))).n,
      1,
    );
    assert.equal(
      (await scalar(adapter.client.unsafe(`SELECT "summary" FROM "${schema}"."notes" WHERE "slug" = 'first'`))).summary,
      'imported',
    );
  } finally {
    await adapter.close();
    await removeSchema(schema);
    rmSync(location, { recursive: true, force: true });
  }
});

pgTest('the database plugin exposes Bun SQL in async loaders/actions and closes it with the router', async () => {
  const schema = 'plugin_case';
  const location = mkdtempSync(path.join(os.tmpdir(), 'kiteframe-pg-plugin-'));
  try {
    const pages = path.join(location, 'pages');
    await Bun.write(path.join(pages, 'index.html'), '<p k-text="title"></p><i k-text="native"></i>');
    await Bun.write(path.join(pages, 'index.loader.js'), `
      export const loader = async ({ ctx }) => {
        const rows = await ctx.db.unsafe('SELECT "title" FROM "${schema}"."notes" WHERE "slug" = $1', ['first']);
        return { title: rows[0].title, native: typeof ctx.db.unsafe === 'function' ? 'sql' : 'missing' };
      };
    `);
    await Bun.write(path.join(pages, 'index.action.js'), `
      export const action = async ({ ctx, form }) => {
        await ctx.db.unsafe('UPDATE "${schema}"."notes" SET "title" = $1 WHERE "slug" = $2', [form.get('title'), 'first']);
        return '/';
      };
    `);
    const adapter = openPostgres({ url: testUrl, schema });
    await adapter.initialize(portableBaseline);
    await adapter.client.unsafe(
      `INSERT INTO "${schema}"."notes" ("slug", "account_id", "title", "pinned") VALUES ('first', 3, 'Original', false)`,
    );
    const router = await createRouter({ root: location, plugins: [database(adapter)] });
    try {
      const first = await router.handle(new Request('http://kite.test/'));
      assert.match(await first.text(), /<p>Original<\/p><i>sql<\/i>/);
      const posted = await router.handle(new Request('http://kite.test/', {
        method: 'POST',
        body: new URLSearchParams({ title: 'Updated' }),
      }));
      assert.equal(posted.status, 303);
      assert.match(await (await router.handle(new Request('http://kite.test/'))).text(), /<p>Updated<\/p>/);
    } finally {
      await router.close();
      await router.close();
      await assert.rejects(adapter.client.unsafe('SELECT 1'), /closed/i);
      await assert.rejects(adapter.status(portableBaseline), /closed/);
    }
  } finally {
    const cleanup = new SQL({ url: testUrl });
    try {
      await cleanup.unsafe(`DROP SCHEMA IF EXISTS "${schema}" CASCADE`);
    } finally {
      await cleanup.close();
      rmSync(location, { recursive: true, force: true });
    }
  }
});
