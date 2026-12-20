// MongoDB adapter contract tests use the in-memory FakeMongoClient in
// database-mongo-fake.js. These are simulated-driver contract tests, NOT real
// MongoDB integration tests. Real-server checks live in database-mongo-real.test.js.
import { test } from 'bun:test';
import assert from 'node:assert/strict';
import { mkdtempSync, rmSync } from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { openMongo } from 'kiteframe/framework/database/mongo';
import { database } from 'kiteframe/framework/plugins/database';
import { createRouter } from '../framework/router.js';
import { FakeMongoClient } from './database-mongo-fake.js';
import {
  portableBaseline, portableTarget, mongoTargetValidator, mongoMigrations,
} from './database-fixtures.js';

const accountProperties = {
  _id: { bsonType: ['int', 'long', 'double'], multipleOf: 1 },
  email: { bsonType: 'string' },
  name: { bsonType: 'string' },
  active: { bsonType: 'bool' },
  rating: { bsonType: ['double', 'int', 'long', 'null'] },
  avatar: { bsonType: ['binData', 'null'] },
};
const noteProperties = {
  _id: { bsonType: 'string' },
  account_id: { bsonType: ['int', 'long', 'double'], multipleOf: 1 },
  title: { bsonType: 'string' },
  pinned: { bsonType: 'bool' },
  score: { bsonType: ['double', 'int', 'long', 'null'] },
  raw: { bsonType: ['binData', 'null'] },
};
const targetNoteProperties = { ...noteProperties, summary: { bsonType: ['string', 'null'] } };

const targetValidator = mongoTargetValidator;

function makeAdapter(name = 'kite_test', options = {}) {
  const client = new FakeMongoClient();
  const adapter = openMongo({ client, database: name, ...options });
  return { client, adapter, db: client.db(name) };
}

const mongoPlan = mongoMigrations;

test('MongoDB maps the shared portable schema to validators, collections and indexes', async () => {
  const { adapter, db } = makeAdapter();
  assert.equal((await adapter.status(portableBaseline)).state, 'empty');
  assert.equal(db.writes.length, 0, 'status is read-only');
  assert.equal(db.collections.size, 0);

  assert.deepEqual(await adapter.initialize(portableBaseline), {
    state: 'ready', drift: [], historyError: null, applied: [], pending: [],
  });
  const accounts = db.snapshot('accounts');
  const notes = db.snapshot('notes');
  assert.deepEqual(accounts.options, {
    validator: {
      $jsonSchema: {
        bsonType: 'object',
        required: ['_id', 'email', 'name', 'active'],
        additionalProperties: false,
        properties: accountProperties,
      },
    },
    validationLevel: 'strict',
    validationAction: 'error',
  });
  assert.deepEqual(notes.options, {
    validator: {
      $jsonSchema: {
        bsonType: 'object',
        required: ['_id', 'account_id', 'title', 'pinned'],
        additionalProperties: false,
        properties: noteProperties,
      },
    },
    validationLevel: 'strict',
    validationAction: 'error',
  });
  assert.deepEqual([...accounts.indexes.values()].filter((index) => index.name !== '_id_'), [
    { v: 2, key: { email: 1 }, name: 'email_unique', unique: true },
    { v: 2, key: { active: 1, _id: 1 }, name: 'accounts_by_active' },
  ]);
  assert.deepEqual([...notes.indexes.values()].filter((index) => index.name !== '_id_'), [
    { v: 2, key: { pinned: 1, _id: 1 }, name: 'notes_by_pin' },
    { v: 2, key: { account_id: 1 }, name: 'notes_by_account' },
  ]);
  assert.ok(!('id' in notes.options.validator.$jsonSchema.properties), 'primary key is mapped to _id');
  assert.ok('_id' in accounts.options.validator.$jsonSchema.properties);

  // A primary key literally named _id also maps to _id; a different field may not.
  const literal = makeAdapter('literal_id');
  const literalSchema = {
    models: {
      things: {
        fields: {
          _id: { type: 'text', primaryKey: true, required: true },
          label: { type: 'text' },
        },
      },
    },
  };
  assert.equal((await literal.adapter.initialize(literalSchema)).state, 'ready');
  assert.deepEqual(
    Object.keys(literal.db.snapshot('things').options.validator.$jsonSchema.properties),
    ['_id', 'label'],
  );

  // Native insert/read via the exposed Db handle; null is allowed only for optional fields.
  await adapter.client.collection('accounts').insertOne({
    _id: 1, email: 'ada@example.test', name: 'Ada', active: true, rating: null, avatar: null,
  });
  await adapter.client.collection('notes').insertOne({
    _id: 'first', account_id: 1, title: 'First', pinned: false, score: null, raw: null,
  });
  const doc = await adapter.client.collection('accounts').findOne({ _id: 1 });
  assert.equal(doc.email, 'ada@example.test');
  await assert.rejects(
    adapter.client.collection('accounts').insertOne({
      _id: 2, email: 'ada@example.test', name: 'Dup', active: true,
    }),
    /duplicate/i,
  );
});

test('MongoDB rejects unsupported defaults, null-uniqueness and SQL-only shapes before any writes', async () => {
  const { adapter, db } = makeAdapter();
  const model = (fields, indexes = {}) => ({ models: { things: { fields, indexes } } });
  const pk = { type: 'integer', primaryKey: true, required: true };
  const cases = [
    ['null default', model({ id: pk, label: { type: 'text', default: null } })],
    ['text default', model({ id: pk, label: { type: 'text', default: 'x' } })],
    ['optional unique field', model({ id: pk, code: { type: 'text', unique: true } })],
    [
      'optional field in unique index',
      model({ id: pk, code: { type: 'text' } }, { by_code: { fields: ['code'], unique: true } }),
    ],
    ['non-primary _id field', model({ id: pk, _id: { type: 'text' } })],
    [
      'single primary-key index',
      model({ id: pk }, { by_id: { fields: ['id'] } }),
    ],
    [
      'duplicate key pattern',
      model({ id: pk, code: { type: 'text', unique: true } }, { by_code: { fields: ['code'] } }),
    ],
    ['reserved collection', { models: { _kiteframe_things: { fields: { id: pk } } } }],
    [
      'reserved index',
      model({ id: pk, code: { type: 'text' } }, { _kiteframe_code: { fields: ['code'] } }),
    ],
    ['reserved _id_ index name', model({ id: pk, code: { type: 'text' } }, { _id_: { fields: ['code'] } })],
    ['unsupported foreign key key', { models: { things: { fields: { id: pk }, references: {} } } }],
  ];
  for (const [label, schema] of cases) {
    await assert.rejects(adapter.initialize(schema), /MongoDB|schema/, label);
    assert.equal(db.writes.length, 0, `${label}: rejected before lock or DDL`);
    assert.equal(db.collections.size, 0, `${label}: no collections touched`);
  }
  assert.equal((await adapter.status(portableBaseline)).state, 'empty');

  assert.throws(
    () => openMongo({ client: {}, database: 'kite_test' }),
    /caller-supplied client/,
  );
  assert.throws(
    () => openMongo({ client: new FakeMongoClient(), database: 'bad/name' }),
    /database name/,
  );
  assert.throws(
    () => openMongo({ client: new FakeMongoClient(), database: 'kite_test', lockTimeout: -1 }),
    /lockTimeout/,
  );
  assert.throws(
    () => openMongo({ client: new FakeMongoClient(), database: 'kite_test', lockLease: 0 }),
    /lockLease/,
  );
  await assert.rejects(
    adapter.migrate(portableBaseline, [{ id: '001_bad', steps: [async () => {}] }]),
    /Initialize the baseline/,
  );
});

test('MongoDB status is read-only, scoped to its database, and reports drift without writes', async () => {
  const { adapter, client, db } = makeAdapter('scoped_db');
  await adapter.initialize(portableBaseline);
  await adapter.client.collection('notes').insertOne({
    _id: 'first', account_id: 1, title: 'Kept', pinned: false,
  });
  db.clearLog();

  const pending = await adapter.status(portableTarget, mongoPlan);
  assert.equal(pending.state, 'pending');
  assert.deepEqual(pending.pending, ['001_add_summary', '002_index_summary']);
  assert.deepEqual(pending.applied, []);
  assert.ok(pending.drift.includes('Definition differs for collection "notes"'));
  assert.ok(pending.drift.includes('Missing index "notes_by_summary" on collection "notes"'));
  assert.deepEqual(db.writes, [], 'pending status performs no writes');

  // Mutations inside the configured database are drift; another database is out of scope.
  await db.command({ collMod: 'accounts', validationLevel: 'moderate' });
  await db.createCollection('extra');
  await db.collection('notes').createIndex({ title: 1 }, { name: 'stray_title' });
  const other = client.db('unrelated_db');
  await other.createCollection('accounts');
  db.clearLog();

  const drift = await adapter.status(portableBaseline);
  assert.equal(drift.state, 'drift');
  assert.deepEqual([...drift.drift].sort(), [
    'Definition differs for collection "accounts"',
    'Unexpected collection "extra"',
    'Unexpected index "stray_title" on collection "notes"',
  ].sort());
  assert.deepEqual(db.writes, [], 'drift status performs no writes');
  await assert.rejects(adapter.initialize(portableBaseline), /Definition differs/);
  const kept = await db.collection('notes').findOne({ _id: 'first' });
  assert.equal(kept.title, 'Kept');
});

test('MongoDB initializes idempotently, preserves rows, and completes a partial initialization', async () => {
  const { adapter, db } = makeAdapter('init_resume');
  await adapter.initialize(portableBaseline);
  await adapter.client.collection('accounts').insertOne({
    _id: 5, email: 'kept@example.test', name: 'Kept', active: true,
  });
  const before = {
    accounts: db.snapshot('accounts'),
    notes: db.snapshot('notes'),
  };
  db.clearLog();
  assert.equal((await adapter.initialize(portableBaseline)).state, 'ready');
  assert.deepEqual(db.snapshot('accounts').docs, before.accounts.docs);
  assert.deepEqual(db.snapshot('notes').docs, before.notes.docs);
  assert.deepEqual(
    db.writes.filter((write) => !write.collection.startsWith('_kiteframe_')),
    [],
    'ready initialize makes no user-collection writes',
  );

  const partial = makeAdapter('partial_init');
  const originalCreate = partial.db.createCollection.bind(partial.db);
  let creates = 0;
  partial.db.createCollection = async (name, options) => {
    creates++;
    if (creates === 2) throw new Error('simulated connection drop during initialize');
    return originalCreate(name, options);
  };
  await assert.rejects(partial.adapter.initialize(portableBaseline), /simulated connection drop/);
  partial.db.createCollection = originalCreate;
  const status = await partial.adapter.status(portableBaseline);
  assert.equal(status.state, 'drift');
  assert.ok(status.drift.some((entry) => entry.startsWith('Missing collection')));
  assert.ok(status.drift.some((entry) => entry.startsWith('Missing index')));
  assert.equal((await partial.adapter.initialize(portableBaseline)).state, 'ready');
  assert.equal((await partial.adapter.status(portableBaseline)).state, 'ready');
});

test('MongoDB migrations validate the target before recording success and rerun idempotently', async () => {
  const { adapter, db } = makeAdapter('migrate_case');
  await assert.rejects(adapter.migrate(portableTarget, mongoPlan), /Initialize the baseline/);
  assert.equal((await adapter.status(portableBaseline)).state, 'empty');
  await adapter.initialize(portableBaseline);
  await adapter.client.collection('notes').insertOne({
    _id: 'first', account_id: 1, title: 'First', pinned: false,
  });
  await adapter.client.collection('notes').insertOne({
    _id: 'second', account_id: 1, title: 'Second', pinned: true,
  });
  db.clearLog();

  const pending = await adapter.status(portableTarget, mongoPlan);
  assert.equal(pending.state, 'pending');
  assert.deepEqual(db.writes, [], 'planning a Mongo migration is read-only');
  const result = await adapter.migrate(portableTarget, mongoPlan);
  assert.deepEqual(result, {
    state: 'ready', drift: [], historyError: null,
    applied: ['001_add_summary', '002_index_summary'], pending: [],
  });
  const docs = db.snapshot('notes').docs;
  assert.deepEqual(docs.map((doc) => [doc._id, doc.title, doc.summary]), [
    ['first', 'First', 'imported'],
    ['second', 'Second', 'imported'],
  ]);
  assert.equal(db.snapshot('notes').indexes.find((index) => index.name === 'notes_by_summary').key.summary, 1);
  assert.deepEqual(db.snapshot('_kiteframe_migrations').docs.map((doc) => [doc._id, doc.id, doc.state]), [
    [1, '001_add_summary', 'applied'],
    [2, '002_index_summary', 'applied'],
  ]);
  assert.deepEqual(db.snapshot('_kiteframe_locks').docs, [], 'lock released');

  const afterFirst = db.snapshot('notes');
  db.clearLog();
  assert.deepEqual(await adapter.migrate(portableTarget, mongoPlan), result);
  assert.deepEqual(db.snapshot('notes').docs, afterFirst.docs);
  assert.equal(
    db.writes.filter((write) => write.op === 'insertOne' || write.op === 'createIndex' || write.op === 'collMod').length,
    0,
    'rerunning the full plan skips recorded migrations',
  );

  const reversed = [...mongoPlan].reverse();
  const history = await adapter.status(portableTarget, reversed);
  assert.match(history.historyError, /order and IDs/);
  await assert.rejects(adapter.migrate(portableTarget, reversed), /order and IDs/);
});

test('MongoDB migration failures leave clear recovery state and resume with idempotent steps', async () => {
  // Target validation fails after steps ran: partial changes stay, nothing is marked applied.
  const { adapter, db } = makeAdapter('target_fail');
  await adapter.initialize(portableBaseline);
  await adapter.client.collection('notes').insertOne({
    _id: 'first', account_id: 1, title: 'First', pinned: false,
  });
  const incompletePlan = [
    {
      id: '001_add_summary',
      steps: [
        async (db) => {
          await db.command({
            collMod: 'notes',
            validator: targetValidator,
            validationLevel: 'strict',
            validationAction: 'error',
          });
          await db.collection('notes').updateMany(
            { summary: { $exists: false } },
            { $set: { summary: 'imported' } },
          );
        },
      ],
    },
    { id: '002_index_summary', steps: [async () => {}] },
  ];
  await assert.rejects(adapter.migrate(portableTarget, incompletePlan), /Missing index "notes_by_summary"/);
  assert.equal(
    (await db.collection('notes').findOne({ _id: 'first' })).summary,
    'imported',
    'MongoDB changes are not rolled back',
  );
  const partial = await adapter.status(portableTarget, incompletePlan);
  assert.equal(partial.state, 'drift');
  assert.match(partial.historyError, /incomplete/);
  assert.match(partial.historyError, /001_add_summary/);
  assert.deepEqual(partial.applied, []);
  assert.deepEqual(partial.pending, []);
  assert.ok(partial.drift.includes('Missing index "notes_by_summary" on collection "notes"'));
  assert.deepEqual(
    db.snapshot('_kiteframe_migrations').docs.map((doc) => [doc.id, doc.state]),
    [['001_add_summary', 'applying'], ['002_index_summary', 'applying']],
  );

  // Restarting the same ID with the missing step resumes from the first incomplete
  // migration; idempotent steps tolerate the partial changes and the target validates.
  const recoveredPlan = [
    incompletePlan[0],
    {
      id: '002_index_summary',
      steps: [async (db) => db.collection('notes').createIndex({ summary: 1 }, { name: 'notes_by_summary' })],
    },
  ];
  assert.deepEqual(await adapter.migrate(portableTarget, recoveredPlan), {
    state: 'ready', drift: [], historyError: null,
    applied: ['001_add_summary', '002_index_summary'], pending: [],
  });
  const recovered = await db.collection('notes').findOne({ _id: 'first' });
  assert.equal(recovered.summary, 'imported');

  // A step error mid-batch is recoverable with an explicit rerun of the same idempotent plan.
  const transient = makeAdapter('step_fail');
  await transient.adapter.initialize(portableBaseline);
  await transient.adapter.client.collection('notes').insertOne({
    _id: 'first', account_id: 1, title: 'First', pinned: false,
  });
  let failOnce = true;
  let firstStepRuns = 0;
  const flakyPlan = [
    {
      id: '001_add_summary',
      steps: [
        async (db) => {
          firstStepRuns++;
          await db.command({
            collMod: 'notes',
            validator: targetValidator,
            validationLevel: 'strict',
            validationAction: 'error',
          });
          await db.collection('notes').updateMany({}, { $set: { summary: 'imported' } });
        },
        async () => {
          if (failOnce) {
            failOnce = false;
            throw new Error('simulated step failure after partial write');
          }
        },
      ],
    },
    {
      id: '002_index_summary',
      steps: [async (db) => db.collection('notes').createIndex({ summary: 1 }, { name: 'notes_by_summary' })],
    },
  ];
  await assert.rejects(transient.adapter.migrate(portableTarget, flakyPlan), /simulated step failure/);
  const failed = await transient.adapter.status(portableTarget, flakyPlan);
  assert.equal(failed.state, 'drift');
  assert.match(failed.historyError, /MongoDB migration "001_add_summary" is incomplete/);
  assert.equal(
    (await transient.db.collection('notes').findOne({ _id: 'first' })).summary,
    'imported',
  );
  const rerun = await transient.adapter.migrate(portableTarget, flakyPlan);
  assert.equal(rerun.state, 'ready');
  assert.equal(firstStepRuns, 2, 'incomplete migration re-ran from its first step');
  assert.deepEqual(
    transient.db.snapshot('_kiteframe_migrations').docs.map((doc) => [doc._id, doc.state]),
    [[1, 'applied'], [2, 'applied']],
  );
});

test('concurrent MongoDB migrations serialize on the lease lock and the second rerun is a no-op', async () => {
  const client = new FakeMongoClient();
  const first = openMongo({ client, database: 'concurrent_db' });
  const second = openMongo({ client, database: 'concurrent_db' });
  const db = client.db('concurrent_db');
  await first.initialize(portableBaseline);
  await first.client.collection('notes').insertOne({
    _id: 'first', account_id: 1, title: 'First', pinned: false,
  });
  let stepRuns = 0;
  const plan = [
    {
      id: '001_add_summary',
      steps: [
        async (db) => {
          stepRuns++;
          await new Promise((resolve) => setTimeout(resolve, 20));
          await db.command({
            collMod: 'notes',
            validator: targetValidator,
            validationLevel: 'strict',
            validationAction: 'error',
          });
          await db.collection('notes').updateMany(
            { summary: { $exists: false } },
            { $set: { summary: 'imported' } },
          );
        },
      ],
    },
    {
      id: '002_index_summary',
      steps: [async (db) => db.collection('notes').createIndex({ summary: 1 }, { name: 'notes_by_summary' })],
    },
  ];
  const [a, b] = await Promise.all([
    first.migrate(portableTarget, plan),
    second.migrate(portableTarget, plan),
  ]);
  assert.equal(a.state, 'ready');
  assert.equal(b.state, 'ready');
  assert.equal(stepRuns, 1, 'the waiting adapter skipped already applied steps');
  assert.equal(db.snapshot('_kiteframe_migrations').docs.length, 2);
  assert.deepEqual(db.snapshot('_kiteframe_locks').docs, []);
  assert.equal((await db.collection('notes').findOne({ _id: 'first' })).summary, 'imported');
  await first.close();
  await second.close();
});

test('the database plugin exposes the native Db in async loaders/actions and leaves the caller client open', async () => {
  const { adapter, client, db } = makeAdapter('plugin_db');
  const location = mkdtempSync(path.join(os.tmpdir(), 'kiteframe-mongo-plugin-'));
  try {
    const pages = path.join(location, 'pages');
    await Bun.write(path.join(pages, 'index.html'), '<p k-text="title"></p><i k-text="native"></i>');
    await Bun.write(path.join(pages, 'index.loader.js'), `
      export const loader = async ({ ctx }) => {
        const docs = await ctx.db.collection('notes').find({ _id: 'first' }).toArray();
        return { title: docs[0].title, native: typeof ctx.db.collection === 'function' ? 'db' : 'missing' };
      };
    `);
    await Bun.write(path.join(pages, 'index.action.js'), `
      export const action = async ({ ctx, form }) => {
        await ctx.db.collection('notes').updateOne({ _id: 'first' }, { $set: { title: form.get('title') } });
        return '/';
      };
    `);
    await adapter.initialize(portableBaseline);
    await adapter.client.collection('notes').insertOne({
      _id: 'first', account_id: 1, title: 'Original', pinned: false,
    });
    const router = await createRouter({ root: location, plugins: [database(adapter)] });
    try {
      assert.match(
        await (await router.handle(new Request('http://kite.test/'))).text(),
        /<p>Original<\/p><i>db<\/i>/,
      );
      const posted = await router.handle(new Request('http://kite.test/', {
        method: 'POST',
        body: new URLSearchParams({ title: 'Updated' }),
      }));
      assert.equal(posted.status, 303);
      assert.match(await (await router.handle(new Request('http://kite.test/'))).text(), /<p>Updated<\/p>/);
    } finally {
      await router.close();
      await router.close();
      assert.equal(client.closed, false, 'adapter.close does not close the caller-owned client');
      assert.equal(client.closeCalls, 0);
      await assert.rejects(adapter.status(portableBaseline), /closed/);
      await assert.rejects(adapter.initialize(portableBaseline), /closed/);
      assert.equal((await db.collection('notes').findOne({ _id: 'first' })).title, 'Updated');
      await client.close();
      assert.equal(client.closed, true);
    }
  } finally {
    rmSync(location, { recursive: true, force: true });
  }
});
