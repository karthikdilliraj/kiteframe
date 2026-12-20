// A small in-memory MongoDB client contract double for tests that cannot run a
// real mongod. It implements only the driver calls used by the Mongo adapter and
// its tests; it is not a MongoDB server and does not run document validators.

const clone = (value) => (value === undefined ? undefined : structuredClone(value));

function duplicateKeyError(message = 'E11000 duplicate key error') {
  const error = new Error(message);
  error.code = 11000;
  return error;
}

function codeError(code, message) {
  const error = new Error(message);
  error.code = code;
  return error;
}

function matches(doc, filter) {
  if (!filter || typeof filter !== 'object') return true;
  for (const [key, condition] of Object.entries(filter)) {
    if (key === '$or') {
      if (!condition.some((branch) => matches(doc, branch))) return false;
      continue;
    }
    if (key === '$and') {
      if (!condition.every((branch) => matches(doc, branch))) return false;
      continue;
    }
    const value = doc[key];
    if (condition && typeof condition === 'object' && !(condition instanceof Date)) {
      if ('$lte' in condition && !(value <= condition.$lte)) return false;
      if ('$lt' in condition && !(value < condition.$lt)) return false;
      if ('$in' in condition && !condition.$in.some((candidate) => candidate === value)) return false;
      if ('$ne' in condition && value === condition.$ne) return false;
      if ('$exists' in condition && (value !== undefined) !== condition.$exists) return false;
      if (Object.keys(condition).every((op) => op.startsWith('$'))) continue;
    }
    if (condition instanceof Date) {
      if (!(value instanceof Date) || value.getTime() !== condition.getTime()) return false;
    } else if (value !== condition) return false;
  }
  return true;
}

function applyUpdate(doc, update) {
  for (const [op, fields] of Object.entries(update)) {
    if (op !== '$set') throw new Error(`FakeMongo does not implement update operator ${op}`);
    for (const [key, value] of Object.entries(fields)) doc[key] = clone(value);
  }
}

function keySignature(key) {
  return JSON.stringify(Object.entries(key));
}

function uniqueKey(doc, key) {
  return JSON.stringify(Object.keys(key).map((field) => (doc[field] === undefined ? null : doc[field])));
}

function checkUnique(collection, candidate, skip = null) {
  for (const index of collection.indexes.values()) {
    if (index.unique !== true) continue;
    const key = uniqueKey(candidate, index.key);
    for (const doc of collection.docs) {
      if (doc === skip) continue;
      if (uniqueKey(doc, index.key) === key) {
        throw duplicateKeyError(`duplicate key for unique index ${index.name}`);
      }
    }
  }
}

class FakeCursor {
  constructor(items, sorter = null) {
    this.items = items;
    this.sorter = sorter;
  }
  sort(spec) {
    const entries = Object.entries(spec);
    this.items = [...this.items].sort((a, b) => {
      for (const [field, direction] of entries) {
        if (a[field] < b[field]) return -1 * direction;
        if (a[field] > b[field]) return 1 * direction;
      }
      return 0;
    });
    return this;
  }
  async toArray() {
    await Promise.resolve();
    return this.items.map(clone);
  }
}

class FakeCollection {
  constructor(db, name) {
    this.db = db;
    this.name = name;
    this.collection = db.collections.get(this.name);
  }

  require() {
    const collection = this.db.collections.get(this.name);
    if (!collection) throw codeError(26, `Namespace ${this.db.name}.${this.name} not found`);
    return collection;
  }

  ensure() {
    if (!this.db.collections.has(this.name)) {
      this.db.createInternal(this.name, {});
    }
    return this.db.collections.get(this.name);
  }

  listIndexes() {
    const collection = this.require();
    return new FakeCursor([...collection.indexes.values()]);
  }

  async createIndex(keys, options = {}) {
    await Promise.resolve();
    const collection = this.ensure();
    const name = options.name ?? `${Object.keys(keys).join('_')}_1`;
    const signature = keySignature(keys);
    for (const existing of collection.indexes.values()) {
      if (existing.name === name) {
        if (keySignature(existing.key) === signature
          && (existing.unique === true) === (options.unique === true)) {
          return name;
        }
        throw codeError(85, `Index name ${name} conflicts`);
      }
      if (existing.name !== '_id_' && keySignature(existing.key) === signature) {
        throw codeError(85, `Index key pattern already exists with different name`);
      }
    }
    const index = { v: 2, key: { ...keys }, name };
    if (options.unique === true) index.unique = true;
    collection.indexes.set(name, index);
    this.db.writes.push({ op: 'createIndex', collection: this.name, name, keys: { ...keys }, options: clone(options) });
    return name;
  }

  find(filter = {}) {
    const collection = this.require();
    return new FakeCursor(collection.docs.filter((doc) => matches(doc, filter)));
  }

  async findOne(filter = {}) {
    await Promise.resolve();
    const collection = this.require();
    const found = collection.docs.find((doc) => matches(doc, filter));
    return clone(found);
  }

  async insertOne(doc) {
    await Promise.resolve();
    const collection = this.ensure();
    const copy = clone(doc);
    if (!('_id' in copy)) copy._id = this.db.nextId++;
    if (collection.docs.some((existing) => existing._id === copy._id)) {
      throw duplicateKeyError(`duplicate _id ${copy._id}`);
    }
    checkUnique(collection, copy);
    collection.docs.push(copy);
    this.db.writes.push({ op: 'insertOne', collection: this.name, id: copy._id });
    return { acknowledged: true, insertedId: copy._id };
  }

  async updateOne(filter, update) {
    await Promise.resolve();
    const collection = this.ensure();
    const doc = collection.docs.find((candidate) => matches(candidate, filter));
    if (doc) {
      applyUpdate(doc, update);
      checkUnique(collection, doc, doc);
      this.db.writes.push({ op: 'updateOne', collection: this.name });
    }
    return { acknowledged: true, modifiedCount: doc ? 1 : 0 };
  }

  async updateMany(filter, update) {
    await Promise.resolve();
    const collection = this.ensure();
    let count = 0;
    for (const doc of collection.docs) {
      if (matches(doc, filter)) {
        applyUpdate(doc, update);
        count++;
      }
    }
    this.db.writes.push({ op: 'updateMany', collection: this.name, count });
    return { acknowledged: true, modifiedCount: count };
  }

  async deleteOne(filter) {
    await Promise.resolve();
    const collection = this.require();
    const index = collection.docs.findIndex((doc) => matches(doc, filter));
    if (index !== -1) collection.docs.splice(index, 1);
    this.db.writes.push({ op: 'deleteOne', collection: this.name });
    return { acknowledged: true, deletedCount: index === -1 ? 0 : 1 };
  }

  async findOneAndUpdate(filter, update, options = {}) {
    await Promise.resolve();
    const collection = this.ensure();
    const existing = collection.docs.find((candidate) => matches(candidate, filter));
    if (existing) {
      applyUpdate(existing, update);
      this.db.writes.push({ op: 'findOneAndUpdate', collection: this.name, update: true });
      return clone(existing);
    }
    if (!options.upsert) return null;
    for (const [key, value] of Object.entries(filter)) {
      if (!key.startsWith('$') && collection.docs.some((doc) => doc[key] === value)) {
        throw duplicateKeyError(`duplicate ${key}`);
      }
    }
    const inserted = {};
    for (const [key, value] of Object.entries(filter)) {
      if (!key.startsWith('$')) inserted[key] = clone(value);
    }
    applyUpdate(inserted, update);
    collection.docs.push(inserted);
    this.db.writes.push({ op: 'findOneAndUpdate', collection: this.name, upsert: true });
    return clone(inserted);
  }
}

class FakeDb {
  constructor(name) {
    this.databaseName = name;
    this.collections = new Map();
    this.writes = [];
    this.nextId = 1;
  }

  createInternal(name, options) {
    const collection = {
      name,
      type: 'collection',
      options: clone(options),
      indexes: new Map([['_id_', { v: 2, key: { _id: 1 }, name: '_id_' }]]),
      docs: [],
    };
    this.collections.set(name, collection);
    return collection;
  }

  async createCollection(name, options = {}) {
    await Promise.resolve();
    if (this.collections.has(name)) throw codeError(48, `Collection ${name} already exists`);
    this.createInternal(name, options);
    this.writes.push({ op: 'createCollection', collection: name, options: clone(options) });
    return { ok: 1 };
  }

  listCollections(filter = {}, options = {}) {
    const items = [...this.collections.values()]
      .filter((collection) => !filter?.name || collection.name === filter.name)
      .map((collection) => {
        const info = {
          name: collection.name,
          type: collection.type,
          options: clone(collection.options),
        };
        if (options.nameOnly) delete info.options;
        return info;
      });
    return new FakeCursor(items);
  }

  collection(name) {
    return new FakeCollection(this, name);
  }

  async command(command) {
    await Promise.resolve();
    if (command && typeof command.collMod === 'string') {
      const collection = this.collections.get(command.collMod);
      if (!collection) throw codeError(26, `ns not found: ${command.collMod}`);
      for (const key of ['validator', 'validationLevel', 'validationAction']) {
        if (Object.hasOwn(command, key)) collection.options[key] = clone(command[key]);
      }
      this.writes.push({ op: 'collMod', collection: command.collMod });
      return { ok: 1 };
    }
    if (command && command.ping === 1) return { ok: 1 };
    throw new Error(`FakeMongo does not implement command ${JSON.stringify(command)}`);
  }

  clearLog() {
    this.writes.length = 0;
  }

  snapshot(name) {
    const collection = this.collections.get(name);
    return collection ? clone({ options: collection.options, indexes: [...collection.indexes.values()], docs: collection.docs }) : null;
  }
}

export class FakeMongoClient {
  constructor() {
    this.dbs = new Map();
    this.closed = false;
    this.closeCalls = 0;
  }
  db(name) {
    if (!this.dbs.has(name)) this.dbs.set(name, new FakeDb(name));
    return this.dbs.get(name);
  }
  async close() {
    this.closeCalls++;
    this.closed = true;
  }
}
