import { test } from 'bun:test';
import assert from 'node:assert/strict';
import { mkdtempSync, readFileSync, rmSync } from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { openSQLite } from 'kiteframe/framework/database/sqlite';
import { openPostgres } from 'kiteframe/framework/database/postgres';
import { exportApp } from '../framework/export.js';
import { portableBaseline, portableTarget, sqliteMigrations } from './database-fixtures.js';

test('the shared portable schema and migration plan work unchanged on SQLite', () => {
  const db = openSQLite({ filename: ':memory:' });
  try {
    assert.equal(db.initialize(portableBaseline).state, 'ready');
    db.client.query(
      `INSERT INTO notes (slug, account_id, title, pinned, score, raw) VALUES (?, ?, ?, ?, ?, ?)`,
    ).run('first', 1, 'First', 0, 1.5, new Uint8Array([1, 2, 3]));
    const pending = db.status(portableTarget, sqliteMigrations);
    assert.equal(pending.state, 'pending');
    assert.deepEqual(pending.pending, ['001_add_summary', '002_fill_summary']);
    assert.equal(db.migrate(portableTarget, sqliteMigrations).state, 'ready');
    const row = db.client.query('SELECT title, summary, pinned FROM notes WHERE slug = ?').get('first');
    assert.deepEqual({ ...row }, { title: 'First', summary: 'imported', pinned: 0 });
  } finally {
    db.close();
  }
});

test('adapter configuration is validated before connecting and is separate from schema models', () => {
  assert.throws(() => openPostgres({}), /URL/);
  assert.throws(() => openPostgres({ url: 'mysql://localhost/db' }), /URL/);
  assert.throws(() => openPostgres({ url: 'postgres://localhost/db', schema: 'bad; DROP SCHEMA' }), /schema/);
  assert.throws(() => openPostgres({ url: 'postgres://localhost/db', schema: 'pg_catalog' }), /schema/);
  assert.throws(() => openPostgres({ url: 'postgres://localhost/db', schema: 'a'.repeat(64) }), /schema/);
});

test('static export renders the app without opening PostgreSQL or MongoDB connections', async () => {
  const dir = mkdtempSync(path.join(os.tmpdir(), 'kiteframe-db-export-'));
  try {
    const postgresUrl = import.meta.resolve('kiteframe/framework/database/postgres');
    const mongoUrl = import.meta.resolve('kiteframe/framework/database/mongo');
    await Bun.write(path.join(dir, 'pages/index.html'), '<p k-text="title"></p>');
    await Bun.write(path.join(dir, 'pages/index.loader.js'), `
      import { openPostgres } from ${JSON.stringify(postgresUrl)};
      import { openMongo } from ${JSON.stringify(mongoUrl)};
      const schema = { models: { notes: { fields: { slug: { type: 'text', primaryKey: true, required: true }, title: { type: 'text', required: true } } } } };
      // A server entry would open adapters from env configuration; the export
      // only imports schema/modules and never calls openPostgres/openMongo.
      const openFromEnv = () => openPostgres({ url: 'postgres://127.0.0.1:1/unreachable', schema: 'notes' });
      export const loader = ({ ctx }) => ({
        title: (ctx.db ? 'unexpected-db' : 'static:') + Object.keys(schema.models).join(',')
          + ':' + typeof openPostgres + ':' + typeof openMongo + ':' + typeof openFromEnv,
      });
    `);
    const report = await exportApp({ root: dir, out: 'dist' });
    assert.deepEqual(report.pages, ['index.html']);
    assert.deepEqual(report.skipped, []);
    const html = readFileSync(path.join(dir, 'dist/index.html'), 'utf8');
    assert.match(html, /static:notes:function:function:function/);
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});
