import type { RouterPlugin } from '../router.js';

export interface SearchHit {
  id: string;
  title: string;
  url: string;
  snippet: string;
}

export interface SearchQueryOptions {
  /** Integer between 1 and the adapter's configured limit (default 20). */
  limit?: number;
  /** Integer between 0 and the adapter's configured offset cap (default 1000). */
  offset?: number;
}

export interface SearchQueryResult {
  query: string;
  hits: SearchHit[];
  total: number;
  limit: number;
  offset: number;
}

export interface SearchDocument {
  /** Stable id: /^[A-Za-z0-9_-]{1,128}$/. */
  id: string;
  title: string;
  url: string;
  content: string;
  /** Optional searchable heading texts. */
  headings?: string[];
  /** Optional valid heading anchor URLs pointing at `url#fragment`. */
  anchors?: string[];
}

export interface SearchAdapter {
  query(text: string, options?: SearchQueryOptions): Promise<SearchQueryResult>;
  index(documents: SearchDocument[]): Promise<{ indexed: number }>;
  delete(ids: string[]): Promise<{ deleted: number }>;
  listIds(): Promise<string[]>;
  setup(): Promise<{ index: string }>;
  close?(): void | Promise<void>;
}

/** Server-only plugin: attaches the adapter's public methods as non-enumerable `ctx.search`. */
export function search(adapter: SearchAdapter): RouterPlugin;
