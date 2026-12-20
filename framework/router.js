// Kiteframe — file-based router with theme plugins.
//
//   pages/            file-based routes (index.html → /, items/[id].html → /items/:id)
//   *.loader.js       export const loader = ({ params, query }) => data | null (404)
//   *.action.js       export const action = ({ params, query, form, request }) => location | Response
//   *.islands.js      client entry: defineFine(...) + bootFine(), auto-injected
//   _layout.html      nested layouts (innermost first); theme layout is the outer shell
//
// Themes are plugin modules at themes/<name>/index.js:
//
//   export default {
//     css: ['style.css'],                 // <link> injected into <head>
//     layout: 'layout.html',              // outer shell (defaults to layouts/default.html)
//     partials: { nav: 'partials/nav.html' },  // <k-include name="nav">
//     magics: { $theme: () => ({...}) },  // registered for SSR expressions
//     store: { theme: 'default' },        // seeded onto the client $store
//     runtime: 'runtime.js',              // client module (magics + store seed)
//     head({ params, query }) { return ''; },
//     transform(template) { return template; },
//   };
//
// Assets are resolved relative to the theme directory. `?theme=dark` overrides.

import path from 'node:path';
import { readdirSync, statSync, existsSync, readFileSync } from 'node:fs';
import { pathToFileURL } from 'node:url';
import { render, parse, cloneNode, patch, createScope, evaluate, serialize } from '../src/index.js';
import { hydrateRegion } from '../src/hydrate.js';
import { parsedTemplate } from '../src/template-cache.js';
import { registerMagic } from '../src/magics.js';
import { WorkerPool } from '../src/worker-pool.js';
import { verify as verifySession, getCookie, AUTH_DEFAULTS } from './auth.js';
import { csrfToken, csrfMatches, CSRF_DEFAULTS } from './csrf.js';
import { SECURITY_DEFAULTS } from './security.js';
import { ActionFailure } from './actions.js';

export class NotFound extends Error {
  constructor(pathname) {
    super(`No route matches ${pathname}`);
    this.status = 404;
  }
}

// Middleware return value: skip the remaining middleware and go straight to routing.
export const toRoute = Symbol('kitekit.toRoute');

const DEFAULT_TITLE = 'Kiteframe';

const pageToRoute = (rel) => {
  const parts = rel.split(path.sep);
  const last = parts.pop().replace(/\.html$/, '');
  if (last !== 'index') parts.push(last);
  return `/${parts.filter(Boolean).join('/')}`;
};

const compilePattern = (routePath) => {
  const params = [];
  const source = routePath
    .split('/').filter(Boolean)
    .map((seg) => {
      if (seg.startsWith('[') && seg.endsWith(']')) {
        params.push(seg.slice(1, -1));
        return '([^/]+)';
      }
      return seg.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
    })
    .join('/');
  return { regex: new RegExp(`^/${source}/?$`), params };
};

const moduleCache = new Map();
async function loadModule(file, checkExists = true) {
  if (!file) return null;
  let mod = moduleCache.get(file);
  if ((checkExists || !mod) && !existsSync(file)) return null;
  if (!mod) {
    mod = await import(pathToFileURL(file).href);
    moduleCache.set(file, mod);
  }
  return mod;
}

// ------------------------------------------------------------ themes

const NO_OP_THEME = {
  name: 'default', css: [], layout: null, partials: {}, magics: {}, store: {},
  runtime: null, dir: null, head: () => '', transform: (t) => t,
  components: [], componentElements: {}, componentIslands: [], componentProps: {},
};

// ----------------------------------------------------- component library

// components/<name>/index.js packages a reusable partial + island + styles:
//
//   export default {
//     partial: 'button.html',                    // <k-include name="button">
//     element: true,                             // ALSO register <k-button> (or 'k-btn')
//     island: { name: 'k-button', file: 'island.js' }, // client defineFine module
//     css: 'button.css',                         // string or array → <link>s
//     props: { label: 'string', kind: ['primary', 'ghost'], 'size?': 'number' },
//   };
//
// A theme pulls components in with `components: ['button', 'card']`.

async function loadComponent(componentsDir, name) {
  const file = path.join(componentsDir, name, 'index.js');
  if (!existsSync(file)) { console.warn(`[Kiteframe] unknown component "${name}"`); return null; }
  const mod = await loadModule(file);
  const m = mod.default ?? mod;
  const dir = path.dirname(file);

  let partialName = name, partialFile = null;
  if (typeof m.partial === 'string') partialFile = path.resolve(dir, m.partial);
  else if (m.partial && typeof m.partial === 'object') {
    partialName = m.partial.name ?? name;
    if (m.partial.file) partialFile = path.resolve(dir, m.partial.file);
  }

  const elementName = m.element === true ? `k-${name}` : typeof m.element === 'string' ? m.element : null;
  const cssRels = Array.isArray(m.css) ? m.css : m.css ? [m.css] : [];
  const island = m.island ? { name: m.island.name ?? name, file: 'island.js', ...m.island } : null;

  return {
    name, dir, partialName, partialFile, elementName,
    css: cssRels.map((rel) => `/components/${name}/${rel}`),
    island: island ? { ...island, url: `/components/${name}/${island.file}` } : null,
    props: m.props ?? null,
  };
}

async function loadTheme(themesDir, componentsDir, name) {
  const file = path.join(themesDir, name, 'index.js');
  if (!existsSync(file)) return null;
  const mod = await loadModule(file);
  const plugin = { ...NO_OP_THEME, ...(mod.default ?? mod), name, dir: path.dirname(file) };
  plugin.partials = { ...(plugin.partials ?? {}) };
  plugin.css = [...(plugin.css ?? [])];
  plugin.componentProps = {};
  plugin.componentIslands = [];
  plugin.componentElements = {};
  for (const compName of plugin.components ?? []) {
    const comp = await loadComponent(componentsDir, compName);
    if (!comp) continue;
    if (comp.partialFile) plugin.partials[comp.partialName] = comp.partialFile;
    plugin.css.push(...comp.css);
    if (comp.island) plugin.componentIslands.push(comp.island);
    if (comp.props) plugin.componentProps[comp.partialName] = comp.props;
    if (comp.elementName) {
      if (!comp.partialFile) {
        console.warn(`[Kiteframe] component "${compName}" declares <${comp.elementName}> but has no partial template`);
      }
      plugin.componentElements[comp.elementName.toLowerCase()] = {
        name: comp.name, tag: comp.elementName.toLowerCase(),
        partialFile: comp.partialFile, schema: comp.props ?? null,
      };
    }
  }
  for (const [magic, factory] of Object.entries(plugin.magics ?? {})) {
    registerMagic(magic, factory); // SSR expressions (client side: see theme runtime)
  }
  return plugin;
}

const extractDeferred = (tree) => {
  const deferred = [];
  const walk = (node) => {
    if (node.type !== 'element') { node.children?.forEach(walk); return; }
    const df = node.attrs.find((a) => a.name.toLowerCase() === 'k-defer');
    if (df) {
      const copy = cloneNode(node);
      copy.attrs = copy.attrs.filter((a) => a.name.toLowerCase() !== 'k-defer');
      deferred.push({
        name: df.value,
        template: serialize({ type: 'root', children: [copy] }, { keepDirectives: true }),
      });
      return; // deferred sections don't nest
    }
    node.children?.forEach(walk);
  };
  walk(tree);
  return deferred;
};

export async function createRouter(options = {}) {
  // cacheStore: optional shared TTL-cache backend ({ get, set, clear? }, async).
  const cacheStore = options.cacheStore ?? null;
  // ------------------------------------------------------------ i18n
  // i18n: { locales, defaultLocale, messages } — locale comes from the URL
  // prefix (/de/todos), falls back to defaultLocale. Routed paths, middleware,
  // loaders/actions (locale arg) and templates (data.locale + data.i18n
  // messages) all see it. Options win over plugin defaults.
  const i18nInfo = (() => {
    const cfg = options.i18n;
    if (!cfg) return null;
    const locales = cfg.locales ?? [cfg.defaultLocale ?? 'en'];
    const defaultLocale = cfg.defaultLocale ?? locales[0] ?? 'en';
    return { locales, defaultLocale, messages: cfg.messages ?? {} };
  })();

  const resolveLocale = (pathname) => {
    if (!i18nInfo) return { locale: i18nInfo?.defaultLocale ?? null, pathname };
    const seg = pathname.split('/')[1];
    if (seg && i18nInfo.locales.includes(seg)) {
      return { locale: seg, pathname: `/${pathname.split('/').slice(2).join('/')}` };
    }
    return { locale: i18nInfo.defaultLocale, pathname };
  };
  // ------------------------------------------------------------ router plugins
  // Plugins are modules: plugins/*.js (app root, sorted by filename,
  // _-prefixed disabled), each exporting { name, middleware?, options? } or
  // a factory returning that shape. Explicit `plugins: [...]` entries are
  // appended after the file-based ones. Middleware order: file plugins →
  // explicit plugins → user middleware. Option defaults merge in the same
  // order, shallow; explicit router options always win.
  const pluginObjects = [];
  const pluginsDir = path.join(options.root, 'plugins');
  if (existsSync(pluginsDir)) {
    for (const entry of readdirSync(pluginsDir).sort()) {
      if (!entry.endsWith('.js') || entry.startsWith('_')) continue; // _x.js = disabled
      const mod = await loadModule(path.join(pluginsDir, entry));
      const value = typeof (mod?.default ?? mod) === 'function' ? (mod.default ?? mod)() : (mod?.default ?? mod);
      if (value && typeof value === 'object') {
        pluginObjects.push({ ...value, name: value.name ?? entry.replace(/\.js$/, '') });
      } else {
        console.warn(`[Kiteframe] plugin ${entry} must export a plugin object (or a factory returning one) — skipped`);
      }
    }
  }
  (options.plugins ?? []).forEach((p, i) => {
    const value = typeof p === 'function' ? p() : p;
    if (value && typeof value === 'object') {
      pluginObjects.push({ ...value, name: value.name ?? `plugin-${i + 1}` });
    } else {
      console.warn(`[Kiteframe] plugin #${i + 1} must be a plugin object (or a factory returning one) — skipped`);
    }
  });
  const seen = new Set();
  for (const p of pluginObjects) {
    if (seen.has(p.name)) console.warn(`[Kiteframe] duplicate plugin "${p.name}" — middleware from both runs, later options win`);
    seen.add(p.name);
  }
  const contextProperties = Object.fromEntries(pluginObjects.flatMap((p) =>
    Object.entries(p.serverContext ?? {}).map(([key, value]) => [key, { value }])));
  const routeContext = Object.keys(contextProperties).length
    ? (ctx) => Object.defineProperties({ ...ctx }, contextProperties)
    : (ctx) => ctx;
  const pluginMiddleware = pluginObjects.flatMap((p) => (p.middleware ? [].concat(p.middleware) : []));
  // Option defaults merge shallowly, except auth/csrf/security compose so
  // plugins can contribute pieces of the same config without clobbering.
  const opts = {};
  for (const source of [...pluginObjects.map((p) => p.options ?? {}), options]) {
    for (const [k, v] of Object.entries(source)) {
      if ((k === 'auth' || k === 'csrf') && v && typeof v === 'object'
        && opts[k] && typeof opts[k] === 'object') {
        opts[k] = { ...opts[k], ...v };
      } else if (k === 'security' && v && typeof v === 'object') {
        opts.security = {
          ...(opts.security ?? {}), ...v,
          headers: { ...(opts.security?.headers ?? {}), ...(v.headers ?? {}) },
        };
      } else {
        opts[k] = v;
      }
    }
  }
  const {
    root, theme = 'default', themeQuery = true, middleware = [],
    auth = null, csrf = null, security = null, cacheTemplates = false,
    react: reactConfig = null,
  } = opts;
  // React is strictly opt-in: only a configured `react` adapter (from
  // reactIslands()) can serve k-react islands. The adapter module (and React
  // itself) loads lazily, so React-free apps/pages never require it.
  let reactRuntimePromise = null;
  const getReactRuntime = () => {
    if (!reactRuntimePromise) {
      reactRuntimePromise = import('./react.js')
        .then((mod) => mod.createReactRuntime({ root, config: reactConfig }));
    }
    return reactRuntimePromise;
  };
  const hasReactIsland = (source) => /\bk-react\b/i.test(source);
  const middlewareChain = [...pluginMiddleware, ...middleware];
  const pagesDir = path.join(root, 'pages');
  const themesDir = path.join(root, 'themes');
  const componentsDir = path.join(root, 'components');
  const defaultLayoutFile = path.join(root, 'layouts', 'default.html');

  const themeCache = new Map();
  const themeFor = async (name) => {
    let plugin = themeCache.get(name);
    if (!plugin) {
      plugin = await loadTheme(themesDir, componentsDir, name);
      if (!plugin) {
        if (name !== theme) {
          console.warn(`[Kiteframe] unknown theme "${name}" — using "${theme}"`);
          plugin = await themeFor(theme);
        } else {
          plugin = { ...NO_OP_THEME }; // no themes directory — plain shell
        }
      }
      themeCache.set(name, plugin);
    }
    return plugin;
  };

  const routes = [];
  let notFoundPage = null;
  const scan = (dir) => {
    for (const entry of readdirSync(dir)) {
      const full = path.join(dir, entry);
      if (statSync(full).isDirectory()) { scan(full); continue; }
      if (!entry.endsWith('.html') || entry.startsWith('_')) continue;
      if (entry === '404.html') { notFoundPage = { htmlPath: full, dir }; continue; }
      const rel = path.relative(pagesDir, full);
      const routePath = pageToRoute(rel);
      const base = path.join(dir, path.basename(rel).replace(/\.html$/, ''));
      routes.push({
        path: routePath,
        ...compilePattern(routePath),
        dir,
        htmlPath: full,
        loaderFile: existsSync(`${base}.loader.js`) ? `${base}.loader.js` : null,
        actionFile: existsSync(`${base}.action.js`) ? `${base}.action.js` : null,
        islandsFile: existsSync(`${base}.islands.js`) ? `${base}.islands.js` : null,
        pageFile: existsSync(`${base}.page.js`) ? `${base}.page.js` : null,
      });
    }
  };
  scan(pagesDir);
  const segments = (route) => route.path.split('/').slice(1);
  const isDynamic = (segment) => segment.startsWith('[') && segment.endsWith(']');
  routes.sort((a, b) => {
    const left = segments(a);
    const right = segments(b);
    for (let i = 0; i < Math.min(left.length, right.length); i++) {
      const rank = Number(isDynamic(left[i])) - Number(isDynamic(right[i]));
      if (rank) return rank;
    }
    return left.length - right.length || a.path.localeCompare(b.path);
  });

  // Cached entries are raw source, so transforms, loaders and directive
  // evaluation still run with fresh state on every request.
  const templateSources = cacheTemplates ? new Map() : null;
  const readTemplate = (file, optional = false) => {
    const cached = templateSources?.get(file);
    if (cached !== undefined && (optional || cached !== null)) return cached;
    const source = optional && !existsSync(file) ? null : readFileSync(file, 'utf8');
    templateSources?.set(file, source);
    return source;
  };

  const collectLayoutSources = (dir, activeTheme, pageLayout) => {
    const sources = []; // innermost (page dir) first
    for (let current = dir; ; current = path.dirname(current)) {
      const layout = readTemplate(path.join(current, '_layout.html'), true);
      if (layout !== null) sources.push(layout);
      if (current === pagesDir) break;
    }
    if (pageLayout === false) return sources;
    const useThemeLayout = pageLayout !== 'app' && activeTheme.layout;
    const outer = useThemeLayout
      ? readTemplate(path.resolve(activeTheme.dir, activeTheme.layout))
      : readTemplate(defaultLayoutFile, true);
    if (outer !== null) sources.push(outer);
    return sources;
  };

  const layoutCache = cacheTemplates ? new WeakMap() : null;
  const layoutSourcesFor = (route, activeTheme, pageLayout = 'theme') => {
    if (!layoutCache) return collectLayoutSources(route.dir, activeTheme, pageLayout);
    let byTheme = layoutCache.get(route);
    if (!byTheme) {
      byTheme = new WeakMap();
      layoutCache.set(route, byTheme);
    }
    const cached = byTheme.get(activeTheme);
    if (cached?.pageLayout === pageLayout) return cached.sources;
    const sources = collectLayoutSources(route.dir, activeTheme, pageLayout);
    byTheme.set(activeTheme, { pageLayout, sources });
    return sources;
  };

  const renderTpl = (source, data, opts = {}) =>
    (opts.themed || /\bk-hydrate\b/i.test(source) || hasReactIsland(source)
      || source.includes('k-include') || source.includes('k-defer')
      || opts.componentTags?.some((t) => source.includes('<' + t)))
      ? renderTree(source, data, opts)
      : render(source, data);

  const renderTreeScope = (source, scope, opts) => {
    const tree = cacheTemplates ? cloneNode(parsedTemplate(source)) : parse(source);
    tree.children = patch(tree.children, scope, {}, opts);
    return serialize(tree);
  };
  const renderTree = (source, data, opts) => renderTreeScope(source, createScope(data), opts);

  const wrap = (inner, sources, data, opts) => {
    let html = inner;
    for (const src of sources) {
      html = renderTpl(src, { title: DEFAULT_TITLE, runtime: `Kiteframe on Bun ${Bun.version}`, ...data, children: html }, opts);
    }
    return html;
  };

  const match = (method, pathname) => {
    for (const route of routes) {
      const m = route.regex.exec(pathname);
      if (!m) continue;
      if (method === 'POST' && !route.actionFile) return null;
      const params = {};
      route.params.forEach((name, i) => { params[name] = m[i + 1]; });
      return { route, params };
    }
    return null;
  };

  const loadRouteData = async (match, request, url, mwCtx) => {
    const query = Object.fromEntries(url.searchParams);
    const mod = await loadModule(match.route.loaderFile, !cacheTemplates);
    const loaded = mod?.loader
      ? await mod.loader({ params: match.params, query, request, ctx: routeContext(mwCtx), locale: mwCtx.locale ?? null })
      : undefined;
    return loaded === undefined ? {} : loaded;
  };

  // Component prop schemas: 'string' | 'number' | 'boolean' | 'object' |
  // 'array' | 'function' | 'any', or an enum list ['a', 'b']. A trailing '?'
  // on the key marks the prop optional. Mismatches are dev-time warnings.
  const checkProp = (value, spec) => {
    if (spec === 'any') return true;
    if (Array.isArray(spec)) return spec.includes(value);
    switch (spec) {
      case 'string': case 'number': case 'boolean': case 'function': case 'symbol':
        return typeof value === spec;
      case 'object': return typeof value === 'object' && value !== null && !Array.isArray(value);
      case 'array': return Array.isArray(value);
      default: return true;
    }
  };
  const describeProp = (spec) =>
    Array.isArray(spec) ? `one of [${spec.map((s) => JSON.stringify(s)).join(', ')}]` : String(spec);
  const validateProps = (name, props, schema) => {
    for (const [declared, spec] of Object.entries(schema)) {
      const optional = declared.endsWith('?');
      const prop = optional ? declared.slice(0, -1) : declared;
      if (!(prop in props)) {
        if (!optional) console.warn(`[Kiteframe] component "${name}": missing prop "${prop}"`);
        continue;
      }
      if (!checkProp(props[prop], spec)) {
        console.warn(`[Kiteframe] component "${name}": prop "${prop}" expects ${describeProp(spec)}, got ${props[prop] === null ? 'null' : JSON.stringify(props[prop])}`);
      }
    }
    for (const key of Object.keys(props)) {
      if (!(key in schema) && !(`${key}?` in schema)) {
        console.warn(`[Kiteframe] component "${name}": unknown prop "${key}"`);
      }
    }
  };

  // Declared props are own keys even when absent: without this, an optional
  // prop would silently read a same-named value from the page scope.
  const shadowMissingProps = (target, schema) => {
    for (const declared of Object.keys(schema)) {
      const prop = declared.endsWith('?') ? declared.slice(0, -1) : declared;
      if (!Object.hasOwn(target, prop)) {
        Object.defineProperty(target, prop, { value: undefined, writable: true, enumerable: true, configurable: true });
      }
    }
  };

  const makeInclude = (activeTheme) => {
    let includeDepth = 0;
    const include = (name, scope, withValue, opts) => {
      if (includeDepth > 20) { console.warn(`[Kiteframe] include depth exceeded at "${name}"`); return ''; }
      const rel = activeTheme.partials?.[name];
      if (!rel) { console.warn(`[Kiteframe] unknown partial "${name}"`); return ''; }
      const schema = activeTheme.componentProps?.[name];
      if (schema && withValue !== undefined) shadowMissingProps(scope, schema);
      if (schema && withValue !== undefined && typeof withValue === 'object' && withValue !== null) {
        validateProps(name, withValue, schema);
      }
      const file = path.resolve(activeTheme.dir, rel);
      const source = readTemplate(file, true);
      if (source === null) { console.warn(`[Kiteframe] missing partial file for "${name}"`); return ''; }
      includeDepth += 1;
      try {
        return renderTreeScope(source, scope, opts);
      } finally {
        includeDepth -= 1;
      }
    };
    return include;
  };

  const applyMagics = (activeTheme) => {
    for (const [magic, factory] of Object.entries(activeTheme.magics ?? {})) {
      registerMagic(magic, factory); // magics are global; bind them to the ACTIVE theme
    }
  };

  // Resolve custom component elements (<k-card label="x">) through the theme's
  // component registry. Attribute values are string literals unless wrapped in
  // {expr}; k-bind:name evaluates; k-with="expr" supplies a whole props object.
  // Bare attributes coerce to true when the schema types the prop as boolean.
  // Child content renders into the `children` prop (partial slot: k-html).
  const makeComponent = (activeTheme) => (tag, attrs, scope, children, extra, opts) => {
    const entry = activeTheme.componentElements?.[String(tag ?? '').toLowerCase()];
    if (!entry) return undefined;
    const props = {};
    for (const attr of attrs ?? []) {
      const l = String(attr.name).toLowerCase();
      if (l === 'k-with') { Object.assign(props, evaluate(attr.value, scope, extra) ?? {}); continue; }
      if (l.startsWith('k-bind:')) { props[attr.name.slice('k-bind:'.length)] = evaluate(attr.value, scope, extra); continue; }
      if (attr.value.startsWith('{') && attr.value.endsWith('}')) {
        props[attr.name] = evaluate(attr.value.slice(1, -1), scope, extra);
      } else {
        props[attr.name] = attr.value;
      }
    }
    if (entry.schema) {
      for (const [declared, spec] of Object.entries(entry.schema)) {
        const key = declared.endsWith('?') ? declared.slice(0, -1) : declared;
        if (spec === 'boolean' && props[key] === '') props[key] = true; // bare attribute
      }
      validateProps(entry.name, props, entry.schema);
      shadowMissingProps(props, entry.schema);
    }
    const source = entry.partialFile ? readTemplate(entry.partialFile, true) : null;
    if (source === null) {
      console.warn(`[Kiteframe] component "${entry.name}" used as <${entry.tag}> has no partial`);
      return '';
    }
    if (children?.length) {
      const slot = serialize({ type: 'root', children: patch(children, scope, {}, opts) });
      if (slot.trim()) props.children = slot;
    }
    return renderTreeScope(source, createScope(props, scope), opts);
  };

  const buildTreeOpts = (activeTheme, ctx, base = {}) => ({
    ...base,
    ctx,
    include: makeInclude(activeTheme),
    component: makeComponent(activeTheme),
    componentTags: Object.keys(activeTheme.componentElements ?? {}),
  });

  let pool = null;
  const getPool = () => (pool ??= new WorkerPool());
  const deferRender = (source, data) => getPool().render(source, data);

  // Stream a page: the outer shell is sent immediately, then the page's own
  // template is rendered in a worker and streamed in chunks (with backpressure),
  // followed by the shell's suffix.
  const streamResponse = (prefix, suffix, source, data) => {
    const encoder = new TextEncoder();
    let drain = null;
    let resume = null;
    const release = () => {
      const resolve = resume;
      drain = resume = null;
      resolve?.();
    };
    const abort = new AbortController();
    const stream = new ReadableStream({
      start(controller) {
        controller.enqueue(encoder.encode(prefix));
        getPool().run(source, data, (chunk) => {
          if (abort.signal.aborted) return true;
          try { controller.enqueue(encoder.encode(chunk)); }
          catch (err) { abort.abort(err); return true; }
          if (abort.signal.aborted || controller.desiredSize > 0) return true;
          return drain ??= new Promise((resolve) => { resume = resolve; });
        }, { signal: abort.signal })
          .then(() => { try { controller.enqueue(encoder.encode(suffix)); controller.close(); } catch { /* closed */ } })
          .catch((err) => { if (abort.signal.aborted) return; console.error('[Kiteframe] stream render failed:', err); try { controller.error(err); } catch { /* ignore */ } });
      },
      pull: release,
      cancel() { abort.abort(); release(); },
    }, { highWaterMark: 4 });
    return new Response(stream, {
      headers: { 'content-type': 'text/html; charset=utf-8', 'cache-control': 'no-store' },
    });
  };

  // Page-level TTL cache (GET only, keyed by path + query + middleware ctx).
  // Defaults to an in-memory store; pass `cacheStore: { get, set, clear? }`
  // (async) to share one cache across processes/instances.
  const inMemoryCache = cacheStore ? null : new Map();
  const cacheGet = async (key) => ((cacheStore ? await cacheStore.get(key) : inMemoryCache.get(key)) ?? null);
  const cacheSet = async (key, value) => {
    if (cacheStore) { await cacheStore.set(key, value); return; }
    inMemoryCache.set(key, value);
    if (inMemoryCache.size > 200) inMemoryCache.delete(inMemoryCache.keys().next().value);
  };
  const cacheClear = async () => {
    if (cacheStore) { await cacheStore.clear?.(); return; }
    inMemoryCache.clear();
  };
  // ctx may carry non-JSON values (a database handle, classes, circular
  // objects) — serialize per value and degrade gracefully so cache keys stay
  // stable without throwing.
  const ctxPart = (value) => {
    if (value === null) return 'null';
    const t = typeof value;
    if (t === 'string') return `"${value}"`;
    if (t === 'number' || t === 'boolean') return String(value);
    try { return JSON.stringify(value) ?? 'undefined'; }
    catch { return `<${t}>`; }
  };
  const cacheKeyFor = (pathname, query, mwCtx) => {
    const q = Object.entries(query).sort((a, b) => a[0].localeCompare(b[0])).map(([k, v]) => `${k}=${v}`).join('&');
    const c = Object.keys(mwCtx).sort().map((k) => `${k}:${ctxPart(mwCtx[k])}`).join('|');
    return `${pathname}|${q}|${c}`;
  };
  const makeHtmlResponse = (body, status = 200) => new Response(body, {
    status,
    headers: { 'content-type': 'text/html; charset=utf-8' },
  });

  // Response hardening: createRouter({ security: { headers } }) merges over
  // SECURITY_DEFAULTS; *.page.js `headers` override per page. Existing response
  // headers (content-type, location, cache-control, set-cookie, …) always win.
  let securityHeaders = null;
  if (security) {
    securityHeaders = { ...SECURITY_DEFAULTS, ...(security.headers ?? {}) };
    for (const [k, v] of Object.entries(securityHeaders)) {
      if (!v) delete securityHeaders[k]; // opt a default out with null or ''
    }
  }
  const applySecurity = (res, pageHeaders = {}) => {
    if (!securityHeaders && Object.keys(pageHeaders).length === 0) return res;
    const existing = Object.fromEntries(res.headers);
    const setCookies = typeof res.headers?.getSetCookie === 'function' ? res.headers.getSetCookie() : [];
    delete existing['set-cookie'];
    const out = new Response(res.status >= 200 && res.status !== 204 && res.status !== 304 ? res.body : null, {
      status: res.status,
      headers: { ...(securityHeaders ?? {}), ...pageHeaders, ...existing },
    });
    for (const cookie of setCookies) out.headers.append('set-cookie', cookie);
    return out;
  };

  const finalize = (html, { activeTheme, match, mwCtx, query, islands, reactIslands = new Set() }) => {
    const headExtra = [
      ...(activeTheme.css ?? []).map((href) => (href.startsWith('/') ? href : `/themes/${activeTheme.name}/${href}`))
        .map((href) => `<link rel="stylesheet" href="${href}">`),
      activeTheme.head?.({ params: match.params, query, ctx: mwCtx }) ?? '',
    ].join('\n');
    let out = headExtra
      ? (html.includes('</head>') ? html.replace('</head>', `${headExtra}\n</head>`) : headExtra + html)
      : html;

    const scripts = [];
    if (islands.size && activeTheme.runtime) scripts.push(`/themes/${activeTheme.name}/${activeTheme.runtime}`);
    // Component islands the page actually uses load BEFORE the page entry, so
    // their defineFine() registrations exist when bootFine() runs.
    if (islands.size) {
      for (const ci of activeTheme.componentIslands ?? []) {
        if (islands.has(ci.name) && !scripts.includes(ci.url)) scripts.push(ci.url);
      }
    }
    const needsEntry = islands.size > 0 || reactIslands.size > 0;
    if (needsEntry && match.route.islandsFile) {
      scripts.push(`/${path.relative(root, match.route.islandsFile).split(path.sep).join('/')}`);
    } else if (needsEntry) {
      const kind = islands.size ? 'k-hydrate islands' : 'React islands';
      console.warn(`[Kiteframe] ${match.route.path} has ${kind} but no .islands.js entry — they stay static.`);
    }
    if (scripts.length) {
      const tags = scripts.map((src) => `<script type="module" src="${src}"></script>`).join('');
      out = out.includes('</body>') ? out.replace('</body>', `${tags}</body>`) : out + tags;
    }
    return out;
  };

  // Full (non-streamed) page assembly.
  const renderFull = async (match, url, mwCtx, data, activeTheme, source) => {
    const islands = new Set();
    const reactIslands = new Set();
    let islandCount = 0;
    let reactCount = 0;
    const hydrate = (name, template, state, html) => {
      islands.add(name);
      return hydrateRegion(name, template, state, { id: `kite-${++islandCount}`, html });
    };

    // Load the adapter only when configured. If React is missing, plain pages
    // in the app still render; actually using k-react throws the load error.
    let reactRuntime = null;
    let reactLoadError = null;
    if (reactConfig) {
      try {
        reactRuntime = await getReactRuntime();
      } catch (err) {
        reactLoadError = err;
      }
    }
    const react = reactConfig
      ? (island) => {
          if (reactLoadError) throw reactLoadError;
          reactIslands.add(island.name);
          return reactRuntime.render({ ...island, index: ++reactCount });
        }
      : undefined;

    // k-defer sections render off the main loop in a worker (compiled path).
    const deferred = /\bk-defer\b/i.test(source)
      ? extractDeferred(cacheTemplates ? parsedTemplate(source) : parse(source))
      : [];
    const deferRegions = {};
    const componentTags = Object.keys(activeTheme.componentElements ?? {});
    for (const d of deferred) {
      if (d.template.includes('k-hydrate') || d.template.includes('k-react') || d.template.includes('k-include')
        || componentTags.some((t) => d.template.includes('<' + t))) {
        console.warn(`[Kiteframe] k-defer sections can't contain islands/partials/component elements (worker path is compiled)`);
      }
      deferRegions[d.name] = await deferRender(d.template, data);
    }

    const ctx = { server: true, theme: activeTheme.name };
    const opts = buildTreeOpts(activeTheme, ctx, { hydrate, react, defer: deferRegions, themed: activeTheme.dir !== null });

    const pageMeta = match.route.pageMeta ?? { layout: 'theme' };
    let html = renderTpl(source, data, opts);
    html = await wrap(html, layoutSourcesFor(match.route, activeTheme, pageMeta.layout), data, opts);
    return finalize(html, { activeTheme, match, mwCtx, query: Object.fromEntries(url.searchParams), islands, reactIslands });
  };

  // Streamed page: shell (layouts + theme) sent first, page content streamed
  // from a worker, shell suffix last.
  const renderStream = async (match, url, mwCtx, data, activeTheme, source) => {
    const ctx = { server: true, theme: activeTheme.name };
    const opts = buildTreeOpts(activeTheme, ctx, { themed: activeTheme.dir !== null });
    const SLOT = '\u0001KITEKIT_SLOT\u0001';
    const pageMeta = match.route.pageMeta ?? { layout: 'theme' };
    let shell = await wrap(SLOT, layoutSourcesFor(match.route, activeTheme, pageMeta.layout), data, opts);
    shell = finalize(shell, { activeTheme, match, mwCtx, query: Object.fromEntries(url.searchParams), islands: new Set(), reactIslands: new Set() });
    const idx = shell.indexOf(SLOT);
    return idx === -1
      ? makeHtmlResponse(renderTpl(source, data, opts)) // no slot hole → plain
      : streamResponse(shell.slice(0, idx), shell.slice(idx + SLOT.length), source, data);
  };

  const renderPage = async (match, request, url, mwCtx = {}, syncToken = null, opts = {}, pathname = url.pathname) => {
    const query = Object.fromEntries(url.searchParams);
    const pageMeta = await pageMetaFor(match);
    const ttl = typeof pageMeta.cache === 'object' ? pageMeta.cache.ttl : pageMeta.cache;

    // Serve from cache BEFORE running loaders (GET, non-stream pages);
    // fail()-style renders always skip it (an action just changed things).
    if (!pageMeta.stream && ttl && !opts.skipCache) {
      const cacheKey = cacheKeyFor(pathname, query, mwCtx);
      const hit = await cacheGet(cacheKey);
      if (hit && hit.expires > Date.now()) {
        // The digest was computed once at store time; carry it invisibly so
        // the etag() respond plugin skips re-hashing per request.
        const headers = { 'content-type': 'text/html; charset=utf-8' };
        if (hit.etag) headers['x-kitekit-cache-hash'] = hit.etag;
        return applySecurity(new Response(hit.html, { status: 200, headers }), pageMeta.headers);
      }
    }

    let data = await loadRouteData(match, request, url, mwCtx);
    if (data === null) throw new NotFound(url.pathname);

    // Every page gets a per-session CSRF token in its data (cache-safe: it is
    // derived from the session, which already keys the cache).
    if (csrfInfo) data = { ...data, [csrfInfo.dataKey]: csrfToken(syncToken, csrfInfo.secret) };

    // The authenticated user rides along too — templates can trust `user`
    // (loaders cannot spoof it: the real session user always wins).
    if (authInfo) data = { ...data, user: mwCtx[authInfo.userKey] ?? null };

    // fail() data (errors, values, …) merges last.
    if (opts.extra) data = { ...data, ...opts.extra };

    // i18n: locale + messages land in page data for templates (JSON-safe).
    if (i18nInfo) {
      const loc = mwCtx.locale ?? i18nInfo.defaultLocale;
      const messages = typeof i18nInfo.messages === 'function' ? i18nInfo.messages(loc) : (i18nInfo.messages?.[loc] ?? {});
      data = { ...data, locale: loc, i18n: { locale: loc, messages } };
    }

    const activeTheme = themeQuery && url.searchParams.get('theme')
      ? await themeFor(url.searchParams.get('theme'))
      : await themeFor(theme);
    applyMagics(activeTheme);

    let source = readTemplate(match.route.htmlPath);
    if (activeTheme.transform) source = activeTheme.transform(source) ?? source;

    if (pageMeta.stream) {
      const componentTags = Object.keys(activeTheme.componentElements ?? {});
      const layoutHasReact = reactConfig && layoutSourcesFor(match.route, activeTheme, pageMeta.layout)
        .some((src) => hasReactIsland(src));
      if (/\bk-hydrate\b/i.test(source) || hasReactIsland(source) || layoutHasReact
        || source.includes('k-include') || source.includes('k-defer')
        || componentTags.some((t) => source.includes('<' + t))) {
        console.warn(`[Kiteframe] stream pages can't contain islands/partials/defer/components — rendering normally at ${match.route.path}`);
      } else {
        return applySecurity(await renderStream(match, url, mwCtx, data, activeTheme, source), pageMeta.headers);
      }
    }

    if (ttl) {
      const cacheKey = cacheKeyFor(pathname, query, mwCtx);
      const html = await renderFull(match, url, mwCtx, data, activeTheme, source);
      if (!opts.skipCache) {
        // One sha256 per TTL window (amortized), so cached hits stay near-free.
        const etag = new Bun.CryptoHasher('sha256').update(html).digest('hex').slice(0, 16);
        await cacheSet(cacheKey, { html, expires: Date.now() + ttl * 1000, etag });
      }
      return applySecurity(makeHtmlResponse(html, opts.status ?? 200), pageMeta.headers);
    }
    return applySecurity(makeHtmlResponse(await renderFull(match, url, mwCtx, data, activeTheme, source), opts.status ?? 200), pageMeta.headers);
  };

  const render404 = async (pathname) => {
    const activeTheme = await themeFor(theme);
    applyMagics(activeTheme);
    if (notFoundPage) {
      const data = { path: pathname, title: 'Not found' };
      const sources = layoutSourcesFor(notFoundPage, activeTheme);
      const ctx = { server: true, theme: activeTheme.name };
      const opts = buildTreeOpts(activeTheme, ctx, { themed: activeTheme.dir !== null });
      const html = renderTpl(readTemplate(notFoundPage.htmlPath), data, opts);
      return applySecurity(new Response(await wrap(html, sources, data, opts), {
        status: 404,
        headers: { 'content-type': 'text/html; charset=utf-8' },
      }));
    }
    return applySecurity(new Response(`Not found: ${pathname}`, { status: 404 }));
  };

  const mwEntries = middlewareChain.map((entry) => (typeof entry === 'function' ? { path: null, handler: entry } : entry));
  // Respond hooks: plugins run AFTER routing/rendering, before the response
  // ships — the other half of the template hooks themes get. Fine for ETags,
  // request IDs, dev-mode reload injection, etc.
  const respondHooks = pluginObjects.flatMap((p) => (p.respond ? [].concat(p.respond) : []));

  // ------------------------------------------------------------ auth (built-in)

  // auth: { secret?, cookieName, loginPath, homePath, sessionKey, userKey, getUser }
  // With a `secret`, the router parses/signs its own cookie sessions. WITHOUT
  // one, cookie parsing is skipped and guards run off whatever your middleware
  // puts in ctx.session / ctx.user — the bring-your-own-auth seam.
  let authInfo = null;
  if (auth) {
    authInfo = { ...AUTH_DEFAULTS, ...auth };
  }

  // csrf: { secret?, field, header, dataKey, sessionKey } — secret defaults to
  // auth.secret; guards sessioned POSTs before actions run.
  let csrfInfo = null;
  if (csrf) {
    const secret = csrf.secret ?? auth?.secret ?? null;
    if (!secret) throw new Error('[Kiteframe] csrf.secret is required (or configure auth.secret)');
    csrfInfo = { ...CSRF_DEFAULTS, ...csrf, secret };
  }

  // Settle the auth guard / user context before routing. Runs before user
  // middleware so middleware can rely on ctx.session / ctx.user.
  const settleAuth = async (request) => {
    const empty = { session: null, user: null, rawToken: null };
    if (!authInfo?.secret) return empty; // no built-in cookies: middleware owns sessions
    if (!request.headers) return empty;
    const token = getCookie(request, authInfo.cookieName);
    const session = token ? verifySession(token, authInfo.secret) : null;
    const user = session && authInfo.getUser ? (await authInfo.getUser(session, request)) ?? null : null;
    return { session, user, rawToken: token };
  };

  const hasPermission = (user, perm) => Array.isArray(user?.permissions) && user.permissions.includes(perm);
  // auth spec: true (any session) | ['admin'] (role list) | 'todos:write'
  // (permission) | { permission } | { any: [...] } | { all: [...] } | predicate.
  const checkPermissions = (user, spec) => {
    if (spec && typeof spec === 'object') {
      if (spec.permission !== undefined) return hasPermission(user, spec.permission);
      if (Array.isArray(spec.all)) return spec.all.length > 0 && spec.all.every((p) => hasPermission(user, p));
      if (Array.isArray(spec.any)) return spec.any.some((p) => hasPermission(user, p));
    }
    return false;
  };

  // *.page.js metadata: { auth: true | [roles] | permission | {…} | fn, guest: true }
  // are enforced as 303 redirects before loaders/actions run.
  const pageMetaFor = async (match) => {
    if (match.route.pageMeta) return match.route.pageMeta;
    const mod = match.route.pageFile ? await loadModule(match.route.pageFile, !cacheTemplates) : null;
    const pageMeta = { layout: 'theme', ...((mod?.default && typeof mod.default === 'object') ? mod.default : {}) };
    match.route.pageMeta = pageMeta;
    return pageMeta;
  };

  const redirectTo = (location) => new Response(null, { status: 303, headers: { location } });

  const authGate = async (match, url, mwCtx) => {
    if (!authInfo) return null;
    const meta = await pageMetaFor(match);
    const authMode = meta.auth;
    if (authMode === undefined || authMode === false) {
      if (meta.guest && mwCtx[authInfo.sessionKey]) return redirectTo(authInfo.homePath);
      return null;
    }
    const session = mwCtx[authInfo.sessionKey];
    const user = mwCtx[authInfo.userKey];
    if (!session) {
      const next = encodeURIComponent(url.pathname + url.search);
      const location = authInfo.loginPath.includes('{next}')
        ? authInfo.loginPath.replace('{next}', next)
        : `${authInfo.loginPath}?next=${next}`;
      return redirectTo(location);
    }
    let denied = false;
    if (Array.isArray(authMode)) denied = !authMode.includes(user?.role);
    else if (typeof authMode === 'string') denied = !hasPermission(user, authMode);
    else if (authMode && typeof authMode === 'object') denied = !checkPermissions(user, authMode);
    else if (typeof authMode === 'function') {
      try { denied = !authMode({ session, user, url }); }
      catch (err) { denied = true; console.error('[Kiteframe] auth predicate threw — denying:', err); }
    }
    if (denied) return redirectTo(authInfo.homePath);
    return null;
  };

  // CSRF gate: every POST hitting an action must carry a token matching the
  // live session. Anonymous requests pass (nothing session-fixed to attack).
  const csrfGate = (request, form, mwCtx, binding) => {
    if (!csrfInfo) return null;
    const session = mwCtx[csrfInfo.sessionKey];
    if (!session) return null;
    const provided = form.get(csrfInfo.field) ?? request.headers.get(csrfInfo.header);
    if (provided && csrfMatches(binding, csrfInfo.secret, provided)) return null;
    return new Response('CSRF token missing or invalid', { status: 403 });
  };

  // The CSRF token binds to the session: the built-in raw cookie when present,
  // otherwise the (middleware-provided) session object itself — so third-party
  // auth (Better Auth, Lucia, …) gets per-session tokens too, never a constant.
  const csrfBinding = (settled, mwCtx) => {
    if (!csrfInfo) return null;
    if (settled.rawToken) return settled.rawToken;
    const session = mwCtx[csrfInfo.sessionKey];
    return session ? JSON.stringify(session) : null;
  };

  const finish = async (request, url, mwCtx, res) => {
    let out = res;
    for (const hook of respondHooks) {
      try {
        const result = await hook(out, {
          request,
          method: request.method,
          pathname: url.pathname,
          query: Object.fromEntries(url.searchParams),
          status: out.status,
          headers: Object.fromEntries(out.headers),
          requestHeaders: Object.fromEntries(request.headers),
          ctx: mwCtx,
        });
        if (result instanceof Response) {
          out = result;
        } else if (result && typeof result === 'object') {
          const existing = Object.fromEntries(out.headers);
          const setCookies = typeof out.headers?.getSetCookie === 'function' ? out.headers.getSetCookie() : [];
          delete existing['set-cookie'];
          out = new Response(out.status >= 200 && out.status !== 204 && out.status !== 304 ? out.body : null, {
            status: out.status,
            headers: { ...existing, ...result },
          });
          for (const cookie of setCookies) out.headers.append('set-cookie', cookie);
        }
      } catch (err) {
        console.error('[Kiteframe] respond hook failed:', err);
      }
    }
    // Internal cache markers never reach clients.
    out.headers.delete('x-kitekit-cache-hash');
    return out;
  };

  let closing;
  return {
    routes,
    async handle(request) {
      const url = new URL(request.url);
      // 0. Locale from the URL prefix (/de/todos); the stripped path drives
      // routing, middleware scoping and cache keys.
      const { locale, pathname } = resolveLocale(url.pathname);
      // 1. Session/user context (available to every middleware, loader, action).
      let mwCtx = { ...(locale ? { locale } : {}) };
      const settled = await settleAuth(request);
      if (authInfo) {
        mwCtx[authInfo.sessionKey] = settled.session;
        mwCtx[authInfo.userKey] = settled.user;
      }
      // 2. Middleware runs before routing. A Response short-circuits; `toRoute`
      // skips the remaining middleware; an object extends ctx for routes.
      for (const { path: mwPath, handler } of mwEntries) {
        if (mwPath && pathname !== mwPath && !pathname.startsWith(mwPath.endsWith('/') ? mwPath : `${mwPath}/`)) continue;
        const result = await handler(request, {
          pathname: url.pathname, // full path incl. locale prefix
          params: null,
          query: Object.fromEntries(url.searchParams),
          ctx: mwCtx,
        });
        if (result instanceof Response) return finish(request, url, mwCtx, result);
        if (result === toRoute) break;
        if (result && typeof result === 'object') mwCtx = { ...mwCtx, ...result };
      }
      // 3. Auth guards (page metadata) — redirect before any loader/action runs.
      const methodMatched = match(request.method, pathname);
      if (methodMatched) {
        const gate = await authGate(methodMatched, url, mwCtx);
        if (gate) return finish(request, url, mwCtx, gate);
      }
      if (request.method === 'GET') {
        const m = methodMatched;
        if (!m) throw new NotFound(url.pathname);
        return finish(request, url, mwCtx, await renderPage(m, request, url, mwCtx, csrfBinding(settled, mwCtx), undefined, pathname));
      }
      if (request.method === 'POST') {
        const m = methodMatched;
        if (!m) throw new NotFound(url.pathname);
        const query = Object.fromEntries(url.searchParams);
        const form = new URLSearchParams(await request.text());
        const gate = csrfGate(request, form, mwCtx, csrfBinding(settled, mwCtx));
        if (gate) return finish(request, url, mwCtx, gate);
        const mod = await loadModule(m.route.actionFile, !cacheTemplates);
        const result = await mod.action({ params: m.params, query, form, request, ctx: routeContext(mwCtx), locale: mwCtx.locale ?? null });
        if (result instanceof Response) return finish(request, url, mwCtx, result);
        if (result instanceof ActionFailure) {
          // fail(): render the page in place with the failure's data merged
          // over the loader result (errors/values), uncached.
          const response = await renderPage(m, request, url, mwCtx, csrfBinding(settled, mwCtx), {
            status: result.status,
            extra: result.data ?? {},
            skipCache: true,
          });
          return finish(request, url, mwCtx, response);
        }
        return finish(request, url, mwCtx, new Response(null, { status: 303, headers: { location: result ?? url.pathname } }));
      }
      return finish(request, url, mwCtx, new Response('Method not allowed', { status: 405 }));
    },
    render404: (pathname) => render404(pathname),
    clearCache: () => cacheClear(),
    close() {
      closing ??= (async () => {
        const tasks = pluginObjects.filter((p) => p.close)
          .map((p) => Promise.resolve().then(() => p.close()));
        if (pool) tasks.push(pool.close());
        const results = await Promise.allSettled(tasks);
        const errors = results.filter((result) => result.status === 'rejected').map((result) => result.reason);
        if (errors.length) throw new AggregateError(errors, 'Kiteframe router cleanup failed');
      })();
      return closing;
    },
  };
}