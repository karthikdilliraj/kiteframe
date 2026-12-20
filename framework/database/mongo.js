import { randomUUID } from 'node:crypto';
import { normalizeSchema } from './schema.js';

const HISTORY = '_kiteframe_migrations';
const LOCKS = '_kiteframe_locks';
const LOCK_ID = 'schema';
const RESERVED = /^_kiteframe_/i;
const identifierPattern = /^[a-zA-Z_][a-zA-Z_0-9]*$/;
const databasePattern = /^[a-zA-Z0-9_-]+$/;

const sleep = (ms) => new Promise((resolve) => setTimeout(resolve, ms));

function canonical(value) {
  if (Array.isArray(value)) return value.map(canonical);
  if (value && typeof value === 'object') {
    return Object.fromEntries(Object.keys(value).sort().map((key) => [key, canonical(value[key])]));
  }
  return value;
}

const canonicalJson = (value) => JSON.stringify(canonical(value));

function checkObjectName(name, label) {
  if (RESERVED.test(name)) {
    throw new TypeError('MongoDB collection and index names cannot start with _kiteframe_');
  }
  if (label === 'index' && name === '_id_') {
    throw new TypeError('MongoDB index name _id_ is reserved for the primary key index');
  }
}

function bsonType(type, required) {
  let types;
  if (type === 'integer') types = ['int', 'long', 'double'];
  else if (type === 'real') types = ['double', 'int', 'long'];
  else if (type === 'text') types = ['string'];
  else if (type === 'boolean') types = ['bool'];
  else types = ['binData'];
  if (!required) types = [...types, 'null'];
  return types.length === 1 ? types[0] : types;
}

function mongoFieldName(field) {
  return field.primaryKey ? '_id' : field.name;
}

function collectionDefinition(model) {
  checkObjectName(model.name, 'collection');
  const properties = {};
  const required = [];
  const fieldNames = new Map();
  for (const field of model.fields) {
    if (Object.hasOwn(field, 'default')) {
      throw new TypeError(
        `MongoDB cannot preserve the default for field "${model.name}.${field.name}"; remove defaults from MongoDB models`,
      );
    }
    if (!field.primaryKey && field.name === '_id') {
      throw new TypeError(`MongoDB field "${model.name}._id" is reserved for the mapped primary key`);
    }
    const mapped = mongoFieldName(field);
    if (fieldNames.has(mapped)) {
      throw new TypeError(`MongoDB field mapping collision at "${model.name}.${mapped}"`);
    }
    fieldNames.set(mapped, field);
    const property = { bsonType: bsonType(field.type, field.required || field.primaryKey) };
    if (field.type === 'integer') property.multipleOf = 1;
    properties[mapped] = property;
    if (field.required || field.primaryKey) required.push(mapped);
  }

  const indexes = new Map();
  const keyPatterns = new Map();
  const addIndex = (name, fields, unique, implicit = false) => {
    const signature = JSON.stringify(fields);
    if (indexes.has(name)) {
      throw new TypeError(`MongoDB index name conflict in collection "${model.name}": ${name}`);
    }
    if (keyPatterns.has(signature)) {
      throw new TypeError(
        `MongoDB cannot create duplicate key pattern index "${name}" in collection "${model.name}"`,
      );
    }
    keyPatterns.set(signature, name);
    indexes.set(name, { name, fields: [...fields], unique, implicit });
  };

  for (const field of model.fields) {
    if (!field.unique) continue;
    if (!field.required) {
      throw new TypeError(
        `MongoDB cannot preserve multiple NULL values for optional unique field "${model.name}.${field.name}"`,
      );
    }
    addIndex(`${field.name}_unique`, [mongoFieldName(field)], true, true);
  }
  for (const index of model.indexes) {
    checkObjectName(index.name, 'index');
    if (index.unique) {
      for (const name of index.fields) {
        const field = model.fields.find((candidate) => candidate.name === name);
        if (!field.required && !field.primaryKey) {
          throw new TypeError(
            `MongoDB cannot preserve NULL-distinct uniqueness for optional field "${model.name}.${name}"`,
          );
        }
      }
    }
    const fields = index.fields.map((name) => {
      const field = model.fields.find((candidate) => candidate.name === name);
      return mongoFieldName(field);
    });
    if (fields.length === 1 && fields[0] === '_id') {
      throw new TypeError(`MongoDB already indexes "${model.name}._id" for the declared primary key index "${index.name}"`);
    }
    addIndex(index.name, fields, index.unique);
  }

  const validator = {
    $jsonSchema: {
      bsonType: 'object',
      required,
      additionalProperties: false,
      properties,
    },
  };
  return {
    name: model.name,
    fields: fieldNames,
    validator,
    indexes,
  };
}

function mongoDefinitions(schema) {
  const models = normalizeSchema(schema);
  const collections = new Map();
  for (const model of models) collections.set(model.name, collectionDefinition(model));
  return collections;
}

function keySpec(fields) {
  const spec = {};
  for (const field of fields) spec[field] = 1;
  return spec;
}

function collectionMatches(info, definition) {
  if (!info || info.type !== 'collection') return false;
  const options = info.options ?? {};
  for (const key of Object.keys(options)) {
    if (key !== 'validator' && key !== 'validationLevel' && key !== 'validationAction') return false;
  }
  if (canonicalJson(options.validator) !== canonicalJson(definition.validator)) return false;
  if ((options.validationLevel ?? 'strict') !== 'strict') return false;
  if ((options.validationAction ?? 'error') !== 'error') return false;
  return true;
}

function actualIndexSignature(collection, index) {
  const entries = Object.entries(index.key ?? {});
  const signature = {
    collection,
    unique: index.unique === true,
    key: entries,
  };
  const extra = {};
  if (entries.some(([, direction]) => direction !== 1)) extra.direction = true;
  if (index.partialFilterExpression !== undefined) extra.partial = true;
  if (index.expireAfterSeconds !== undefined) extra.ttl = true;
  if (index.sparse === true) extra.sparse = true;
  if (index.collation !== undefined) extra.collation = true;
  if (index.hidden === true) extra.hidden = true;
  if (index.wildcardProjection !== undefined) extra.wildcard = true;
  if (index.weights !== undefined) extra.text = true;
  if (index.storageEngine !== undefined) extra.storageEngine = true;
  if (Object.keys(extra).length) signature.extra = extra;
  return signature;
}

function expectedIndexSignature(collection, index) {
  return {
    collection,
    unique: index.unique === true,
    key: index.fields.map((field) => [field, 1]),
  };
}

async function readCollectionInfos(db) {
  const infos = await db.listCollections({}, { nameOnly: false }).toArray();
  const map = new Map();
  for (const info of infos) {
    if (info && typeof info.name === 'string') map.set(info.name, info);
  }
  return map;
}

async function readIndexes(db, collection) {
  const list = await db.collection(collection).listIndexes().toArray();
  return list;
}

async function readHistory(db, info, migrations) {
  if (!info) return { exists: false, historyError: null, applied: [], incomplete: null };
  if (info.type !== 'collection') {
    return {
      exists: true,
      historyError: 'Invalid MongoDB migration history collection',
      applied: [],
      incomplete: null,
    };
  }
  let docs;
  try {
    docs = await db.collection(HISTORY).find({}).sort({ _id: 1 }).toArray();
  } catch (error) {
    return {
      exists: true,
      historyError: `Invalid MongoDB migration history collection: ${error.message}`,
      applied: [],
      incomplete: null,
    };
  }
  const applied = [];
  const applying = [];
  let seenApplying = false;
  for (let i = 0; i < docs.length; i++) {
    const doc = docs[i];
    const expectedId = migrations[i]?.id;
    if (
      !doc
      || typeof doc !== 'object'
      || doc._id !== i + 1
      || typeof doc.id !== 'string'
      || (doc.state !== 'applied' && doc.state !== 'applying')
    ) {
      return {
        exists: true,
        historyError: 'Invalid MongoDB migration history collection',
        applied,
        incomplete: null,
      };
    }
    if (doc.id !== expectedId) {
      return {
        exists: true,
        historyError: 'MongoDB migration history does not match the configured order and IDs',
        applied,
        incomplete: null,
      };
    }
    if (doc.state === 'applying') {
      seenApplying = true;
      applying.push({ position: doc._id, id: doc.id });
    } else if (seenApplying) {
      return {
        exists: true,
        historyError: 'Invalid MongoDB migration history collection: applied record follows an incomplete migration',
        applied,
        incomplete: null,
      };
    } else {
      applied.push(doc.id);
    }
  }
  if (applying.length) {
    const first = applying[0];
    return {
      exists: true,
      historyError: `MongoDB migration "${first.id}" is incomplete; rerun migrate with idempotent steps after inspecting partial changes`,
      applied,
      incomplete: { position: first.position, id: first.id, applying },
    };
  }
  return { exists: true, historyError: null, applied, incomplete: null };
}

async function inspect(db, expected, migrations) {
  const infos = await readCollectionInfos(db);
  const history = await readHistory(db, infos.get(HISTORY), migrations);
  const actual = new Map();
  for (const [name, info] of infos) {
    if (name.startsWith('system.') || name.startsWith('_kiteframe_')) continue;
    actual.set(name, info);
  }

  const drift = [];
  for (const [name, definition] of expected) {
    const info = actual.get(name);
    if (!info) {
      drift.push(`Missing collection "${name}"`);
    } else if (!collectionMatches(info, definition)) {
      drift.push(`Definition differs for collection "${name}"`);
    }
  }
  for (const name of actual.keys()) {
    if (!expected.has(name)) drift.push(`Unexpected collection "${name}"`);
  }

  for (const [name, definition] of expected) {
    const info = actual.get(name);
    let indexList = [];
    if (info && info.type === 'collection') {
      indexList = await readIndexes(db, name);
    }
    const actualIndexes = new Map();
    for (const index of indexList) {
      if (index?.name === '_id_') continue;
      if (typeof index?.name === 'string') actualIndexes.set(index.name, index);
    }
    for (const [indexName, indexDefinition] of definition.indexes) {
      const index = actualIndexes.get(indexName);
      if (!index) {
        drift.push(`Missing index "${indexName}" on collection "${name}"`);
      } else if (
        canonicalJson(actualIndexSignature(name, index))
        !== canonicalJson(expectedIndexSignature(name, indexDefinition))
      ) {
        drift.push(`Definition differs for index "${indexName}" on collection "${name}"`);
      }
    }
    for (const indexName of actualIndexes.keys()) {
      if (!definition.indexes.has(indexName)) {
        drift.push(`Unexpected index "${indexName}" on collection "${name}"`);
      }
    }
  }

  const pending = history.historyError ? [] : migrations.slice(history.applied.length).map(({ id }) => id);
  const hasObjects = actual.size > 0 || history.exists;
  const state = !hasObjects
    ? 'empty'
    : history.historyError
      ? 'drift'
      : pending.length
        ? 'pending'
        : drift.length
          ? 'drift'
          : 'ready';
  return {
    state,
    drift,
    historyError: history.historyError,
    applied: history.applied,
    pending,
    _incomplete: history.incomplete,
  };
}

const publicReport = (report) => ({
  state: report.state,
  drift: report.drift,
  historyError: report.historyError,
  applied: report.applied,
  pending: report.pending,
});

function requireReady(report) {
  if (report.historyError || report.drift.length) {
    throw new Error([report.historyError, ...report.drift].filter(Boolean).join('; '));
  }
}

function isDuplicateKey(error) {
  return error?.code === 11000 || error?.code === 11001 || error?.code === 48;
}

async function acquireLock(db, { lockTimeout, lockLease }) {
  const locks = db.collection(LOCKS);
  const owner = randomUUID();
  const deadline = Date.now() + lockTimeout;
  while (true) {
    const now = new Date();
    let result;
    try {
      result = await locks.findOneAndUpdate(
        { _id: LOCK_ID, $or: [{ expiresAt: { $lte: now } }, { owner }] },
        { $set: { owner, expiresAt: new Date(now.getTime() + lockLease) } },
        { upsert: true, returnDocument: 'after' },
      );
    } catch (error) {
      if (!isDuplicateKey(error)) throw error;
    }
    const doc = result && typeof result === 'object' && result.value !== undefined ? result.value : result;
    if (doc?.owner === owner) {
      const heartbeat = setInterval(() => {
        locks.updateOne(
          { _id: LOCK_ID, owner },
          { $set: { expiresAt: new Date(Date.now() + lockLease) } },
        ).catch(() => {});
      }, Math.max(10, Math.floor(lockLease / 2)));
      heartbeat.unref?.();
      return {
        owner,
        async release() {
          clearInterval(heartbeat);
          try {
            await locks.deleteOne({ _id: LOCK_ID, owner });
          } catch { /* lease expires on its own */ }
        },
      };
    }
    if (Date.now() >= deadline) throw new Error('Timed out waiting for the MongoDB schema lock');
    await sleep(Math.min(25, Math.max(1, deadline - Date.now())));
  }
}

function prepareMigrations(migrations) {
  if (!Array.isArray(migrations)) throw new TypeError('MongoDB migrations must be an array');
  const seen = new Set();
  return Array.from(migrations, (migration) => {
    const { id, steps } = migration ?? {};
    if (typeof id !== 'string' || !/^[a-zA-Z0-9][a-zA-Z0-9_.-]*$/.test(id) || seen.has(id)) {
      throw new TypeError('MongoDB migrations require distinct nonempty IDs');
    }
    seen.add(id);
    if (!Array.isArray(steps) || !steps.length || steps.some((step) => typeof step !== 'function')) {
      throw new TypeError(`MongoDB migration ${id} requires a nonempty array of step functions`);
    }
    return { id, steps: [...steps] };
  });
}

function validateOptions(options) {
  if (!options || typeof options !== 'object' || Array.isArray(options)) {
    throw new TypeError('MongoDB requires connection options');
  }
  const { client, database, lockTimeout = 5000, lockLease = 30000 } = options;
  if (!client || typeof client.db !== 'function') {
    throw new TypeError('MongoDB requires a caller-supplied client with a db(name) method');
  }
  if (typeof database !== 'string' || !databasePattern.test(database) || database.length > 63) {
    throw new TypeError('MongoDB requires an explicit database name using letters, digits, _ or -');
  }
  if (!Number.isInteger(lockTimeout) || lockTimeout < 0 || lockTimeout > 2_147_483_647) {
    throw new TypeError('MongoDB lockTimeout must be a nonnegative 32-bit integer');
  }
  if (!Number.isInteger(lockLease) || lockLease <= 0 || lockLease > 2_147_483_647) {
    throw new TypeError('MongoDB lockLease must be a positive 32-bit integer');
  }
  const db = client.db(database);
  if (
    !db
    || typeof db.collection !== 'function'
    || typeof db.command !== 'function'
    || typeof db.listCollections !== 'function'
    || typeof db.createCollection !== 'function'
  ) {
    throw new TypeError('MongoDB client.db(database) did not return a usable database handle');
  }
  return { client, database, db, lockTimeout, lockLease };
}

export function openMongo(options = {}) {
  const { client, database, db, lockTimeout, lockLease } = validateOptions(options);
  const lockOptions = { lockTimeout, lockLease };
  let closed = false;
  let closing = null;

  function assertOpen() {
    if (closed) throw new Error('MongoDB adapter is closed');
  }

  async function withLock(work) {
    const lock = await acquireLock(db, lockOptions);
    try {
      return await work();
    } finally {
      await lock.release();
    }
  }

  return {
    // The native Db is scoped to the configured database. The caller retains
    // ownership of the MongoClient; adapter.close() does not close it.
    client: db,
    async status(schema, migrations = []) {
      assertOpen();
      const expected = mongoDefinitions(schema);
      const plan = prepareMigrations(migrations);
      return publicReport(await inspect(db, expected, plan));
    },
    async initialize(schema) {
      assertOpen();
      const expected = mongoDefinitions(schema);
      return withLock(async () => {
        const report = await inspect(db, expected, []);
        if (report.historyError) throw new Error(report.historyError);
        const blocking = report.drift.filter((entry) => !entry.startsWith('Missing '));
        if (blocking.length) throw new Error(blocking.join('; '));
        if (report.state === 'pending') throw new Error('MongoDB schema cannot be initialized with pending migrations');

        const infos = await readCollectionInfos(db);
        for (const [name, definition] of expected) {
          if (!infos.has(name)) {
            await db.createCollection(name, {
              validator: definition.validator,
              validationLevel: 'strict',
              validationAction: 'error',
            });
          }
        }
        const updated = await readCollectionInfos(db);
        for (const [name, definition] of expected) {
          const info = updated.get(name);
          if (!info || info.type !== 'collection') continue;
          const existing = await readIndexes(db, name);
          const names = new Set(existing.map((index) => index?.name));
          for (const index of definition.indexes.values()) {
            if (names.has(index.name)) continue;
            const options = { name: index.name };
            if (index.unique) options.unique = true;
            await db.collection(name).createIndex(keySpec(index.fields), options);
            names.add(index.name);
          }
        }
        const result = await inspect(db, expected, []);
        requireReady(result);
        if (result.state !== 'ready' || result.pending.length) {
          throw new Error('MongoDB schema initialization did not reach the target state');
        }
        return publicReport(result);
      });
    },
    async migrate(schema, migrations) {
      assertOpen();
      const expected = mongoDefinitions(schema);
      const plan = prepareMigrations(migrations);
      return withLock(async () => {
        const report = await inspect(db, expected, plan);
        if (report.historyError && !report._incomplete) throw new Error(report.historyError);
        if (report.state === 'empty') {
          throw new Error('Initialize the baseline schema before applying MongoDB migrations');
        }

        const start = report.applied.length;
        const pending = plan.slice(start);
        if (pending.length) {
          const infos = await readCollectionInfos(db);
          const historyInfo = infos.get(HISTORY);
          if (!historyInfo) {
            await db.createCollection(HISTORY);
          } else if (historyInfo.type !== 'collection') {
            throw new Error('Invalid MongoDB migration history collection');
          }
          const history = db.collection(HISTORY);
          const records = await history.find({}).sort({ _id: 1 }).toArray();
          const recorded = new Map(records.map((doc) => [doc._id, doc]));

          for (const [offset, migration] of pending.entries()) {
            const position = start + offset + 1;
            if (!recorded.has(position)) {
              await history.insertOne({ _id: position, id: migration.id, state: 'applying' });
            }
            for (const step of migration.steps) await step(db, client);
          }

          // MongoDB has no transactional DDL: target validation happens before
          // any record is marked applied, and failures leave applying markers
          // plus any partial native changes in place for explicit recovery.
          const target = await inspect(db, expected, plan);
          if (target.historyError && !target._incomplete) throw new Error(target.historyError);
          if (target.drift.length) throw new Error(target.drift.join('; '));

          await history.updateMany(
            { _id: { $in: pending.map((_, offset) => start + offset + 1) } },
            { $set: { state: 'applied' } },
          );
        }

        const result = await inspect(db, expected, plan);
        requireReady(result);
        if (result.pending.length) throw new Error('MongoDB migration history changed during migration');
        return publicReport(result);
      });
    },
    async close() {
      if (closed) return closing ?? undefined;
      closed = true;
      closing = Promise.resolve();
      return closing;
    },
  };
}
