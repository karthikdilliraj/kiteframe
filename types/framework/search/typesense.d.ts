import type { SearchAdapter } from '../plugins/search.js';

export interface TypesenseOptions {
  /** Base HTTP(S) URL of the Typesense server, for example http://127.0.0.1:8108. */
  host: string;
  /** Server-configured collection name (/^[A-Za-z0-9_-]{1,128}$/). Never supplied by clients. */
  collection: string;
  /** Search-scoped API key used only for query(). */
  searchKey?: string;
  /** Indexing/admin-scoped API key used for setup, index, delete and listIds. */
  indexKey?: string;
  /** Optional shared API key used for both read and write when no scoped key is supplied. */
  apiKey?: string;
  requestTimeoutMs?: number;
  maxLimit?: number;
  /** Subset of indexed fields used for full-text search, in priority order. Defaults to all three. */
  queryBy?: Array<'title' | 'headings' | 'content'>;
}

export interface TypesenseSearchAdapter extends SearchAdapter {}

export class SearchError extends Error {
  code: string;
  status?: number;
  providerCode?: string;
  taskUid?: number;
  constructor(message: string, details?: { code?: string; status?: number; providerCode?: string; taskUid?: number; cause?: unknown });
}

export function openTypesense(options: TypesenseOptions): TypesenseSearchAdapter;
