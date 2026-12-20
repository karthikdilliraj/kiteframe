import type { Database, SQLQueryBindings } from 'bun:sqlite';

import type { DatabaseSchema } from './schema.js';
export type { DatabaseField, DatabaseSchema } from './schema.js';

export interface SQLiteOptions {
  filename: string;
  readonly?: boolean;
  busyTimeout?: number;
}

export interface SQLiteMigration {
  id: string;
  statements: readonly (string | { sql: string; params?: readonly SQLQueryBindings[] })[];
}

export interface DatabaseStatus {
  state: 'empty' | 'pending' | 'ready' | 'drift';
  drift: string[];
  historyError: string | null;
  applied: string[];
  pending: string[];
}

export type SQLiteClient = Pick<Database, 'query' | 'transaction'>;

export interface SQLiteAdapter {
  readonly client: SQLiteClient;
  status(schema: DatabaseSchema, migrations?: readonly SQLiteMigration[]): DatabaseStatus;
  initialize(schema: DatabaseSchema): DatabaseStatus;
  migrate(schema: DatabaseSchema, migrations: readonly SQLiteMigration[]): DatabaseStatus;
  close(): void;
}

export function openSQLite(options: SQLiteOptions): SQLiteAdapter;
