// Static export: render routes through the normal router, copy static assets
// and bundle client modules for the export directory.
//
// Honest boundaries (skipped with a reason, never wrong output):
//   - pages with auth/guest guards or actions (they need a live session/route)
//   - dynamic segments unless *.page.js declares `export: ['a', 'b']` values
// Loaders run with an empty ctx (no session) — the static truth about the page.
//
//   import { exportApp } from './export.js';
//   const report = await exportApp({ root: 'app', out: 'dist', base: '/site' });
import path from 'node:path';
import { mkdirSync, writeFileSync, existsSync, readdirSync, statSync, copyFileSync } from 'node:fs';
import { pathToFileURL } from 'node:url';
import { createRouter } from './router.js';
import { parse } from '../src/parser.js';
import { buildClientEntries } from './client-bundle.js';

const rewriteUrls = (html, base) => base
  ? html.replace(/\b(href|src|action)="\/(?!\/)([^"]*)"/g, (_, attr, rest) => `${attr}="${base}/${rest}"`)
  : html;

// Bundle the browser runtime once so theme, component and page modules share
// the same registrations and reactive store (and app-installed React for
// entries that import kiteframe/react/client).
async function buildClientAssets(root, outRoot, entries) {
  return buildClientEntries({ root, outdir: outRoot, entries });
}

export async function exportApp({ root, out = 'dist', base = '', i18n = null } = {}) {
  const router = await createRouter({ root, i18n });
  try {
    return await exportRoutes(router, path.resolve(root), out, base.replace(/\/+$/, ''), i18n);
  } finally {
    await router.close();
  }
}

async function exportRoutes(router, root, out, base, i18n) {
  const outRoot = path.resolve(root, out);
  const report = { pages: [], assets: [], skipped: [] };
  const clientEntries = new Set();

  // i18n: the default locale exports unprefixed; every other locale exports
  // under its prefix (/de/todos → de/todos.html).
  const localeVariants = (routePath) => {
    if (!i18n) return [routePath];
    const locales = i18n.locales ?? [i18n.defaultLocale ?? 'en'];
    const def = i18n.defaultLocale ?? locales[0];
    const prefixed = (l) => `/${l}${routePath === '/' ? '' : routePath}`;
    return [routePath, ...locales.filter((l) => l !== def).map(prefixed)];
  };
  const relFor = (pathname) => (pathname === '/' ? 'index.html' : `${pathname.slice(1).replace(/\/+$/, '')}.html`);

  const write = (rel, content) => {
    const p = path.join(outRoot, rel);
    mkdirSync(path.dirname(p), { recursive: true });
    writeFileSync(p, content);
    return p;
  };

  const savePage = async (pathname) => {
    const response = await router.handle(new Request('http://export.local' + pathname));
    const html = await response.text();
    // Ignore code samples and JSON payloads when collecting module entrypoints.
    const visit = (node) => {
      if (node.tag === 'script') {
        const type = node.attrs.find((attr) => attr.name.toLowerCase() === 'type')?.value;
        const src = node.attrs.find((attr) => attr.name.toLowerCase() === 'src')?.value;
        if (type === 'module' && src?.startsWith('/') && !src.startsWith('//')) {
          const entry = new URL(src, 'http://export.local').pathname;
          if (entry !== '/fine.js') clientEntries.add(entry);
        }
      }
      for (const child of node.children ?? []) visit(child);
    };
    visit(parse(html));
    const rel = relFor(pathname);
    write(rel, rewriteUrls(html, base));
    report.pages.push(rel);
  };

  // 1. Pages — one GET per route through the real pipeline.
  for (const route of router.routes) {
    const meta = route.pageFile
      ? (await import(pathToFileURL(route.pageFile).href)).default ?? {}
      : {};
    if (meta.auth !== undefined || meta.guest !== undefined) {
      report.skipped.push(`${route.path}: guard (auth/guest)`);
      continue;
    }
    if (route.actionFile) {
      report.skipped.push(`${route.path}: has an action (needs a live server)`);
      continue;
    }
    if (route.params.length) {
      if (!Array.isArray(meta.export) || meta.export.length === 0) {
        report.skipped.push(`${route.path}: dynamic — add "export: [...]" to its page.js to enumerate`);
        continue;
      }
      for (const value of meta.export) {
        const params = { [route.params[0]]: String(value) };
        const concrete = route.path.replace(/\[(\w+)\]/g, (_, name) => encodeURIComponent(params[name] ?? ''));
        for (const pathname of localeVariants(concrete)) {
          await savePage(pathname);
        }
      }
      continue;
    }
    for (const pathname of localeVariants(route.path)) {
      await savePage(pathname);
    }
  }

  // 2. Copy public assets and bundle the modules referenced by rendered pages.
  const copyTree = (src) => {
    const walk = (d) => {
      for (const entry of readdirSync(d)) {
        const p = path.join(d, entry);
        if (statSync(p).isDirectory()) walk(p);
        else {
          const rel = path.relative(root, p).split(path.sep).join('/');
          const dest = path.join(outRoot, rel);
          mkdirSync(path.dirname(dest), { recursive: true });
          copyFileSync(p, dest);
          report.assets.push(rel);
        }
      }
    };
    walk(src);
  };
  for (const dir of ['public', 'themes', 'components']) {
    const abs = path.join(root, dir);
    if (existsSync(abs)) {
      mkdirSync(path.join(outRoot, dir), { recursive: true });
      copyTree(abs);
    }
  }
  mkdirSync(outRoot, { recursive: true });
  const clientAssets = await buildClientAssets(root, outRoot, clientEntries);
  report.assets = [...new Set([...report.assets, ...clientAssets])];
  return { ...report, out: outRoot };
}
