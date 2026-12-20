// Environment configuration for the opt-in docs search experience.
//
// Runtime (docs server) only ever reads the search-scoped key. Indexing reads
// the indexing/admin key from a separate environment variable, so the web
// process never needs write credentials. DOCS_SEARCH_PROVIDER selects the
// engine; when it is unset a single configured *_URL infers the provider, and
// MEILISEARCH_* settings remain backwards compatible.

export const DEFAULT_DOCS_INDEX = 'kiteframe_docs';
export const SEARCH_PROVIDERS = Object.freeze(['meilisearch', 'typesense', 'elasticsearch']);

const trimmed = (value) => (typeof value === 'string' ? value.trim() : '');

const PROVIDER_ENV = Object.freeze({
  meilisearch: {
    url: 'MEILISEARCH_URL',
    index: 'MEILISEARCH_INDEX',
    searchKey: 'MEILISEARCH_SEARCH_KEY',
    indexKey: 'MEILISEARCH_INDEX_KEY',
    example: 'http://127.0.0.1:7700',
  },
  typesense: {
    url: 'TYPESENSE_URL',
    index: 'TYPESENSE_COLLECTION',
    indexPathAlias: 'TYPESENSE_INDEX',
    searchKey: 'TYPESENSE_SEARCH_KEY',
    indexKey: 'TYPESENSE_INDEX_KEY',
    example: 'http://127.0.0.1:8108',
  },
  elasticsearch: {
    url: 'ELASTICSEARCH_URL',
    index: 'ELASTICSEARCH_INDEX',
    searchKey: 'ELASTICSEARCH_SEARCH_KEY',
    indexKey: 'ELASTICSEARCH_INDEX_KEY',
    example: 'http://127.0.0.1:9200',
  },
});

const providerEnv = (provider) => PROVIDER_ENV[provider];

const readHost = (provider, env) => trimmed(env[providerEnv(provider).url]);

const readIndex = (provider, env) => {
  const spec = providerEnv(provider);
  return trimmed(env[spec.index]) || trimmed(spec.indexPathAlias ? env[spec.indexPathAlias] : '') || DEFAULT_DOCS_INDEX;
};

const buildOptions = (provider, env, mode) => {
  const host = readHost(provider, env);
  if (!host) return null;
  const index = readIndex(provider, env);
  const spec = providerEnv(provider);
  const keyName = mode === 'read' ? 'searchKey' : 'indexKey';
  const key = trimmed(env[mode === 'read' ? spec.searchKey : spec.indexKey]);
  const base = provider === 'typesense'
    ? { host, collection: index }
    : { host, index };
  return key ? { ...base, [keyName]: key } : base;
};

// Returns the selected docs search provider, or null when no runtime provider
// is configured. A single explicit *_URL selects that provider for backwards
// compatibility with MEILISEARCH_*; multiple URLs require DOCS_SEARCH_PROVIDER.
export function resolveDocsSearchProvider(env = process.env, { defaultProvider = null } = {}) {
  const explicit = trimmed(env.DOCS_SEARCH_PROVIDER).toLowerCase();
  if (explicit) {
    if (!SEARCH_PROVIDERS.includes(explicit)) {
      throw new Error(`DOCS_SEARCH_PROVIDER must be one of: ${SEARCH_PROVIDERS.join(', ')}`);
    }
    return explicit;
  }
  const configured = SEARCH_PROVIDERS.filter((provider) => Boolean(readHost(provider, env)));
  if (configured.length > 1) {
    throw new Error(
      `Multiple search services are configured (${configured.map((p) => providerEnv(p).url).join(', ')}); `
      + 'set DOCS_SEARCH_PROVIDER to choose one',
    );
  }
  if (configured.length === 1) return configured[0];
  return defaultProvider;
}

// Returns { provider, options } for the docs server, or null when docs search
// is opt-in disabled. The indexing key is deliberately ignored here.
export function runtimeSearchConfig(env = process.env) {
  const provider = resolveDocsSearchProvider(env);
  if (!provider) return null;
  const options = buildOptions(provider, env, 'read');
  if (!options) return null;
  return { provider, options };
}

// Returns { provider, options } for the indexing command. The search key is
// deliberately ignored here.
export function indexingSearchConfig(env = process.env) {
  const provider = resolveDocsSearchProvider(env, { defaultProvider: 'meilisearch' });
  const options = buildOptions(provider, env, 'write');
  if (!options) {
    const spec = providerEnv(provider);
    throw new Error(`${spec.url} is required (for example ${spec.example})`);
  }
  return { provider, options };
}

// Backwards-compatible Meilisearch env reader (MEILISEARCH_* settings).
export function readDocsSearchEnv(env = process.env) {
  return {
    host: trimmed(env.MEILISEARCH_URL),
    index: trimmed(env.MEILISEARCH_INDEX) || DEFAULT_DOCS_INDEX,
    searchKey: trimmed(env.MEILISEARCH_SEARCH_KEY),
    indexKey: trimmed(env.MEILISEARCH_INDEX_KEY),
  };
}

// Backwards-compatible options helpers used by existing docs wiring/tests.
// New code can use runtimeSearchConfig/indexingSearchConfig to also select the
// provider adapter.
export function runtimeSearchOptions(env = process.env) {
  return runtimeSearchConfig(env)?.options ?? null;
}

export function indexingSearchOptions(env = process.env) {
  return indexingSearchConfig(env).options;
}
