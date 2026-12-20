import type { SQL } from 'bun';

import type { DatabaseSchema } from './schema.js';
export type { DatabaseField, DatabaseSchema } from './schema.js';

export interface PostgresOptions {
  /** A postgres:// or postgresql:// connection URL. */
  url: string;
  /** Managed schema; defaults to public. Operations never leave this schema. */
  schema?: string;
}

export interface PostgresMigration {
  id: string;
  statements: readonly (string | { sql: string; params?: readonly unknown[] })[];
}

export interface DatabaseStatus {
  state: 'empty' | 'pending' | 'ready' | 'drift';
  drift: string[];
  historyError: string | null;
  applied: string[];
  pending: string[];
}

export type PostgresClient = SQL;

export interface PostgresAdapter {
  readonly client: PostgresClient;
  status(schema: DatabaseSchema, migrations?: readonly PostgresMigration[]): Promise<DatabaseStatus>;
  initialize(schema: DatabaseSchema): Promise<DatabaseStatus>;
  migrate(schema: DatabaseSchema, migrations: readonly PostgresMigration[]): Promise<DatabaseStatus>;
  close(): Promise<void>;
}

export function openPostgres(options: PostgresOptions): PostgresAdapter;
