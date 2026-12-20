import { Database } from 'bun:sqlite';
import { normalizeSchema } from './schema.js';

const HISTORY = '_kiteframe_migrations';
const quote = (name) => `"${name.replaceAll('"', '""')}"`;
const literal = (value) => {
  if (typeof value === 'string') return `'${value.replaceAll("'", "''")}'`;
  if (value === null) return 'NULL';
  if (typeof value === 'boolean') return value ? '1' : '0';
  return String(value);
};

function createTable(name, fields) {
  const columns = fields.map((field) => {
    const column = quote(field.name);
    const type = field.type === 'boolean' ? 'INTEGER' : field.type.toUpperCase();
    const parts = [column, type];
    if (field.primaryKey) parts.push('PRIMARY KEY');
    if (field.unique) parts.push('UNIQUE');
    // SQLite's INTEGER PRIMARY KEY is the rowid and is always stored as non-null.
    if (field.required && !(field.primaryKey && field.type === 'integer')) parts.push('NOT NULL');
    if (Object.hasOwn(field, 'default')) parts.push('DEFAULT', literal(field.default));
    if (field.type === 'boolean') parts.push(`CHECK (${column} IN (0, 1))`);
    return parts.join(' ');
  });
  return `CREATE TABLE ${quote(name)} (${columns.join(', ')})`;
}

function schemaObjects(schema) {
  const objects = new Map();
  for (const model of normalizeSchema(schema)) {
    if ([model, ...model.indexes].some(({ name }) => /^(sqlite_|_kiteframe_)/i.test(name))) {
      throw new TypeError('SQLite table and index names cannot start with sqlite_ or _kiteframe_');
    }
    objects.set(model.name, { type: 'table', sql: createTable(model.name, model.fields) });
    for (const index of model.indexes) {
      const sql = `CREATE ${index.unique ? 'UNIQUE ' : ''}INDEX ${quote(index.name)} ON ${quote(model.name)} (${index.fields.map(quote).join(', ')})`;
      objects.set(index.name, { type: 'index', sql });
    }
  }
  return objects;
}

const historySql = `CREATE TABLE "${HISTORY}" (position INTEGER PRIMARY KEY, id TEXT UNIQUE NOT NULL)`;

// Compare the supported DDL form, including constraints SQLite's column PRAGMAs
// omit. Preserve string literals while ignoring comments, spacing and identifier
// quoting. Reject unfamiliar definitions conservatively.
function sqlTokens(sql) {
  return (sql.match(/--[^\n]*|\/\*[\s\S]*?\*\/|'(?:''|[^'])*'|"(?:""|[^"])*"|`(?:``|[^`])*`|\[[^\]]*\]|[a-zA-Z_0-9]+|[^\s]/g) ?? [])
    .filter((token) => !token.startsWith('--') && !token.startsWith('/*'));
}

function signature(sql) {
  const tokens = sqlTokens(sql);
  if (tokens.at(-1) === ';') tokens.pop();
  return JSON.stringify(tokens.map((token) => {
    if (token.startsWith("'")) return token;
    if (/^(?:"[a-z_0-9]+"|`[a-z_0-9]+`|\[[a-z_0-9]+\])$/i.test(token)) {
      return token.slice(1, -1).toLowerCase();
    }
    return token.toLowerCase();
  }));
}

const ddlMatches = (sql, expected) => sql !== null && signature(sql) === signature(expected);

function prepareMigrations(migrations) {
  if (!Array.isArray(migrations)) throw new TypeError('SQLite migrations must be an array');
  const seen = new Set();
  return Array.from(migrations, (migration) => {
    const { id, statements } = migration ?? {};
    if (typeof id !== 'string' || !/^[a-zA-Z0-9][a-zA-Z0-9_.-]*$/.test(id) || seen.has(id)) {
      throw new TypeError('SQLite migrations require distinct nonempty IDs');
    }
    seen.add(id);
    if (!Array.isArray(statements) || !statements.length) {
      throw new TypeError(`SQLite migration ${id} requires an array of statements`);
    }
    return {
      id,
      statements: Array.from(statements, (statement) => {
        const { sql, params = [] } = typeof statement === 'string' ? { sql: statement } : statement ?? {};
        if (typeof sql !== 'string' || sql.includes('\0') || !Array.isArray(params)) {
          throw new TypeError(`Invalid SQLite statement in migration ${id}`);
        }
        const tokens = sqlTokens(sql);
        if (tokens.at(-1) === ';') tokens.pop();
        if (!/^(CREATE|ALTER|DROP|INSERT|UPDATE|DELETE|REPLACE)$/i.test(tokens[0] ?? '') || tokens.includes(';')) {
          throw new TypeError(`SQLite migration ${id} requires one DDL or write statement per entry`);
        }
        return { sql, params: [...params] };
      }),
    };
  });
}

export function openSQLite({ filename, readonly = false, busyTimeout = 5000 } = {}) {
  if (typeof filename !== 'string' || !filename || filename.includes('\0')) {
    throw new TypeError('SQLite requires a filename (or :memory:)');
  }
  if (typeof readonly !== 'boolean') throw new TypeError('SQLite readonly must be a boolean');
  if (!Number.isInteger(busyTimeout) || busyTimeout < 0 || busyTimeout > 2_147_483_647) {
    throw new TypeError('SQLite busyTimeout must be a nonnegative 32-bit integer');
  }
  const db = new Database(filename, { readonly, create: !readonly, strict: true });
  try {
    db.run(`PRAGMA busy_timeout = ${busyTimeout}`);
    db.run('PRAGMA foreign_keys = ON');
  } catch (error) {
    db.close();
    throw error;
  }

  function inspect(expected, migrations) {
    const rows = db.query(`
      SELECT name, type, sql FROM main.sqlite_schema
      WHERE name NOT GLOB 'sqlite_*'
    `).all();
    const actual = new Map(rows.map((row) => [row.name, row]));
    const history = actual.get(HISTORY);
    actual.delete(HISTORY);
    const drift = [];
    for (const [name, { type, sql }] of expected) {
      const found = actual.get(name);
      if (!found) drift.push(`Missing ${type} "${name}"`);
      else if (found.type !== type || !ddlMatches(found.sql, sql)) drift.push(`Definition differs for ${type} "${name}"`);
    }
    for (const [name, { type }] of actual) {
      if (!expected.has(name)) drift.push(`Unexpected ${type} "${name}"`);
    }

    let applied = [];
    let historyError = null;
    if (history) {
      if (history.type !== 'table' || !ddlMatches(history.sql, historySql)) {
        historyError = 'Invalid SQLite migration history table';
      } else {
        const records = db.query(`SELECT position, id FROM main."${HISTORY}" ORDER BY position`).all();
        applied = records.map(({ id }) => id);
        if (records.some(({ position, id }, index) => position !== index + 1 || id !== migrations[index]?.id)) {
          historyError = 'SQLite migration history does not match the configured order and IDs';
        }
      }
    }
    const pending = historyError ? [] : migrations.slice(applied.length).map(({ id }) => id);
    const state = !rows.length ? 'empty' : historyError ? 'drift' : pending.length ? 'pending' : drift.length ? 'drift' : 'ready';
    return { state, drift, historyError, applied, pending };
  }

  function requireReady(report) {
    if (report.historyError || report.drift.length) {
      throw new Error([report.historyError, ...report.drift].filter(Boolean).join('; '));
    }
  }

  function writeTransaction(work) {
    if (db.inTransaction) throw new Error('SQLite schema operations require a top-level transaction');
    return db.transaction(work).immediate();
  }

  const client = Object.freeze({ query: db.query.bind(db), transaction: db.transaction.bind(db) });
  let closed = false;
  return {
    client,
    status(schema, migrations = []) {
      const expected = schemaObjects(schema);
      const plan = prepareMigrations(migrations);
      return db.transaction(() => inspect(expected, plan))();
    },
    initialize(schema) {
      const expected = schemaObjects(schema);
      return writeTransaction(() => {
        const report = inspect(expected, []);
        if (report.state === 'empty') {
          for (const { sql } of expected.values()) db.run(sql);
        } else {
          requireReady(report);
        }
        const result = inspect(expected, []);
        requireReady(result);
        return result;
      });
    },
    migrate(schema, migrations) {
      const expected = schemaObjects(schema);
      const plan = prepareMigrations(migrations);
      return writeTransaction(() => {
        const report = inspect(expected, plan);
        if (report.historyError) throw new Error(report.historyError);
        if (report.state === 'empty') throw new Error('Initialize the baseline schema before applying SQLite migrations');
        if (report.pending.length) {
          db.run(`CREATE TABLE IF NOT EXISTS "${HISTORY}" (position INTEGER PRIMARY KEY, id TEXT UNIQUE NOT NULL)`);
          const record = db.query(`INSERT INTO main."${HISTORY}" (position, id) VALUES (?, ?)`);
          for (const [offset, migration] of plan.slice(report.applied.length).entries()) {
            for (const { sql, params } of migration.statements) db.query(sql).run(...params);
            record.run(report.applied.length + offset + 1, migration.id);
          }
        }
        const result = inspect(expected, plan);
        requireReady(result);
        if (result.pending.length) throw new Error('SQLite migration history changed during migration');
        return result;
      });
    },
    close() {
      if (closed) return;
      db.close();
      closed = true;
    },
  };
}
