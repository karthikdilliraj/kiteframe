import { parse } from './parser.js';

// Cached trees are read-only. Clone before applying directives to a tree.
const CACHE_MAX = 128;
const templateCache = new Map();

export function clearParsedTemplateCache() {
  templateCache.clear();
}

export function lruGet(cache, key) {
  const value = cache.get(key);
  if (value !== undefined) {
    cache.delete(key);
    cache.set(key, value); // refresh recency
  }
  return value;
}

export function lruSet(cache, key, value) {
  cache.set(key, value);
  if (cache.size > CACHE_MAX) cache.delete(cache.keys().next().value);
}

export function parsedTemplate(template) {
  let tree = lruGet(templateCache, template);
  if (!tree) {
    tree = parse(template);
    lruSet(templateCache, template, tree);
  }
  return tree;
}
