#!/usr/bin/env bun
// Index the public Kiteframe docs into the server-configured search provider
// (Meilisearch, Typesense or Elasticsearch).
//
//   DOCS_SEARCH_PROVIDER=typesense \
//   TYPESENSE_URL=http://127.0.0.1:8108 \
//   TYPESENSE_COLLECTION=kiteframe_docs \
//   TYPESENSE_INDEX_KEY=<indexing key> \
//   bun docs/index-search.js
//
//   bun docs/index-search.js --source docs/dist   # read an exported site
//
// MEILISEARCH_* env settings remain the default when DOCS_SEARCH_PROVIDER is
// unset and MEILISEARCH_URL is configured. The command renders or reads only
// the explicit PUBLIC_PAGES list, validates every document before touching the
// index, then upserts by stable id and deletes stale page ids only after all
// writes succeed.

import { openMeilisearch } from '../framework/search/meilisearch.js';
import { openTypesense } from '../framework/search/typesense.js';
import { openElasticsearch } from '../framework/search/elasticsearch.js';
import { indexingSearchConfig } from './lib/search-config.js';
import {
  collectDocsDocuments,
  collectDocsDocumentsFromExport,
  reindexDocuments,
} from './lib/search-index.js';

function openAdapter(provider, options) {
  if (provider === 'typesense') return openTypesense(options);
  if (provider === 'elasticsearch') return openElasticsearch(options);
  return openMeilisearch(options);
}

export async function runIndexSearch({ env = process.env, source = null, log = console.log } = {}) {
  const { provider, options } = indexingSearchConfig(env);
  const documents = source
    ? collectDocsDocumentsFromExport(source)
    : await collectDocsDocuments();
  const adapter = openAdapter(provider, options);
  try {
    const result = await reindexDocuments(adapter, documents);
    log(`Indexed ${result.indexed} docs pages into "${options.collection ?? options.index}" (deleted ${result.deleted} stale page${result.deleted === 1 ? '' : 's'}).`);
    return result;
  } finally {
    await adapter.close();
  }
}

function parseArgs(argv) {
  let source = null;
  for (let i = 0; i < argv.length; i++) {
    const arg = argv[i];
    if (arg === '--source' || arg === '--dist') {
      const value = argv[++i];
      if (!value) throw new Error(`${arg} requires a directory`);
      source = value;
    } else if (arg.startsWith('--source=')) {
      source = arg.slice('--source='.length);
    } else if (arg === '--help' || arg === '-h') {
      return { help: true };
    } else {
      throw new Error(`Unknown argument: ${arg}`);
    }
  }
  return { source };
}

if (import.meta.main) {
  try {
    const args = parseArgs(process.argv.slice(2));
    if (args.help) {
      console.log('Usage: bun docs/index-search.js [--source <exported docs dir>]');
      process.exit(0);
    }
    await runIndexSearch({ source: args.source });
  } catch (error) {
    console.error(`Docs search indexing failed: ${error?.message ?? error}`);
    process.exit(1);
  }
}
