#!/usr/bin/env bun
// Kiteframe CLI — zero-dependency scaffolder.
//
//   bun framework/cli.js new my-app                 # imports from the installed package
//   bun framework/cli.js new my-app --framework .   # relative imports into THIS checkout
//   kiteframe new my-app                              # same, via package bin
import { mkdirSync, writeFileSync, existsSync, readdirSync, readFileSync, realpathSync } from 'node:fs';
import path from 'node:path';
import { pathToFileURL } from 'node:url';

const ROOT = path.join(import.meta.dir, '..');
const { name: PACKAGE_NAME, version: VERSION } = JSON.parse(readFileSync(path.join(ROOT, 'package.json'), 'utf8'));

const usage = () => {
  console.log(`kiteframe ${VERSION}

  kiteframe new <name> [--framework <path>]   scaffold a new app
  kiteframe routes [--root <dir>]             print the route table with metadata
  kiteframe export [--root <dir>] [--out <dir>] [--base <path>]
                                            pre-render pages + assets to static HTML
  kiteframe --version`);
};

const write = (target, rel, content) => {
  const p = path.join(target, rel);
  mkdirSync(path.dirname(p), { recursive: true });
  writeFileSync(p, content);
};

function scaffold(target, frameworkPath) {
  if (existsSync(target) && readdirSync(target).length > 0) {
    console.error(`[kiteframe] ${target} is not empty — refusing to overwrite`);
    process.exit(1);
  }
  mkdirSync(target, { recursive: true });
  // Relative imports into a local checkout make the scaffold runnable right
  // away; otherwise use the published package name. Realpaths
  // keep the sums stable across /var → /private/var style symlinks, and the
  // base is computed per importing file (its own directory).
  const targetReal = realpathSync(target);
  const frameworkReal = frameworkPath ? realpathSync(path.resolve(frameworkPath)) : null;
  // Bare-specifier mode uses the package's extension-less export keys; the
  // checkout mode needs real file paths (.js included).
  const ext = frameworkReal ? '.js' : '';
  const importFrom = (fileRel) => (!frameworkReal
    ? PACKAGE_NAME
    : (path.relative(path.dirname(path.join(targetReal, fileRel)), frameworkReal).split(path.sep).join('/') || '.'));

  const relApp = importFrom('start.js');
  const relTest = importFrom('test/smoke.test.js');

  write(target, 'package.json', JSON.stringify({
    name: path.basename(target),
    version: '0.0.0',
    type: 'module',
    scripts: { start: 'bun start.js', dev: 'bun --watch start.js', test: 'bun test' },
    ...(frameworkReal ? {} : { dependencies: { [PACKAGE_NAME]: `^${VERSION}` } }),
  }, null, 2) + '\n');

  write(target, 'start.js', `// Kiteframe entry: Bun.serve + file routing + static assets.
import { start } from '${relApp}/framework/server${ext}';

start({ root: import.meta.dir, port: Number(process.env.PORT || 3000) });

// The full stack is opt-in — sessions, guards, CSRF, headers, rate limiting:
//   import { rateLimit } from '${relApp}/framework/security${ext}';
//   start({
//     root: import.meta.dir,
//     auth: { secret: process.env.SESSION_SECRET },
//     csrf: {},
//     security: {},
//     middleware: [{ path: '/login', handler: rateLimit({ max: 5 }) }],
//   });
`);

  write(target, 'layouts/default.html', '<!doctype html>\n<html lang="en">\n<head>\n  <meta charset="utf-8">\n  <meta name="viewport" content="width=device-width, initial-scale=1">\n  <link rel="stylesheet" href="/public/style.css">\n  <title k-text="title">app</title>\n</head>\n<body>\n  <main k-html="children"></main>\n</body>\n</html>\n');

  write(target, 'pages/index.html', '<section>\n  <h1 k-text="greeting"></h1>\n  <p>Scaffolded with <code>kiteframe new</code> — router, loaders, layouts,\n     themes, islands and auth are all ready to use.</p>\n</section>\n');

  write(target, 'pages/index.loader.js', 'export const loader = ({ query }) => ({\n  title: \'Home\',\n  greeting: query.name ? \'Hello, \' + query.name + \'!\' : \'Hello from Kiteframe!\',\n});\n');

  write(target, 'pages/404.html', '<section>\n  <h1>Not found</h1>\n  <p>No route matches <code k-text="path"></code>.</p>\n</section>\n');

  write(target, 'public/style.css', 'body { max-width: 42rem; margin: 2rem auto; padding: 0 1rem; font: 16px/1.5 system-ui, sans-serif; }\nh1 { font-size: 1.6rem; }\ncode { background: #f0f0f4; padding: 0.1rem 0.3rem; border-radius: 4px; }\n');

  write(target, 'plugins/logger.js', '// Router plugin — discovered automatically from plugins/.\nexport default { name: \'request-logger\', middleware: (req) => console.log(`${req.method} ${new URL(req.url).pathname}`) };\n');

  write(target, 'test/smoke.test.js', `import { test } from 'bun:test';
import assert from 'node:assert/strict';
import { createRouter } from '${relTest}/framework/router${ext}';

test('app boots and renders the home page', async () => {
  const router = await createRouter({ root: import.meta.dir + '/..' });
  const res = await router.handle(new Request('http://localhost/'));
  assert.equal(res.status, 200);
  assert.ok((await res.text()).includes('<main><section>'));
});
`);

  console.log(`✔ scaffolded ${target}`);
  if (!frameworkReal) console.log('  bun install');
  console.log('  bun start.js    # dev server on :3000');
  console.log('  bun test        # smoke test');
}

const args = process.argv.slice(2);
const cmd = args[0];
if (!cmd || cmd === '--help' || cmd === '-h') usage();
else if (cmd === '--version' || cmd === '-v') console.log(VERSION);
else if (cmd === 'new') {
  const name = args[1];
  if (!name) { console.error('[kiteframe] `new` requires an app name'); usage(); process.exit(1); }
  const fwIdx = args.indexOf('--framework');
  const frameworkPath = fwIdx !== -1 ? args[fwIdx + 1] : null;
  if (frameworkPath && !existsSync(path.join(frameworkPath, 'framework', 'server.js'))) {
    console.error(`[kiteframe] --framework must point at a kiteframe checkout (framework/server.js not found)`);
    process.exit(1);
  }
  scaffold(path.resolve(name), frameworkPath);
} else if (cmd === 'routes') {
  // kiteframe routes [--root <dir>] — print the route table with metadata.
  const rootIdx = args.indexOf('--root');
  const root = path.resolve(rootIdx !== -1 ? args[rootIdx + 1] : '.');
  const { createRouter } = await import('./router.js');
  const router = await createRouter({ root });
  const lines = [
    ['GET', 'PATH', 'LOADER', 'ACTION', 'ISLANDS', 'META'].map((s) => s.padEnd(8)).join(' '),
  ];
  for (const r of router.routes) {
    let meta = { layout: 'theme' };
    if (r.pageFile) {
      const mod = await import(pathToFileURL(r.pageFile).href);
      meta = { ...meta, ...((mod.default && typeof mod.default === 'object') ? mod.default : {}) };
    }
    const bits = Object.entries(meta)
      .filter(([, v]) => v !== undefined)
      .map(([k, v]) => `${k}: ${typeof v === 'function' ? 'fn' : JSON.stringify(v)}`);
    lines.push([
      'GET'.padEnd(8),
      r.path.padEnd(20),
      (r.loaderFile ? '✓' : '—').padEnd(8),
      (r.actionFile ? '✓' : '—').padEnd(8),
      (r.islandsFile ? '✓' : '—').padEnd(8),
      bits.join(' ') || '—',
    ].join(' '));
  }
  console.log(`Routes under ${root}:`);
  console.log(lines.join('\n'));
} else if (cmd === 'export') {
  const flag = (name) => { const i = args.indexOf(`--${name}`); return i !== -1 ? args[i + 1] : null; };
  const root = path.resolve(flag('root') ?? '.');
  const out = flag('out') ?? 'dist';
  const base = flag('base') ?? '';
  const { exportApp } = await import('./export.js');
  const report = await exportApp({ root, out, base });
  console.log(`Exported ${report.pages.length} pages + ${report.assets.length} assets → ${report.out}`);
  for (const rel of report.pages) console.log(`  ${rel}`);
  if (report.skipped.length) {
    console.log(`Skipped (needs a live server):`);
    for (const reason of report.skipped) console.log(`  ${reason}`);
  }
} else {
  console.error(`[kiteframe] unknown command "${cmd}"`);
  usage();
  process.exit(1);
}