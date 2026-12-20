import type { RouterPlugin } from '../router.js';
export type { DatabaseField, DatabaseSchema } from '../database/schema.js';

export function database<T extends object>(adapter: {
  client: T;
  close(): void | Promise<void>;
}): RouterPlugin;
