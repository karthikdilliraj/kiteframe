// The portable schema contract. Adapters map this vocabulary to native DDL.
const types = new Set(['integer', 'real', 'text', 'boolean', 'blob']);
const identifierPattern = /^[a-zA-Z_][a-zA-Z_0-9]*$/;

function fail(path, reason) {
  throw new TypeError(`Invalid database schema at ${path}: ${reason}`);
}

function record(value, path, keys) {
  const proto = value && typeof value === 'object' ? Object.getPrototypeOf(value) : undefined;
  if (proto !== Object.prototype && proto !== null) fail(path, 'expected a plain object');
  for (const key of Reflect.ownKeys(value)) {
    if (typeof key !== 'string' || (keys && !keys.includes(key))) {
      fail(path, `unsupported property ${String(key)}`);
    }
  }
  return Object.entries(value);
}

function name(value, path, names) {
  if (typeof value !== 'string' || !identifierPattern.test(value)) {
    fail(path, 'expected an ASCII identifier');
  }
  const folded = value.toLowerCase();
  if (names.has(folded)) fail(path, `duplicate name ${value}`);
  names.add(folded);
}

function flag(value, key, path) {
  if (Object.hasOwn(value, key) && typeof value[key] !== 'boolean') {
    fail(`${path}.${key}`, 'expected a boolean');
  }
  return value[key] === true;
}

function checkDefault(type, value, required, path) {
  if (value === null && !required) return;
  const valid = {
    integer: () => Number.isSafeInteger(value),
    real: () => Number.isFinite(value),
    text: () => typeof value === 'string' && !value.includes('\0') && value.isWellFormed(),
    boolean: () => typeof value === 'boolean',
    blob: () => false,
  };
  if (!valid[type]()) fail(path, `expected a portable ${type} literal`);
}

export function normalizeSchema(schema) {
  record(schema, 'schema', ['models']);
  const modelEntries = record(schema.models, 'models');
  if (!modelEntries.length) fail('models', 'expected at least one model');
  const objectNames = new Set();
  for (const [model] of modelEntries) name(model, 'models', objectNames);

  return modelEntries.map(([model, definition]) => {
    const path = `models.${model}`;
    record(definition, path, ['fields', 'indexes']);
    const columnNames = new Set();
    const fields = record(definition.fields, `${path}.fields`).map(([column, field]) => {
      const fieldPath = `${path}.fields.${column}`;
      name(column, fieldPath, columnNames);
      record(field, fieldPath, ['type', 'required', 'primaryKey', 'default', 'unique']);
      const { type } = field;
      if (!types.has(type)) fail(fieldPath, `unsupported field type ${String(type)}`);
      const primaryKey = flag(field, 'primaryKey', fieldPath);
      const required = flag(field, 'required', fieldPath);
      const unique = flag(field, 'unique', fieldPath);
      if (primaryKey && ((type !== 'integer' && type !== 'text') || !required || unique || Object.hasOwn(field, 'default'))) {
        fail(fieldPath, 'a primary key must be required integer or text, without a default or unique flag');
      }
      if (Object.hasOwn(field, 'default')) checkDefault(type, field.default, required, `${fieldPath}.default`);
      return { name: column, type, primaryKey, required, unique, ...(Object.hasOwn(field, 'default') ? { default: field.default } : {}) };
    });
    if (fields.filter((field) => field.primaryKey).length !== 1) {
      fail(path, 'expected exactly one primary key');
    }

    const columns = new Set(fields.map((field) => field.name));
    const indexes = Object.hasOwn(definition, 'indexes')
      ? record(definition.indexes, `${path}.indexes`).map(([index, spec]) => {
        const indexPath = `${path}.indexes.${index}`;
        name(index, indexPath, objectNames);
        record(spec, indexPath, ['fields', 'unique']);
        if (!Array.isArray(spec.fields) || !spec.fields.length) fail(indexPath, 'expected a nonempty fields array');
        const indexed = new Set();
        for (const field of spec.fields) {
          if (!columns.has(field) || indexed.has(field)) fail(indexPath, 'expected distinct declared fields');
          indexed.add(field);
        }
        return { name: index, fields: [...indexed], unique: flag(spec, 'unique', indexPath) };
      })
      : [];
    return { name: model, fields, indexes };
  });
}
