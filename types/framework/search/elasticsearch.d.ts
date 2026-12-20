import type { SearchAdapter } from '../plugins/search.js';

export interface ElasticsearchOptions {
  /** Base HTTP(S) URL of the Elasticsearch server, for example http://127.0.0.1:9200. */
  host: string;
  /** Server-configured lowercase index name (/^[a-z0-9][a-z0-9._-]{0,254}$/). Never supplied by clients. */
  index: string;
  /** Search-scoped API key used only for query(). Sent as `Authorization: ApiKey <key>`. */
  searchKey?: string;
  /** Indexing/admin-scoped API key used for setup, index, delete and listIds. */
  indexKey?: string;
  /** Optional shared API key used for both read and write when no scoped key is supplied. */
  apiKey?: string;
  requestTimeoutMs?: number;
  maxLimit?: number;
  /** Subset of indexed fields used for full-text search. Defaults to title, headings and content. */
  searchFields?: Array<'title' | 'headings' | 'content'>;
  /** Refresh behavior for writes; both values make completed writes visible to searches. Defaults to 'wait_for'. */
  refresh?: 'wait_for' | 'true';
  /** Optional number_of_shards applied only when setup() creates a new index (1-16). */
  numberOfShards?: number;
  /** Optional number_of_replicas applied only when setup() creates a new index (0-16). */
  numberOfReplicas?: number;
}

export interface ElasticsearchSearchAdapter extends SearchAdapter {}

export class SearchError extends Error {
  code: string;
  status?: number;
  providerCode?: string;
  taskUid?: number;
  constructor(message: string, details?: { code?: string; status?: number; providerCode?: string; taskUid?: number; cause?: unknown });
}

export function openElasticsearch(options: ElasticsearchOptions): ElasticsearchSearchAdapter;
