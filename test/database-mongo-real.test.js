// Real MongoDB integration tests, run only when a disposable local MongoDB
// server and a caller-supplied driver module are configured, for example:
//   KITEFRAME_TEST_MONGODB_URI=mongodb://127.0.0.1:27017 \
//   KITEFRAME_TEST_MONGODB_MODULE=/path/to/node_modules/mongodb/lib/index.js \
//   bun test test/database-mongo-real.test.js
// They are skipped (not mocked) when the environment is absent.
import { test, beforeAll, afterAll } from 'bun:test';
import assert from 'node:assert/strict';
import path from 'node:path';
import { pathToFileURL } from 'node:url';
import { openMongo } from 'kiteframe/framework/database/mongo';
import {
  portableBaseline, portableTarget, mongoTargetValidator, mongoMigrations,
} from './database-fixtures.js';

const uri = process.env.KITEFRAME_TEST_MONGODB_URI;
const realTest = uri ? test : test.skip;
let MongoClient = null;
let client = null;

beforeAll(async () => {
  if (!uri) return;
  const requested = process.env.KITEFRAME_TEST_MONGODB_MODULE || 'mongodb';
  const specifier = path.isAbsolute(requested) ? pathToFileURL(requested).href : requested;
  const driver = await import(specifier);
  MongoClient = driver.MongoClient ?? driver.default?.MongoClient;
  client = new MongoClient(uri);
  await client.connect();
});

afterAll(async () => {
  if (client) await client.close();
  client = null;
});

let sequence = 0;
function databaseName(prefix) {
  sequence++;
  return `kite_real_${prefix}_${Date.now()}_${sequence}`;
}

async function withDatabase(prefix, work) {
  const database = databaseName(prefix);
  const adapter = openMongo({ client, database });
  try {
    return await work(adapter, client.db(database), database);
  } finally {
    await adapter.close();
    await client.db(database).dropDatabase();
  }
}

const incompletePlan = [
  {
    id: '001_add_summary',
    steps: [
      async (db) => {
        await db.command({
          collMod: 'notes',
          validator: mongoTargetValidator,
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

realTest('real MongoDB validates portable fields, nulls, uniqueness and preserves rows', async () => {
  await withDatabase('init', async (adapter, db) => {
    assert.deepEqual(await adapter.initialize(portableBaseline), {
      state: 'ready', drift: [], historyError: null, applied: [], pending: [],
    });
    assert.equal((await adapter.initialize(portableBaseline)).state, 'ready');

    await db.collection('accounts').insertOne({
      _id: 1,
      email: 'ada@example.test',
      name: 'Ada',
      active: true,
      rating: 2,
      avatar: new Uint8Array([1, 2, 3]),
    });
    await db.collection('accounts').insertOne({
      _id: 2,
      email: 'bob@example.test',
      name: 'Bob',
      active: false,
      rating: null,
      avatar: null,
    });
    // Optional non-unique fields may be null (or missing) on many documents.
    const bob = await db.collection('accounts').findOne({ _id: 2 });
    assert.equal(bob.rating, null);

    for (const [label, doc, pattern] of [
      ['missing required field', { _id: 3, email: 'c@example.test', name: 'C' }, /validation/i],
      ['null required field', { _id: 3, email: 'c@example.test', name: null, active: true }, /validation/i],
      ['extra field', { _id: 3, email: 'c@example.test', name: 'C', active: true, extra: 1 }, /validation/i],
      ['wrong boolean type', { _id: 3, email: 'c@example.test', name: 'C', active: 1 }, /validation/i],
      ['wrong integer type', { _id: 1.5, email: 'c@example.test', name: 'C', active: true }, /validation/i],
      ['fractional integer', { _id: 3, email: 'c@example.test', name: 'C', active: true, rating: 'bad' }, /validation/i],
      ['fractional account_id', { _id: 'bad', account_id: 1.5, title: 'Bad', pinned: false }, /validation/i],
    ]) {
      if (label === 'fractional account_id') {
        await assert.rejects(db.collection('notes').insertOne(doc), pattern, label);
      } else {
        await assert.rejects(db.collection('accounts').insertOne(doc), pattern, label);
      }
    }
    await assert.rejects(
      db.collection('accounts').insertOne({ _id: 3, email: 'ada@example.test', name: 'Dup', active: true }),
      (error) => error?.code === 11000,
    );
    await assert.rejects(
      db.collection('notes').insertOne({ _id: 123, account_id: 1, title: 'Wrong key type', pinned: false }),
      /validation/i,
      'a text primary key is mapped to a string _id',
    );
    await db.collection('notes').insertOne({ _id: 'first', account_id: 1, title: 'First', pinned: false });
    await db.collection('notes').insertOne({ _id: 'second', account_id: 1, title: 'Second', pinned: true, score: 1.5 });
    await assert.rejects(
      db.collection('notes').insertOne({ _id: 'third', account_id: 'one', title: 'Third', pinned: false }),
      /validation/i,
    );
    await assert.rejects(
      db.collection('notes').insertOne({ _id: 'fourth', account_id: 1, title: 'Fourth', pinned: false, summary: 3 }),
      /validation/i,
      'field added by the target schema is rejected before migration',
    );

    const before = await db.collection('notes').find({}).sort({ _id: 1 }).toArray();
    assert.equal((await adapter.initialize(portableBaseline)).state, 'ready');
    assert.deepEqual(await db.collection('notes').find({}).sort({ _id: 1 }).toArray(), before);
  });
});

realTest('real MongoDB status is read-only, scoped to its database, and reports drift', async () => {
  const freshName = databaseName('fresh_status');
  const fresh = openMongo({ client, database: freshName });
  try {
    assert.equal((await fresh.status(portableBaseline)).state, 'empty');
    assert.deepEqual(await client.db(freshName).listCollections({}).toArray(), [], 'status writes nothing');
  } finally {
    await fresh.close();
    await client.db(freshName).dropDatabase();
  }

  await withDatabase('drift', async (adapter, db) => {
    await adapter.initialize(portableBaseline);
    await db.collection('notes').insertOne({ _id: 'kept', account_id: 1, title: 'Kept', pinned: false });
    const pending = await adapter.status(portableTarget, mongoMigrations);
    assert.equal(pending.state, 'pending');
    assert.deepEqual(pending.pending, ['001_add_summary', '002_index_summary']);
    assert.ok(pending.drift.includes('Definition differs for collection "notes"'));
    assert.ok(pending.drift.includes('Missing index "notes_by_summary" on collection "notes"'));
    const names = (await db.listCollections({}).toArray()).map((info) => info.name);
    assert.ok(!names.includes('_kiteframe_migrations'), 'status does not create migration history');

    await db.command({ collMod: 'accounts', validationLevel: 'moderate' });
    await db.createCollection('extra');
    await db.collection('notes').createIndex({ title: 1 }, { name: 'stray_title' });
    const otherName = databaseName('other');
    await client.db(otherName).createCollection('accounts');
    try {
      const drift = await adapter.status(portableBaseline);
      assert.equal(drift.state, 'drift');
      assert.ok(drift.drift.includes('Definition differs for collection "accounts"'));
      assert.ok(drift.drift.includes('Unexpected collection "extra"'));
      assert.ok(drift.drift.includes('Unexpected index "stray_title" on collection "notes"'));
      await assert.rejects(adapter.initialize(portableBaseline), /Definition differs/);
      assert.equal((await db.collection('notes').findOne({ _id: 'kept' })).title, 'Kept');
    } finally {
      await client.db(otherName).dropDatabase();
    }
  });
});

realTest('real MongoDB migrations record success only after target validation and rerun idempotently', async () => {
  const database = databaseName('migrate');
  const adapter = openMongo({ client, database });
  try {
    await assert.rejects(adapter.migrate(portableTarget, mongoMigrations), /Initialize the baseline/);
    await adapter.initialize(portableBaseline);
    const db = adapter.client;
    await db.collection('notes').insertOne({ _id: 'first', account_id: 1, title: 'First', pinned: false });
    await db.collection('notes').insertOne({ _id: 'second', account_id: 1, title: 'Second', pinned: true });
    const result = await adapter.migrate(portableTarget, mongoMigrations);
    assert.deepEqual(result, {
      state: 'ready', drift: [], historyError: null,
      applied: ['001_add_summary', '002_index_summary'], pending: [],
    });
    const docs = await db.collection('notes').find({}).sort({ _id: 1 }).toArray();
    assert.deepEqual(docs.map((doc) => [doc._id, doc.summary]), [['first', 'imported'], ['second', 'imported']]);
    const history = await db.collection('_kiteframe_migrations').find({}).sort({ _id: 1 }).toArray();
    assert.deepEqual(history.map((doc) => [doc._id, doc.id, doc.state]), [
      [1, '001_add_summary', 'applied'],
      [2, '002_index_summary', 'applied'],
    ]);
    assert.deepEqual(await adapter.migrate(portableTarget, mongoMigrations), result);
    assert.equal(await db.collection('notes').countDocuments(), 2);
    assert.match(
      (await adapter.status(portableTarget, [...mongoMigrations].reverse())).historyError,
      /order and IDs/,
    );
    await assert.rejects(adapter.migrate(portableTarget, [...mongoMigrations].reverse()), /order and IDs/);
  } finally {
    await adapter.close();
    await client.db(database).dropDatabase();
  }
});

realTest('real MongoDB failed migrations keep clear recovery state and idempotent reruns recover', async () => {
  await withDatabase('failure', async (adapter, db) => {
    await adapter.initialize(portableBaseline);
    await db.collection('notes').insertOne({ _id: 'first', account_id: 1, title: 'First', pinned: false });
    await assert.rejects(adapter.migrate(portableTarget, incompletePlan), /Missing index "notes_by_summary"/);
    assert.equal((await db.collection('notes').findOne({ _id: 'first' })).summary, 'imported');
    const partial = await adapter.status(portableTarget, incompletePlan);
    assert.equal(partial.state, 'drift');
    assert.match(partial.historyError, /MongoDB migration "001_add_summary" is incomplete/);
    assert.deepEqual(partial.applied, []);
    assert.deepEqual(partial.pending, []);
    const history = await db.collection('_kiteframe_migrations').find({}).sort({ _id: 1 }).toArray();
    assert.deepEqual(history.map((doc) => doc.state), ['applying', 'applying']);
    const recovered = [
      incompletePlan[0],
      {
        id: '002_index_summary',
        steps: [async (db) => db.collection('notes').createIndex({ summary: 1 }, { name: 'notes_by_summary' })],
      },
    ];
    assert.equal((await adapter.migrate(portableTarget, recovered)).state, 'ready');
    assert.equal((await adapter.status(portableTarget, recovered)).state, 'ready');
    assert.equal((await db.collection('notes').findOne({ _id: 'first' })).summary, 'imported');
  });
});

realTest('real MongoDB concurrent migrations serialize across connections', async () => {
  const database = databaseName('concurrent');
  const otherClient = new MongoClient(uri);
  await otherClient.connect();
  const first = openMongo({ client, database });
  const second = openMongo({ client: otherClient, database });
  try {
    await first.initialize(portableBaseline);
    await first.client.collection('notes').insertOne({ _id: 'first', account_id: 1, title: 'First', pinned: false });
    let runs = 0;
    const plan = [
      {
        id: '001_add_summary',
        steps: [
          async (db) => {
            runs++;
            await new Promise((resolve) => setTimeout(resolve, 75));
            await db.command({
              collMod: 'notes',
              validator: mongoTargetValidator,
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
    assert.equal(runs, 1);
    assert.equal(await first.client.collection('_kiteframe_migrations').countDocuments(), 2);
    assert.equal((await first.client.collection('notes').findOne({ _id: 'first' })).summary, 'imported');
    const [lock] = await first.client.collection('_kiteframe_locks').find({}).toArray();
    assert.equal(lock, undefined, 'schema lock released');
  } finally {
    await first.close();
    await second.close();
    await otherClient.close();
    await client.db(database).dropDatabase();
  }
});
