// Shared client bundling for static export and the live `clientBundle` server.
//
// Keeps the existing Kiteframe conventions:
//   - `/fine.js` and `kiteframe/fine` resolve to the package's Fine runtime
//   - bare `react` / `react-dom/*` resolve from the APP root (app-installed)
//   - `kiteframe/react/client` resolves to the package's React client runtime
//   - root-absolute `/...` imports resolve against the app root (`/src/...`
//     against the engine checkout, matching the live static asset routes)

import path from 'node:path';
import { existsSync, readdirSync, statSync } from 'node:fs';
import packageMetadata from '../package.json' with { type: 'json' };

const ENGINE_ROOT = path.join(import.meta.dir, '..');
const RUNTIME_SOURCE = path.join(ENGINE_ROOT, 'public', 'fine.js');
const REACT_CLIENT_SOURCE = path.join(ENGINE_ROOT, 'framework', 'react-client.js');
const PACKAGE_NAME = packageMetadata.name;
const RUNTIME_SPECIFIER = `${PACKAGE_NAME}/fine`;
const REACT_CLIENT_SPECIFIER = `${PACKAGE_NAME}/react/client`;
const escapeRegExp = (value) => value.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
const RESOLVE_FILTER = new RegExp(`^(?:/|${escapeRegExp(PACKAGE_NAME)}/(?:fine|react/client)$)`);
const REACT_FILTER = /^(?:react|react-dom)(?:\/.*)?$/;
const NODE_ENV = JSON.stringify(process.env.NODE_ENV === 'development' ? 'development' : 'production');

function kiteClientPlugins(appRoot, runtimeEntry) {
  return [{
    name: 'kitekit-client-urls',
    setup(builder) {
      // App-installed React, even when the framework checkout lives outside
      // the app directory (or the app is a fixture in this repository).
      builder.onResolve({ filter: REACT_FILTER }, ({ path: specifier }) => {
        try {
          return { path: Bun.resolveSync(specifier, appRoot) };
        } catch {
          return undefined;
        }
      });
      builder.onResolve({ filter: RESOLVE_FILTER }, ({ path: url, kind }) => {
        if (url === '/fine.js' || url === RUNTIME_SPECIFIER || url === runtimeEntry) {
          return { path: runtimeEntry, namespace: 'kitekit-runtime' };
        }
        if (url === REACT_CLIENT_SPECIFIER) {
          return { path: REACT_CLIENT_SOURCE };
        }
        if (kind === 'entry-point-build' || url === RUNTIME_SOURCE) return;
        if (url.startsWith('//')) return { path: url, external: true };
        return { path: path.join(url.startsWith('/src/') ? ENGINE_ROOT : appRoot, url) };
      });
      builder.onLoad({ filter: /fine\.js$/, namespace: 'kitekit-runtime' }, () => ({
        contents: `export * from ${JSON.stringify(RUNTIME_SOURCE)};`,
        loader: 'js',
      }));
    },
  }];
}

const checkBuild = (build, label) => {
  if (build.success !== false) return build;
  const details = (build.logs ?? []).map((log) => String(log)).join('\n');
  throw new Error(`[Kiteframe] client bundle failed for ${label}${details ? `:\n${details}` : ''}`);
};

// Static export: write all page entries plus the shared Fine runtime into
// outdir, splitting shared chunks under _kite/.
export async function buildClientEntries({ root, outdir, entries }) {
  const appRoot = path.resolve(root);
  const runtimeEntry = path.join(appRoot, 'fine.js');
  const build = checkBuild(await Bun.build({
    entrypoints: [runtimeEntry, ...[...entries].map((url) => path.join(appRoot, url))],
    root: appRoot,
    outdir,
    target: 'browser',
    splitting: entries.size > 0,
    define: { 'process.env.NODE_ENV': NODE_ENV },
    naming: { entry: '[dir]/[name].[ext]', chunk: '_kite/[name]-[hash].[ext]' },
    plugins: kiteClientPlugins(appRoot, runtimeEntry),
  }), 'static export');
  return build.outputs.map((output) => path.relative(outdir, output.path).split(path.sep).join('/'));
}

// Live server: bundle one client entry in memory (single self-contained ESM
// response; no temp files or extra output directory).
export async function bundleClientEntry({ root, entry }) {
  const appRoot = path.resolve(root);
  const runtimeEntry = path.join(appRoot, 'fine.js');
  const build = checkBuild(await Bun.build({
    entrypoints: [entry],
    root: appRoot,
    target: 'browser',
    format: 'esm',
    write: false,
    define: { 'process.env.NODE_ENV': NODE_ENV },
    plugins: kiteClientPlugins(appRoot, runtimeEntry),
  }), entry);
  const output = build.outputs.find((item) => item.kind === 'entry-point') ?? build.outputs[0];
  if (!output) throw new Error(`[Kiteframe] client bundle produced no output for ${entry}`);
  return await output.text();
}

// Source fingerprint for live on-demand bundles: any app JS/TS/JSX/TSX/JSON
// change invalidates cached bundles (dev reload + production correctness).
function sourceSignature(root) {
  const parts = [];
  const skip = new Set(['node_modules', 'public', 'dist', '.git']);
  const sourceFile = /\.(?:js|jsx|ts|tsx|mjs|cjs|json)$/;
  const walk = (dir) => {
    let entries;
    try { entries = readdirSync(dir).sort(); } catch { return; }
    for (const entry of entries) {
      if (skip.has(entry)) continue;
      const abs = path.join(dir, entry);
      let stat;
      try { stat = statSync(abs); } catch { continue; }
      if (stat.isDirectory()) walk(abs);
      else if (sourceFile.test(entry)) {
        parts.push(`${path.relative(root, abs)}:${stat.mtimeMs}:${stat.size}`);
      }
    }
  };
  walk(root);
  return parts.join('|');
}

export function createClientBundler({ root }) {
  const appRoot = path.resolve(root);
  const cache = new Map();
  return {
    async bundle(entryPath) {
      const pagesDir = path.join(appRoot, 'pages');
      const abs = path.resolve(appRoot, `.${entryPath}`);
      if (!abs.startsWith(pagesDir + path.sep) || !abs.endsWith('.islands.js')) {
        throw new Error('[Kiteframe] client bundles are only served for pages/**/*.islands.js');
      }
      if (!existsSync(abs)) return null;
      const signature = sourceSignature(appRoot);
      const hit = cache.get(abs);
      if (hit?.signature === signature) return hit.js;
      const js = await bundleClientEntry({ root: appRoot, entry: abs });
      cache.set(abs, { signature, js });
      return js;
    },
    invalidate() {
      cache.clear();
    },
  };
}
