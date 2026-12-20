// Opt-in React islands: adapter exports, SSR markup/payload safety, live
// on-demand bundling, static export under a base path, and real Chromium
// hydration/interaction checks using app-installed React.
import { test } from 'bun:test';
import assert from 'node:assert/strict';
import {
  cpSync, existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, symlinkSync, writeFileSync,
} from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { pathToFileURL } from 'node:url';
import { createRouter } from '../framework/router.js';
import { exportApp } from '../framework/export.js';
import { start } from '../framework/server.js';

const ROOT = path.join(import.meta.dir, '..');
const FIXTURE = path.join(ROOT, 'examples', 'react-islands');
const REACT_AVAILABLE = existsSync(path.join(FIXTURE, 'node_modules', 'react'))
  && existsSync(path.join(FIXTURE, 'node_modules', 'react-dom'));
const browser = process.env.KITE_BROWSER;
const needsReact = !REACT_AVAILABLE;

const hostile = '</script><script>window.__pwned = true</script><!-- & " \' \u2028 \u2029 \\ -->';

const writeApp = (files) => {
  const dir = mkdtempSync(path.join(os.tmpdir(), 'kite-react-test-'));
  for (const [rel, content] of Object.entries(files)) {
    const p = path.join(dir, rel);
    mkdirSync(path.dirname(p), { recursive: true });
    writeFileSync(p, content);
  }
  return dir;
};

const payloadsOf = (html) => {
  const out = [];
  const re = /<script type="application\/json" data-kite-react-state="([^"]+)">([\s\S]*?)<\/script>/g;
  for (const m of html.matchAll(re)) out.push({ id: m[1], raw: m[2], data: JSON.parse(m[2]) });
  return out;
};

test('react adapter exports/declarations are published and import without React installed', async () => {
  const pkg = JSON.parse(readFileSync(path.join(ROOT, 'package.json'), 'utf8'));
  assert.equal(pkg.dependencies?.react, undefined, 'react is not a framework dependency');
  assert.equal(pkg.dependencies?.['react-dom'], undefined, 'react-dom is not a framework dependency');
  for (const key of ['./react', './react/client']) {
    const entry = pkg.exports[key];
    assert.ok(entry, `${key} export exists`);
    assert.ok(existsSync(path.join(ROOT, entry.default)), `${entry.default} exists`);
    assert.ok(existsSync(path.join(ROOT, entry.types)), `${entry.types} exists`);
    assert.match(readFileSync(path.join(ROOT, entry.types), 'utf8'), /export /);
  }
  // Self-reference through the package exports map: the server adapter must
  // import cleanly in this React-free checkout (React loads lazily only when
  // an island actually renders).
  const mod = await import('kiteframe/react');
  assert.equal(typeof mod.reactIslands, 'function');
  const plugin = mod.reactIslands({ components: {}, prefix: 'kite-react' });
  assert.equal(plugin.name, 'react-islands');
  assert.equal(plugin.options.react.prefix, 'kite-react');
  assert.throws(() => mod.reactIslands({ prefix: 'bad prefix' }), /prefix/);
});

test('k-react works with the adapter but keeps apps without React working on plain pages', async () => {
  const dir = writeApp({
    'pages/index.html': '<p>plain</p>',
    'pages/bad.html': '<div k-react="Counter" k-with="{ n: 1 }"></div>',
    'pages/nested.html': '<div k-hydrate="x"><div k-react="Counter" k-with="{ n: 1 }"></div></div>',
    'pages/index.islands.js': 'export {};',
  });
  // 1. No adapter: k-react fails with an actionable message.
  const bare = await createRouter({ root: dir });
  try {
    const ok = await bare.handle(new Request('http://test.local/'));
    assert.equal(ok.status, 200);
    assert.ok((await ok.text()).includes('<p>plain</p>'));
    await assert.rejects(bare.handle(new Request('http://test.local/bad')), /reactIslands\(\) adapter plugin/);
  } finally {
    await bare.close();
  }
  // 2. Adapter configured in an app with no React installed: plain pages still
  // render; using k-react reports the app dependency requirement.
  const reactAdapter = pathToFileURL(path.join(ROOT, 'framework', 'react.js')).href;
  const files = {
    'plugins/react.js': `import { reactIslands } from ${JSON.stringify(reactAdapter)}; export default reactIslands({ components: {} });`,
  };
  for (const [rel, content] of Object.entries(files)) {
    const p = path.join(dir, rel);
    mkdirSync(path.dirname(p), { recursive: true });
    writeFileSync(p, content);
  }
  const withAdapter = await createRouter({ root: dir });
  try {
    const ok = await withAdapter.handle(new Request('http://test.local/'));
    assert.equal(ok.status, 200);
    assert.ok((await ok.text()).includes('<p>plain</p>'));
    await assert.rejects(withAdapter.handle(new Request('http://test.local/bad')), /bun add react react-dom/);
  } finally {
    await withAdapter.close();
    rmSync(dir, { recursive: true, force: true });
  }
});

test.skipIf(needsReact)('SSR renders React islands with explicit JSON props, unique prefixes and intact markup', async () => {
  const router = await createRouter({ root: FIXTURE });
  try {
    const res = await router.handle(new Request('http://test.local/'));
    assert.equal(res.status, 200);
    const html = await res.text();

    // No k-react directive attributes survive; React markup is raw server HTML.
    assert.ok(!/\bk-react(=|\s|>)/.test(html), 'k-react directives consumed');
    assert.ok(html.includes('data-kite-react="Counter"'));
    assert.equal((html.match(/data-kite-react-mode="hydrate"/g) ?? []).length, 2);
    assert.equal((html.match(/data-kite-react-mode="client"/g) ?? []).length, 1);
    assert.match(html, /data-kite-react-id="kite-react-1"[^>]*><section class="counter" aria-labelledby="_kite-react-1-R_0_">/);
    assert.match(html, /data-kite-react-id="kite-react-2"[^>]*><section class="counter" aria-labelledby="_kite-react-2-R_0_">/);
    assert.match(html, /data-kite-react-id="kite-react-3"[^>]*><\/div>/);
    assert.ok(html.includes('<output data-counter-output="true">3</output>'));
    assert.ok(html.includes('<output data-counter-output="true">10</output>'));
    // Static wrapper attributes survive on the mount node.
    assert.match(html, /<div class="second" data-kite-react="Counter"/);

    // Hostile-but-valid string: escaped in SSR text, escaped in payload, exact
    // after JSON.parse.
    assert.ok(!html.includes('<script>window.__pwned'));
    const payloads = payloadsOf(html);
    assert.deepEqual(payloads.map((p) => p.id), ['kite-react-1', 'kite-react-2', 'kite-react-3']);
    assert.deepEqual(payloads[0].data, {
      name: 'Counter',
      props: { initial: 3, label: 'First counter', step: 2 },
      mode: 'hydrate',
      prefix: 'kite-react-1-',
    });
    assert.deepEqual(payloads[1].data.props, { initial: 10, label: 'Second counter', note: hostile });
    assert.deepEqual(payloads[2].data, {
      name: 'Counter',
      props: { initial: 100, label: 'Client-only counter', step: 5 },
      mode: 'client',
      prefix: 'kite-react-3-',
    });
    for (const p of payloads) {
      assert.ok(!p.raw.includes('</script'), 'payload cannot terminate its script tag');
      assert.ok(!p.raw.includes('<!--'), 'payload cannot open an HTML comment');
      assert.ok(/\\u003c/.test(p.raw) || !p.raw.includes('<'), 'angle brackets are escaped');
    }
    assert.ok(payloads[1].raw.includes('\\u2028') && payloads[1].raw.includes('\\u2029'));
    // Loader-only data never rides along: only explicit k-with props are serialized.
    assert.ok(!html.includes('loader-only-secret'));
    assert.ok(!('serverOnly' in payloads[1].data.props));

    // Page entry + native Fine island still work alongside React.
    assert.ok(html.includes('<script type="module" src="/pages/index.islands.js"></script>'));
    assert.ok(html.includes('data-kite="fine-count"'));
    assert.ok(html.includes('<output>1</output>'));

    // A page without islands ships no entry and no React markup/payload.
    const plain = await (await router.handle(new Request('http://test.local/plain'))).text();
    assert.ok(plain.includes('<h1>Plain page</h1>'));
    assert.ok(!plain.includes('data-kite-react'));
    assert.ok(!plain.includes('islands.js'));
    assert.ok(!plain.includes('data-kite'));
  } finally {
    await router.close();
  }
});

test.skipIf(needsReact)('React islands work inside k-for lists and layouts with unique stable prefixes', async () => {
  const dir = writeApp({
    'layouts/default.html': '<html><body><div k-react="Counter" k-with="{ initial: 0, label: \'layout\' }"></div><main k-html="children"></main></body></html>',
    'pages/index.html': '<div k-for="(n, i) in items" k-react="Counter" k-with="{ initial: n, label: \'item \' + i }"></div>',
    'pages/index.loader.js': 'export const loader = () => ({ items: [2, 3] });',
    'pages/index.islands.js': 'export {};',
    'plugins/react.js': `import { reactIslands } from ${JSON.stringify(pathToFileURL(path.join(ROOT, 'framework', 'react.js')).href)};\n`
      + `import { Counter } from ${JSON.stringify(pathToFileURL(path.join(FIXTURE, 'components', 'Counter.tsx')).href)};\n`
      + 'export default reactIslands({ components: { Counter } });',
    'themes/default/index.js': 'export default {};',
  });
  symlinkSync(path.join(FIXTURE, 'node_modules'), path.join(dir, 'node_modules'), 'dir');
  const router = await createRouter({ root: dir });
  try {
    const html = await (await router.handle(new Request('http://test.local/'))).text();
    const payloads = payloadsOf(html);
    // Payload order follows DOM order (layout wrapper mounts before <main>),
    // while ids/prefixes are assigned during render — both must be unique,
    // stable, and pair each payload with its SSR useId output.
    assert.equal(payloads.length, 3);
    assert.deepEqual(payloads.map((p) => p.data.props.label).sort(), ['item 0', 'item 1', 'layout']);
    assert.deepEqual(payloads.map((p) => p.id).sort(), ['kite-react-1', 'kite-react-2', 'kite-react-3']);
    for (const p of payloads) {
      assert.equal(p.data.prefix, `${p.id}-`);
      assert.ok(html.includes(`id="_${p.data.prefix}R_0_"`), `ssr useId for ${p.id}`);
    }
    assert.equal((html.match(/src="\/pages\/index\.islands\.js"/g) ?? []).length, 1, 'entry injected once');
  } finally {
    await router.close();
    rmSync(dir, { recursive: true, force: true });
  }
});

test.skipIf(needsReact)('k-react validates props/nesting/component names with actionable errors', async () => {
  const dir = writeApp({
    'pages/index.html': '<p>hi</p>',
    'pages/array.html': '<div k-react="Counter" k-with="[1, 2]"></div>',
    'pages/nested.html': '<div k-hydrate="x"><div k-react="Counter" k-with="{ initial: 1 }"></div></div>',
    'pages/missing.html': '<div k-react="Nope" k-with="{ initial: 1 }"></div>',
    'pages/badprops.html': '<div k-react="Counter" k-with="{ fn: () => 1 }"></div>',
    'pages/cycle.html': '<div k-react="Counter" k-with="cyclic"></div>',
    'pages/cycle.loader.js': 'const a = {}; a.self = a; export const loader = () => ({ cyclic: a });',
    'pages/good.html': '<div k-react="Counter" k-with="{ initial: 2, label: \'ok\' }"></div>',
    'pages/good.islands.js': 'export {};',
    'plugins/react.js': `import { reactIslands } from ${JSON.stringify(pathToFileURL(path.join(ROOT, 'framework', 'react.js')).href)};\n`
      + `import { Counter } from ${JSON.stringify(pathToFileURL(path.join(FIXTURE, 'components', 'Counter.tsx')).href)};\n`
      + 'export default reactIslands({ components: { Counter } });',
  });
  symlinkSync(path.join(FIXTURE, 'node_modules'), path.join(dir, 'node_modules'), 'dir');
  const router = await createRouter({ root: dir });
  try {
    const good = await (await router.handle(new Request('http://test.local/good'))).text();
    assert.ok(good.includes('data-kite-react-id="kite-react-1"'));
    await assert.rejects(router.handle(new Request('http://test.local/array')), /k-with on a React island expects an object/);
    await assert.rejects(router.handle(new Request('http://test.local/nested')), /cannot be nested inside k-hydrate/);
    await assert.rejects(router.handle(new Request('http://test.local/missing')), /not registered with reactIslands/);
    await assert.rejects(router.handle(new Request('http://test.local/badprops')), /JSON-serializable/);
    await assert.rejects(router.handle(new Request('http://test.local/cycle')), /circular reference/);
  } finally {
    await router.close();
    rmSync(dir, { recursive: true, force: true });
  }
});

test.skipIf(needsReact)('live server bundles client entries on demand and serves pages without React bytes', async () => {
  const server = await start({ root: FIXTURE, port: 0, clientBundle: true });
  try {
    const base = `http://127.0.0.1:${server.port}`;
    const home = await (await fetch(`${base}/`)).text();
    assert.ok(home.includes('data-kite-react-mode="hydrate"'));
    const jsRes = await fetch(`${base}/pages/index.islands.js`);
    assert.equal(jsRes.status, 200);
    assert.match(jsRes.headers.get('content-type') ?? '', /javascript/);
    const js = await jsRes.text();
    assert.ok(js.includes('hydrateRoot') && js.includes('createRoot'), 'React client runtime bundled');
    assert.ok(!js.includes('process.env'), 'browser bundle has no unresolved process.env');
    const plain = await (await fetch(`${base}/plain`)).text();
    assert.ok(!plain.includes('data-kite-react') && !plain.includes('islands.js'));
    // Repeated requests stay cacheable and complete.
    const again = await fetch(`${base}/pages/index.islands.js`);
    assert.equal(again.status, 200);
    assert.equal((await again.text()).length, js.length);
  } finally {
    await server.stop(true);
  }
});

// ----------------------------------------------------------- Chromium helpers

const runChromium = async (url, profileDir) => {
  const child = Bun.spawn([
    browser, '--headless', '--disable-gpu', '--no-first-run', '--disable-background-networking', '--enable-logging=stderr',
    '--user-data-dir=' + profileDir, '--virtual-time-budget=6000', '--dump-dom', url,
  ], { stdout: 'pipe', stderr: 'pipe', signal: AbortSignal.timeout(20_000) });
  const [html, stderr, status] = await Promise.all([child.stdout.text(), child.stderr.text(), child.exited]);
  return { html, stderr, status };
};

const decodeAttr = (value) => value
  .replace(/&quot;/g, '"')
  .replace(/&#39;|&apos;/g, "'")
  .replace(/&lt;/g, '<')
  .replace(/&gt;/g, '>')
  .replace(/&amp;/g, '&');

const resultOf = (html) => {
  const match = html.match(/data-result="([^"]*)"/);
  assert.ok(match, `page wrote data-result\n${html.slice(0, 2000)}`);
  return JSON.parse(decodeAttr(match[1]));
};

// Harness app: copies the real example's component/loader/page/entry, adds a
// pre-module marker script (proves hydrated DOM nodes are reused, not replaced),
// an error/warning collector, and post-load clicks on every island. Also boots
// React twice to prove duplicate mounting is a no-op.
const makeHarnessApp = () => {
  const dir = mkdtempSync(path.join(os.tmpdir(), 'kite-react-harness-'));
  for (const rel of ['components/Counter.tsx', 'pages/index.loader.js', 'pages/index.html', 'pages/plain.html', 'public/style.css']) {
    const dest = path.join(dir, rel);
    mkdirSync(path.dirname(dest), { recursive: true });
    cpSync(path.join(FIXTURE, rel), dest);
  }
  symlinkSync(path.join(FIXTURE, 'node_modules'), path.join(dir, 'node_modules'), 'dir');
  mkdirSync(path.join(dir, 'plugins'), { recursive: true });
  writeFileSync(path.join(dir, 'plugins', 'react.js'),
    `import { reactIslands } from ${JSON.stringify(pathToFileURL(path.join(ROOT, 'framework', 'react.js')).href)};\n`
    + `import { Counter } from '../components/Counter.tsx';\n`
    + 'export default reactIslands({ components: { Counter } });\n');
  const entry = readFileSync(path.join(FIXTURE, 'pages', 'index.islands.js'), 'utf8');
  writeFileSync(path.join(dir, 'pages', 'index.islands.js'), `${entry}\nbootReact();\n`);
  mkdirSync(path.join(dir, 'layouts'), { recursive: true });
  writeFileSync(path.join(dir, 'layouts', 'default.html'), `<!doctype html>
<html lang="en">
<head>
  <meta charset="utf-8">
  <link rel="stylesheet" href="/public/style.css">
  <title k-text="title">React harness</title>
  <script>
    window.__errors = [];
    const __err = console.error;
    console.error = (...args) => { window.__errors.push(args.map((arg) => String(arg)).join(' ')); __err.apply(console, args); };
  </script>
</head>
<body>
  <main k-html="children"></main>
  <script>
    // Runs while parsing, after SSR markup exists and before the module entry
    // executes: stamp hydrated nodes to detect DOM replacement.
    document.querySelectorAll('[data-kite-react-mode="hydrate"] [data-counter-label], [data-kite-react-mode="hydrate"] output, [data-kite-react-mode="hydrate"] button')
      .forEach((el) => { el.__ssrMarker = true; });
  </script>
  <script>
    window.addEventListener('load', () => {
      // Let client-only createRoot commits land before clicking every island.
      setTimeout(() => {
      document.querySelectorAll('[data-kite-react] button').forEach((button) => button.click());
      const fineButton = document.querySelector('[data-kite="fine-count"] button');
      if (fineButton) fineButton.click();
      setTimeout(() => {
        const roots = [...document.querySelectorAll('[data-kite-react]')];
        const hydrated = roots.filter((root) => root.getAttribute('data-kite-react-mode') === 'hydrate');
        const clientOnly = roots.filter((root) => root.getAttribute('data-kite-react-mode') === 'client');
        document.body.dataset.result = JSON.stringify({
          reactOutputs: roots.map((root) => root.querySelector('[data-counter-output]')?.textContent ?? null),
          fineOutput: document.querySelector('[data-kite="fine-count"] output')?.textContent ?? null,
          preserved: hydrated.length > 0 && hydrated.every((root) =>
            [...root.querySelectorAll('[data-counter-label], output, button')]
              .every((el) => el.__ssrMarker === true)),
          ids: hydrated.map((root) => root.querySelector('[data-counter-label]')?.id ?? null),
          note: hydrated[1]?.querySelector('.note')?.textContent ?? null,
          clientOnlyMounted: clientOnly.length === 1 && clientOnly.every((root) => root.hasAttribute('data-kite-react-mounted')),
          mounted: roots.every((root) => root.hasAttribute('data-kite-react-mounted')),
          errors: window.__errors,
          pwned: window.__pwned ?? null,
        });
      }, 80);
      }, 30);
    });
  </script>
</body>
</html>`);
  return dir;
};

const assertHarnessResult = (result, ssrHtml) => {
  assert.deepEqual(result.reactOutputs, ['5', '11', '105'], `independent React instances increment once each: ${JSON.stringify(result)}`);
  assert.equal(result.fineOutput, '2', 'native Fine island still clicks');
  assert.equal(result.preserved, true, 'hydrated DOM nodes are adopted, not replaced');
  assert.equal(result.ids.length, 2);
  assert.notEqual(result.ids[0], result.ids[1], 'useId values are unique per instance');
  const ssrIds = [...ssrHtml.matchAll(/<h2 id="([^"]+)" data-counter-label/g)].map((m) => m[1]);
  assert.deepEqual(result.ids, ssrIds, 'useId values match SSR (stable identifierPrefix)');
  assert.equal(result.note, hostile, 'hostile string round-trips exactly');
  assert.equal(result.clientOnlyMounted, true, 'client-only React island mounts via createRoot');
  assert.equal(result.mounted, true);
  assert.deepEqual(result.errors, [], 'no hydration warnings/errors');
  assert.equal(result.pwned, null);
};

test.skipIf(!browser || needsReact)('Chromium: live app hydrates, clicks React + Fine islands, preserves DOM, no warnings', async () => {
  const dir = makeHarnessApp();
  const profile = mkdtempSync(path.join(os.tmpdir(), 'kite-react-chrome-'));
  let server;
  try {
    server = await start({ root: dir, port: 0, clientBundle: true });
    const url = `http://127.0.0.1:${server.port}/`;
    const ssrHtml = await (await fetch(url)).text();
    const { html, stderr, status } = await runChromium(url, profile);
    assert.equal(status, 0, stderr);
    assertHarnessResult(resultOf(html), ssrHtml);
  } finally {
    await server?.stop(true);
    rmSync(profile, { recursive: true, force: true });
    rmSync(dir, { recursive: true, force: true });
  }
}, 30_000);

test.skipIf(!browser || needsReact)('Chromium: static export under a nonroot base path hydrates React + Fine islands', async () => {
  const dir = makeHarnessApp();
  const profile = mkdtempSync(path.join(os.tmpdir(), 'kite-react-chrome-'));
  let server;
  try {
    const report = await exportApp({ root: dir, out: path.join(dir, 'dist'), base: '/site' });
    assert.ok(report.pages.includes('index.html'));
    const exportedHome = readFileSync(path.join(report.out, 'index.html'), 'utf8');
    assert.ok(exportedHome.includes('src="/site/pages/index.islands.js"'), 'entry URL rewritten under base');
    assert.ok(exportedHome.includes('href="/site/public/style.css"'), 'asset URL rewritten under base');
    assert.ok(existsSync(path.join(report.out, 'pages', 'index.islands.js')), JSON.stringify(report));
    const exportedEntry = readFileSync(path.join(report.out, 'pages', 'index.islands.js'), 'utf8');
    assert.ok(exportedEntry.includes('_kite/'), 'page entry shares a split runtime chunk');
    const exportedPlain = readFileSync(path.join(report.out, 'plain.html'), 'utf8');
    assert.ok(!exportedPlain.includes('type="module"') && !exportedPlain.includes('data-kite-react="'),
      'plain page gets no entry script or React island markup');
    const statuses = [];
    server = Bun.serve({
      hostname: '127.0.0.1',
      port: 0,
      async fetch(request) {
        const pathname = new URL(request.url).pathname;
        if (!pathname.startsWith('/site/')) return new Response('Not found', { status: 404 });
        const rel = pathname.slice('/site/'.length) || 'index.html';
        const file = Bun.file(path.join(report.out, rel));
        const exists = await file.exists();
        statuses.push(`${exists ? 200 : 404} ${pathname}`);
        return exists ? new Response(file) : new Response('Not found', { status: 404 });
      },
    });
    const url = `http://127.0.0.1:${server.port}/site/`;
    const ssrHtml = await (await fetch(url)).text();
    const { html, stderr, status } = await runChromium(url, profile);
    assert.equal(status, 0, stderr);
    assertHarnessResult(resultOf(html), ssrHtml);
    assert.ok(statuses.every((line) => line.startsWith('200 ')), `all browser assets resolve under /site:\n${statuses.join('\n')}`);
    assert.ok(statuses.some((line) => line.includes('/site/pages/index.islands.js')));
    assert.ok(statuses.some((line) => line.includes('/site/_kite/')));
  } finally {
    await server?.stop(true);
    rmSync(profile, { recursive: true, force: true });
    rmSync(dir, { recursive: true, force: true });
  }
}, 30_000);

test.skipIf(!browser || needsReact)('Chromium: real example fixture hydrates live and exported under /site', async () => {
  const profile = mkdtempSync(path.join(os.tmpdir(), 'kite-react-chrome-'));
  let server;
  let staticServer;
  let outDir;
  try {
    const check = (html) => {
      assert.equal((html.match(/data-kite-react-mounted=""/g) ?? []).length, 3, 'all 3 islands mounted');
      assert.deepEqual([...html.matchAll(/<output[^>]*>([^<]*)<\/output>/g)].map((m) => m[1]), ['3', '10', '100', '1']);
      assert.ok(html.includes('data-kite="fine-count"'));
      assert.ok(html.includes('window.KiteFine') || html.includes('<output>1</output>'));
    };
    // Live fixture via its own start module (clientBundle + plugins/react.js).
    const live = await import(pathToFileURL(path.join(FIXTURE, 'start.js')).href);
    server = await live.startReactExample({ port: 0 });
    const liveUrl = `http://127.0.0.1:${server.port}/`;
    const liveRun = await runChromium(liveUrl, profile);
    assert.equal(liveRun.status, 0, liveRun.stderr);
    check(liveRun.html);
    await server.stop(true);
    server = null;

    // Static export of the real fixture with a nonroot base path.
    outDir = path.join(mkdtempSync(path.join(os.tmpdir(), 'kite-react-fixture-out-')), 'dist');
    const report = await exportApp({ root: FIXTURE, out: outDir, base: '/site' });
    assert.deepEqual(report.pages.sort(), ['index.html', 'plain.html']);
    const statuses = [];
    staticServer = Bun.serve({
      hostname: '127.0.0.1',
      port: 0,
      async fetch(request) {
        const pathname = new URL(request.url).pathname;
        if (!pathname.startsWith('/site/')) return new Response('Not found', { status: 404 });
        const file = Bun.file(path.join(report.out, pathname.slice('/site/'.length) || 'index.html'));
        const exists = await file.exists();
        statuses.push(`${exists ? 200 : 404} ${pathname}`);
        return exists ? new Response(file) : new Response('Not found', { status: 404 });
      },
    });
    const exportProfile = mkdtempSync(path.join(os.tmpdir(), 'kite-react-chrome-'));
    try {
      const exportedRun = await runChromium(`http://127.0.0.1:${staticServer.port}/site/`, exportProfile);
      assert.equal(exportedRun.status, 0, exportedRun.stderr);
      check(exportedRun.html);
      assert.ok(statuses.length > 0 && statuses.every((line) => line.startsWith('200 ')), statuses.join('\n'));
    } finally {
      rmSync(exportProfile, { recursive: true, force: true });
    }
  } finally {
    await server?.stop(true);
    await staticServer?.stop(true);
    rmSync(profile, { recursive: true, force: true });
    if (outDir) rmSync(path.dirname(outDir), { recursive: true, force: true });
  }
}, 40_000);
