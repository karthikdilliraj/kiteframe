// Zero-dependency benchmark for Kiteframe.
//
//   npm run bench                     engine micro-benchmarks + HTTP latency
//   BENCH_PORT=3210 npm run bench     custom port for the HTTP section
//
// Compares the compiled path (render) against the tree patcher path
// (renderTree). Reports mean / p50 / p95 / p99 and throughput. Numbers are
// specific to this machine and indicative, not a rigorous lab measurement.

import { performance } from 'node:perf_hooks';
import { spawn } from 'node:child_process';
import { readFile } from 'node:fs/promises';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import {
  render, renderTree, compile, parse, patch, serialize, createScope, clearTemplateCache,
} from '../src/index.js';

const ROOT = path.join(path.dirname(fileURLToPath(import.meta.url)), '..');
const PORT = Number(process.env.BENCH_PORT || 3210);
const BASE = `http://localhost:${PORT}`;

const percentile = (sorted, q) => sorted[Math.min(sorted.length - 1, Math.floor(q * sorted.length))];
const stats = (name, samples, throughput) => {
  const mean = samples.reduce((a, b) => a + b, 0) / samples.length;
  return {
    name,
    'mean ms': +mean.toFixed(3),
    'p50 ms': +percentile(samples, 0.5).toFixed(3),
    'p95 ms': +percentile(samples, 0.95).toFixed(3),
    'p99 ms': +percentile(samples, 0.99).toFixed(3),
    'ops/s': throughput ?? Math.round(1000 / mean),
  };
};

function bench(name, fn, iterations) {
  const warmup = Math.min(200, Math.ceil(iterations / 10));
  let sink = 0;
  for (let i = 0; i < warmup; i++) sink += fn();
  const samples = new Float64Array(iterations);
  for (let i = 0; i < iterations; i++) {
    const t0 = performance.now();
    sink += fn();
    samples[i] = performance.now() - t0;
  }
  if (sink === -1) console.log('unreachable'); // keep the result observable
  samples.sort();
  return stats(name, samples);
}

// ---------------------------------------------------------------- fixtures

const makeRows = (n) => Array.from({ length: n }, (_, i) => ({
  i,
  name: `User ${i}`,
  email: `user${i}@example.com`,
  active: i % 3 !== 0,
  score: (i * 7.13) % 100,
}));

const ROW = '<tr k-for="row in rows" k-class="{ even: row.i % 2 === 0 }">'
  + '<td k-text="row.i"></td><td k-text="row.name"></td><td k-text="row.email"></td>'
  + '<td k-if="row.active"><span class="badge">active</span></td>'
  + '<td k-bind:title="row.name" k-text="row.score.toFixed(2)"></td></tr>';
const tableTpl = (n) => `<table><tbody>${ROW}</tbody></table>`;
const plainTable = (n) => '<table><tbody>'
  + Array.from({ length: n }, (_, i) => `<tr><td>${i}</td><td>User ${i}</td></tr>`).join('')
  + '</tbody></table>';

const cardTpl = `<div class="card" k-data="{ user, show: true }">
  <h2 k-text="user.name"></h2>
  <p k-if="show" k-text="user.bio"></p>
  <a k-bind:href="user.url" k-text="user.url"></a>
  <span k-class="{ admin: user.admin }" k-show="user.admin">admin</span>
  <ul><li k-for="tag in user.tags" k-text="tag"></li></ul>
</div>`;
const cardData = {
  user: { name: 'Ada', bio: 'Mathematician', url: '/u/ada', admin: true, tags: ['math', 'engines', 'ssr'] },
};

const tpl1000 = tableTpl(1000);
const data1000 = { rows: makeRows(1000) };

// ------------------------------------------------------- engine benchmarks

const RUNTIME = typeof Bun !== 'undefined' ? `Bun ${Bun.version}` : `Node ${process.version}`;
console.log(`\n🪁 Kiteframe benchmark — ${RUNTIME}, ${process.platform}/${process.arch}\n`);

clearTemplateCache();
const c0 = performance.now();
compile(tpl1000);
console.log(`compile(1000-row template), cold: ${(performance.now() - c0).toFixed(2)} ms — paid once per template\n`);

console.log('== Engine: render() latency — compiled vs tree ==');
const engineResults = [];
engineResults.push(bench('tiny: 1 k-text — compiled', () => render('<p k-text="msg"></p>', { msg: 'hello' }).length, 20000));
engineResults.push(bench('card: ~12 directives — compiled', () => render(cardTpl, cardData).length, 10000));
engineResults.push(bench('card: ~12 directives — tree', () => renderTree(cardTpl, cardData).length, 10000));
for (const n of [100, 1000, 10000]) {
  const tpl = tableTpl(n);
  const data = { rows: makeRows(n) };
  const iterations = n >= 10000 ? 30 : n >= 1000 ? 300 : 2000;
  engineResults.push(bench(`table: ${n} rows × 6 directives — compiled`, () => render(tpl, data).length, iterations));
  engineResults.push(bench(`table: ${n} rows × 6 directives — tree`, () => renderTree(tpl, data).length, iterations));
}
engineResults.push(bench('table: 1000 rows, no directives — compiled', () => render(plainTable(1000)).length, 300));
engineResults.push(bench('table: 1000 rows, no directives — tree', () => renderTree(plainTable(1000)).length, 300));
console.table(engineResults);

console.log('== Tree-path pipeline stages (1000-row table) ==');
const patchedTree = parse(tpl1000);
patchedTree.children = patch(patchedTree.children, createScope(data1000));
console.table([
  bench('1. parse only', () => parse(tpl1000).children.length, 300),
  bench('2. parse + patch', () => {
    const tree = parse(tpl1000);
    tree.children = patch(tree.children, createScope(data1000));
    return tree.children.length;
  }, 300),
  bench('3. serialize only (pre-patched)', () => serialize(patchedTree).length, 300),
  bench('full tree render (1+2+3)', () => renderTree(tpl1000, data1000).length, 300),
]);

console.log('== Real demo templates ==');
const indexTpl = await readFile(path.join(ROOT, 'templates/index.html'), 'utf8');
const todosTpl = await readFile(path.join(ROOT, 'templates/todos.html'), 'utf8');
const indexData = {
  query: { name: 'Ada', admin: 'on', debug: 'on', qty: '7' },
  features: Array.from({ length: 8 }, (_, i) => ({ icon: '📦', name: `k-dir-${i}`, summary: 'A directive description.' })),
  banner: '<strong>trusted</strong> markup',
  serverRows: [
    { label: 'Node', value: process.version },
    { label: 'Uptime', value: '1s' },
    { label: 'Memory', value: '47 MB' },
    { label: 'Rendered at', value: new Date().toISOString() },
  ],
};
const todos100 = makeRows(100).map((r) => ({ id: r.i, title: r.name, done: r.active }));
console.table([
  bench('index.html — compiled', () => render(indexTpl, indexData).length, 5000),
  bench('index.html — tree', () => renderTree(indexTpl, indexData).length, 2000),
  bench('todos.html (3 todos) — compiled', () => render(todosTpl, { todos: todos100.slice(0, 3) }).length, 5000),
  bench('todos.html (100 todos) — compiled', () => render(todosTpl, { todos: todos100 }).length, 2000),
  bench('todos.html (100 todos) — tree', () => renderTree(todosTpl, { todos: todos100 }).length, 1000),
]);

// ---------------------------------------------------------- HTTP benchmark

console.log('== HTTP end-to-end (real server, compiled path, keep-alive) ==');

const child = spawn(process.execPath, [path.join(ROOT, 'src/server.js')], {
  env: { ...process.env, PORT: String(PORT) },
  stdio: ['ignore', 'pipe', 'inherit'],
});
await new Promise((resolve, reject) => {
  const timer = setTimeout(() => reject(new Error('server did not start within 5s')), 5000);
  child.stdout.on('data', (chunk) => {
    if (String(chunk).includes('running')) { clearTimeout(timer); resolve(); }
  });
  child.on('exit', (code) => reject(new Error(`server exited early (code ${code})`)));
});

const timed = async (fn) => {
  const t0 = performance.now();
  await fn();
  return performance.now() - t0;
};
const getPage = (p) => timed(async () => { const res = await fetch(BASE + p); await res.text(); });
const postRender = () => timed(async () => {
  const res = await fetch(`${BASE}/api/render`, {
    method: 'POST',
    headers: { 'content-type': 'application/json' },
    body: JSON.stringify({ data: { msg: 'hello' } }),
  });
  await res.text();
});

async function sequential(name, fn, n) {
  for (let i = 0; i < 20; i++) await fn(); // warm the connection pool
  const samples = [];
  for (let i = 0; i < n; i++) samples.push(await fn());
  samples.sort((a, b) => a - b);
  return stats(name, samples);
}

async function concurrent(name, fn, total, concurrency) {
  const samples = [];
  let launched = 0;
  const t0 = performance.now();
  const worker = async () => {
    while (launched < total) {
      launched++;
      samples.push(await fn());
    }
  };
  await Promise.all(Array.from({ length: concurrency }, worker));
  const wall = performance.now() - t0;
  samples.sort((a, b) => a - b);
  return stats(`${name} [c=${concurrency}]`, samples, Math.round((total / wall) * 1000));
}

try {
  console.table([
    await sequential('GET /?name=Ada&admin=on&qty=7', () => getPage('/?name=Ada&admin=on&qty=7'), 300),
    await sequential('GET /todos', () => getPage('/todos'), 300),
    await sequential('POST /api/render (tiny)', postRender, 300),
    await concurrent('GET /', () => getPage('/'), 500, 50),
  ]);
} finally {
  child.kill('SIGTERM');
  await new Promise((resolve) => child.once('exit', resolve));
}

console.log('Notes: single-machine, loopback network, no GC isolation. Rendering is synchronous');
console.log('CPU work; HTTP numbers add Node http + fetch/undici overhead on top of it.\n');