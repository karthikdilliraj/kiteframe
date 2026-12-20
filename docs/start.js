import { start } from '../framework/server.js';
import { search } from '../framework/plugins/search.js';
import { openMeilisearch } from '../framework/search/meilisearch.js';
import { openTypesense } from '../framework/search/typesense.js';
import { openElasticsearch } from '../framework/search/elasticsearch.js';
import { runtimeSearchConfig } from './lib/search-config.js';

// The docs are a Kiteframe app — developed here, shipped via `kiteframe export`.
// Every page is a static HTML file in the export; no auth, no actions, no
// islands-without-entries: 100% exportable.
//
// Docs search is opt-in: set DOCS_SEARCH_PROVIDER (or a single provider URL)
// and the provider's search-scoped key to register the server-side adapter.
// Without those variables the docs start normally and /search renders its
// unconfigured state. The indexing key is never read here.
const searchConfig = runtimeSearchConfig(process.env);
const plugins = [];
let searchAdapter = null;
if (searchConfig) {
  const { provider, options } = searchConfig;
  searchAdapter = provider === 'typesense'
    ? openTypesense(options)
    : provider === 'elasticsearch'
      ? openElasticsearch(options)
      : openMeilisearch(options);
  plugins.push(search(searchAdapter));
}

try {
  start({
    root: import.meta.dir,
    port: Number(process.env.PORT || 3010),
    compression: true,
    plugins,
  });
} catch (error) {
  searchAdapter?.close?.();
  throw error;
}
