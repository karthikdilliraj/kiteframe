// Explicit public-docs indexing input for the Kiteframe docs search index.
//
// Input is a fixed list of public documentation routes (or the same routes
// read from an exported site). Nothing is crawled and no static asset, nav
// chrome or private page is ever collected. Rendering uses the docs router
// without plugins, so page loaders see no search credentials or services.

import path from 'node:path';
import { readFileSync, existsSync } from 'node:fs';
import { createHash } from 'node:crypto';
import { createRouter } from '../../framework/router.js';
import { parse } from '../../src/parser.js';
import {
  normalizeDocument,
  normalizeDocuments,
  normalizeIds,
  SEARCH_LIMITS,
} from '../../framework/search/contract.js';

export const DOCS_ROOT = path.resolve(import.meta.dir, '..');

// Public documentation pages, in reading order. /404 and static assets are
// intentionally absent. Keep this list explicit: it is the trust boundary for
// what the indexing command is allowed to publish into the search index.
export const PUBLIC_PAGES = Object.freeze([
  '/',
  '/getting-started',
  '/concepts',
  '/directives',
  '/themes',
  '/components',
  '/auth-security',
  '/plugins',
  '/realtime-export',
  '/reference',
  '/search',
  '/benchmarks',
  '/api',
  '/api/engine',
  '/api/fine',
  '/api/router',
  '/api/server',
  '/api/auth',
  '/api/security',
  '/api/actions',
  '/api/ws',
  '/api/export',
  '/api/plugins',
]);

const STATIC_PREFIXES = ['/public/', '/themes/', '/components/', '/src/', '/pages/', '/lib/'];
const STATIC_FILE = /\.(?:js|mjs|cjs|css|map|json|png|jpe?g|gif|svg|ico|webp|avif|woff2?|ttf|otf|txt|xml|pdf)$/i;
const ANCHOR_ID = /^[A-Za-z][A-Za-z0-9_-]{0,127}$/;

export function validatePublicPath(pathname) {
  if (typeof pathname !== 'string' || !pathname.startsWith('/')) {
    throw new TypeError('Docs page path must be a root-relative pathname');
  }
  if (pathname.startsWith('//') || /[\\?#\s\u0000-\u001f\u007f]/.test(pathname)) {
    throw new TypeError(`Unsafe docs page path: ${pathname}`);
  }
  if (STATIC_PREFIXES.some((prefix) => pathname.startsWith(prefix)) || STATIC_FILE.test(pathname)) {
    throw new TypeError(`Static/non-page asset paths cannot be indexed: ${pathname}`);
  }
  const segments = pathname.split('/').slice(1);
  if (segments.some((segment) => segment === '.' || segment === '..')) {
    throw new TypeError(`Unsafe docs page path: ${pathname}`);
  }
  return pathname;
}

// Stable Meilisearch-safe identity derived from the public pathname. A short
// content-independent path hash prevents collisions between e.g. /api/router
// and /api-router while staying unchanged across reindexes.
export function articleIdForPath(pathname) {
  validatePublicPath(pathname);
  if (pathname === '/') return 'page-home';
  const slug = pathname.slice(1).replace(/[^A-Za-z0-9_-]+/g, '-').replace(/^-+|-+$/g, '').toLowerCase() || 'page';
  const hash = createHash('sha256').update(pathname).digest('hex').slice(0, 8);
  return `page-${slug.slice(0, 100)}-${hash}`;
}

const attr = (node, name) => {
  const found = node.attrs?.find((a) => a.name.toLowerCase() === name.toLowerCase());
  return found ? found.value : undefined;
};

const hasClass = (node, className) => {
  const value = attr(node, 'class');
  return typeof value === 'string' && value.split(/\s+/).includes(className);
};

const walk = (node, visit) => {
  if (!node) return;
  if (visit(node) === false) return;
  for (const child of node.children ?? []) walk(child, visit);
};

const findElement = (node, tags, { skipClass } = {}) => {
  const wanted = new Set(tags);
  let found = null;
  const search = (current) => {
    if (found || !current) return;
    if (current.type === 'element') {
      const tag = current.tag?.toLowerCase();
      if (wanted.has(tag) && !(skipClass && hasClass(current, skipClass))) {
        found = current;
        return;
      }
    }
    for (const child of current.children ?? []) search(child);
  };
  search(node);
  return found;
};

const SKIP_BODY_TAGS = new Set(['script', 'style', 'template', 'noscript', 'svg', 'canvas', 'nav', 'form']);
const BLOCK_TAGS = new Set([
  'address', 'article', 'aside', 'blockquote', 'br', 'dd', 'details', 'div', 'dl', 'dt',
  'figcaption', 'figure', 'footer', 'h1', 'h2', 'h3', 'h4', 'h5', 'h6', 'header', 'hr',
  'li', 'main', 'ol', 'p', 'pre', 'section', 'summary', 'table', 'tbody', 'td', 'tfoot',
  'th', 'thead', 'tr', 'ul',
]);

const textOf = (root, { skipTags = new Set(), skipClass = null } = {}) => {
  const parts = [];
  const visit = (node) => {
    if (!node) return;
    if (node.type === 'text') { parts.push(node.value); return; }
    if (node.type !== 'element') return;
    const tag = node.tag?.toLowerCase();
    if (skipTags.has(tag)) return;
    if (skipClass && hasClass(node, skipClass)) return;
    const block = BLOCK_TAGS.has(tag);
    if (block) parts.push(' ');
    for (const child of node.children ?? []) visit(child);
    if (block) parts.push(' ');
  };
  visit(root);
  return parts.join('').replace(/\s+/g, ' ').trim();
};

const pageRelFile = (pathname) => (pathname === '/' ? 'index.html' : `${pathname.slice(1)}.html`);

// Extract one document from a rendered/exported docs page. Only the article's
// main content is read: layout header/nav chrome is outside <main>, and static
// assets are never parsed as pages.
export function extractArticleDocument(html, pathname) {
  validatePublicPath(pathname);
  if (typeof html !== 'string' || !html.trim()) {
    throw new TypeError(`Docs page ${pathname} is empty`);
  }
  const tree = parse(html);
  const main = findElement(tree, ['main']) ?? findElement(tree, ['article']);
  if (!main) throw new Error(`Docs page ${pathname} has no <main> or <article> content`);

  const heading = findElement(main, ['h1'], { skipClass: 'tag' });
  const documentTitle = findElement(tree, ['title']);
  const title = textOf(heading, { skipClass: 'tag' })
    || textOf(documentTitle)
    || '';
  if (!title) throw new Error(`Docs page ${pathname} has no title`);

  const headings = [];
  const anchors = [];
  const seenAnchors = new Set();
  walk(main, (node) => {
    if (node.type !== 'element') return;
    const tag = node.tag?.toLowerCase();
    if (!/^h[2-6]$/.test(tag)) return;
    const text = textOf(node, { skipTags: SKIP_BODY_TAGS, skipClass: 'tag' });
    if (text && headings.length < SEARCH_LIMITS.headings) headings.push(text.slice(0, SEARCH_LIMITS.heading));
    const id = attr(node, 'id')?.trim();
    if (id && ANCHOR_ID.test(id)) {
      const anchor = `${pathname}#${id}`;
      if (!seenAnchors.has(anchor) && anchors.length < SEARCH_LIMITS.anchors) {
        seenAnchors.add(anchor);
        anchors.push(anchor);
      }
    }
  });

  const content = textOf(main, { skipTags: SKIP_BODY_TAGS });
  return normalizeDocument({
    id: articleIdForPath(pathname),
    title: title.slice(0, SEARCH_LIMITS.title),
    url: pathname,
    content: content.slice(0, SEARCH_LIMITS.content),
    headings,
    anchors,
  }, `docs page ${pathname}`);
}

// Render the explicit public pages through the docs router (no plugins, no
// credentials, no network) and extract their article content.
export async function collectDocsDocuments({ root = DOCS_ROOT, pages = PUBLIC_PAGES } = {}) {
  if (!Array.isArray(pages) || pages.length === 0) throw new TypeError('Indexing requires an explicit non-empty list of public pages');
  const seen = new Set();
  for (const page of pages) {
    validatePublicPath(page);
    if (seen.has(page)) throw new TypeError(`Duplicate docs page path: ${page}`);
    seen.add(page);
  }
  const router = await createRouter({ root });
  try {
    const documents = [];
    for (const pathname of pages) {
      const response = await router.handle(new Request(`http://docs.local${pathname}`));
      if (response.status !== 200) {
        throw new Error(`Docs page ${pathname} rendered with HTTP ${response.status}`);
      }
      documents.push(extractArticleDocument(await response.text(), pathname));
    }
    return documents;
  } finally {
    await router.close();
  }
}

// Read the same explicit public pages from an existing static export.
export function collectDocsDocumentsFromExport(sourceDir, pages = PUBLIC_PAGES) {
  if (typeof sourceDir !== 'string' || !sourceDir.trim()) throw new TypeError('A static export directory is required');
  if (!Array.isArray(pages) || pages.length === 0) throw new TypeError('Indexing requires an explicit non-empty list of public pages');
  const root = path.resolve(sourceDir);
  if (!existsSync(root)) throw new Error(`Static export directory not found: ${sourceDir}`);
  const documents = [];
  const seen = new Set();
  for (const pathname of pages) {
    validatePublicPath(pathname);
    if (seen.has(pathname)) throw new TypeError(`Duplicate docs page path: ${pathname}`);
    seen.add(pathname);
    const file = path.resolve(root, pageRelFile(pathname));
    if (file !== root && !file.startsWith(root + path.sep)) {
      throw new Error(`Docs page ${pathname} escapes the export directory`);
    }
    if (!existsSync(file)) throw new Error(`Exported docs page not found for ${pathname}: ${pageRelFile(pathname)}`);
    documents.push(extractArticleDocument(readFileSync(file, 'utf8'), pathname));
  }
  return documents;
}

// Repeatable reindex with stable ids and a usable-index guarantee:
//   1. validate every document before touching the index;
//   2. ensure index + settings (explicit setup);
//   3. remember existing ids;
//   4. add-or-replace every current document (awaited tasks);
//   5. only after all writes succeed, delete ids that no longer exist.
// A setup or indexing failure leaves the previous documents searchable. A
// deletion failure leaves the freshly indexed documents plus stale ids; the
// next successful run deletes those stale ids because they are still reported
// by listIds().
export async function reindexDocuments(adapter, documents) {
  if (!adapter || typeof adapter !== 'object'
    || typeof adapter.setup !== 'function'
    || typeof adapter.index !== 'function'
    || typeof adapter.delete !== 'function'
    || typeof adapter.listIds !== 'function') {
    throw new TypeError('Reindexing requires a search adapter with setup(), index(), delete() and listIds()');
  }
  const normalized = normalizeDocuments(documents);
  await adapter.setup();
  const existing = normalizeIds(await adapter.listIds());
  await adapter.index(normalized);
  const current = new Set(normalized.map((doc) => doc.id));
  const stale = existing.filter((id) => !current.has(id));
  if (stale.length) await adapter.delete(stale);
  return {
    indexed: normalized.length,
    deleted: stale.length,
    deletedIds: stale,
    ids: normalized.map((doc) => doc.id),
  };
}
