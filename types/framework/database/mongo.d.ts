import type { DatabaseSchema } from './schema.js';
export type { DatabaseField, DatabaseSchema } from './schema.js';

export interface DatabaseStatus {
  state: 'empty' | 'pending' | 'ready' | 'drift';
  drift: string[];
  historyError: string | null;
  applied: string[];
  pending: string[];
}

export interface MongoClientLike<TDb = unknown> {
  db(name: string): TDb;
}

export interface MongoOptions<TClient extends MongoClientLike = MongoClientLike> {
  /** Caller-owned connected MongoClient (or a compatible client with db(name)). */
  client: TClient;
  /** Explicit database managed by this adapter. */
  database: string;
  /** Milliseconds to wait for the schema lock. Defaults to 5000. */
  lockTimeout?: number;
  /** Lease duration for the schema lock in milliseconds. Defaults to 30000. */
  lockLease?: number;
}

export interface MongoMigration<TDb = unknown, TClient = unknown> {
  id: string;
  /** Explicit native steps. Steps must be idempotent so an incomplete migration can be rerun. */
  steps: readonly ((db: TDb, client: TClient) => unknown | Promise<unknown>)[];
}

export interface MongoAdapter<TDb = unknown, TClient = unknown> {
  /** The native database handle returned by client.db(database). */
  readonly client: TDb;
  status(
    schema: DatabaseSchema,
    migrations?: readonly MongoMigration<TDb, TClient>[],
  ): Promise<DatabaseStatus>;
  initialize(schema: DatabaseSchema): Promise<DatabaseStatus>;
  migrate(
    schema: DatabaseSchema,
    migrations: readonly MongoMigration<TDb, TClient>[],
  ): Promise<DatabaseStatus>;
  /** Marks the adapter closed. Does not close the caller-owned MongoClient. */
  close(): Promise<void>;
}

export function openMongo<TClient extends MongoClientLike>(
  options: MongoOptions<TClient>,
): MongoAdapter<ReturnType<TClient['db']>, TClient>;
