import type { SearchAdapter } from '../plugins/search.js';

export interface MeilisearchOptions {
  /** Base HTTP(S) URL of the Meilisearch server, for example http://127.0.0.1:7700. */
  host: string;
  /** Server-configured index uid (/^[A-Za-z0-9_-]{1,128}$/). Never supplied by clients. */
  index: string;
  /** Search-scoped key used only for query(). */
  searchKey?: string;
  /** Indexing/admin-scoped key used for setup, index, delete, listIds, and task polling. */
  indexKey?: string;
  /** Optional shared key used for both read and write when no scoped key is supplied. */
  apiKey?: string;
  requestTimeoutMs?: number;
  taskTimeoutMs?: number;
  taskPollMs?: number;
  maxLimit?: number;
}

export interface MeilisearchSearchAdapter extends SearchAdapter {}

export class SearchError extends Error {
  code: string;
  status?: number;
  providerCode?: string;
  taskUid?: number;
  constructor(message: string, details?: { code?: string; status?: number; providerCode?: string; taskUid?: number; cause?: unknown });
}

export function openMeilisearch(options: MeilisearchOptions): MeilisearchSearchAdapter;
