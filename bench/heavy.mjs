// Heavy-page benchmark: streaming + worker threads vs main-thread rendering.
//
//   npm run bench:heavy            (ROWS=50000 by default)
//   ROWS=100000 npm run bench:heavy
//
// Measures time-to-first-byte, total time, and — the key win — the latency of a
// small request fired WHILE a heavy page renders (main loop blocked vs free).

import { spawn } from 'node:child_process';
import { performance } from 'node:perf_hooks';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const ROOT = path.join(path.dirname(fileURLToPath(import.meta.url)), '..');
const PORT = Number(process.env.BENCH_PORT || 3211);
const BASE = `http://localhost:${PORT}`;
const ROWS = Number(process.env.ROWS || 50000);

const server = spawn(process.execPath, [path.join(ROOT, 'src/server.js')], {
  env: { ...process.env, PORT: String(PORT) },
  stdio: ['ignore', 'pipe', 'inherit'],
});
await new Promise((resolve, reject) => {
  const timer = setTimeout(() => reject(new Error('server did not start')), 5000);
  server.stdout.on('data', (d) => { if (String(d).includes('running')) { clearTimeout(timer); resolve(); } });
  server.on('exit', (c) => reject(new Error('server exited ' + c)));
});

const drain = async (resp) => {
  const reader = resp.body.getReader();
  let bytes = 0;
  while (true) { const { done, value } = await reader.read(); if (done) break; bytes += value.length; }
  return bytes;
};

async function measure(url) {
  const t0 = performance.now();
  const resp = await fetch(url);
  const ttfb = performance.now() - t0;
  const reader = resp.body.getReader();
  let bytes = 0, firstChunk = null;
  while (true) {
    const { done, value } = await reader.read();
    if (done) break;
    if (firstChunk === null) firstChunk = performance.now() - t0;
    bytes += value.length;
  }
  return {
    'TTFB ms': +ttfb.toFixed(1),
    'first chunk ms': +(firstChunk ?? ttfb).toFixed(1),
    'total ms': +(performance.now() - t0).toFixed(1),
    'size KB': Math.round(bytes / 1024),
  };
}

async function responsiveness(heavyUrl) {
  const heavyDone = (async () => { const r = await fetch(heavyUrl); await drain(r); })();
  await new Promise((r) => setTimeout(r, 5)); // let the heavy render start
  const t0 = performance.now();
  const small = await fetch(`${BASE}/todos`);
  await small.text();
  const latency = performance.now() - t0;
  await heavyDone;
  return +latency.toFixed(1);
}

try {
  // warmup (compile caches, worker spin-up)
  await drain(await fetch(`${BASE}/heavy?rows=100`));
  await drain(await fetch(`${BASE}/heavy-sync?rows=100`));

  const RUNTIME = typeof Bun !== 'undefined' ? `Bun ${Bun.version}` : `Node ${process.version}`;
console.log(`\n🪁 Heavy-page benchmark — ${ROWS} rows, ${RUNTIME}\n`);
  console.log('== Full-page timing ==');
  const sync = await measure(`${BASE}/heavy-sync?rows=${ROWS}`);
  const stream = await measure(`${BASE}/heavy?rows=${ROWS}`);
  console.table([
    { mode: 'main-thread (buffered)', ...sync },
    { mode: 'worker (streamed)', ...stream },
  ]);

  console.log('== Responsiveness: small /todos request fired during a heavy render ==');
  const syncResp = await responsiveness(`${BASE}/heavy-sync?rows=${ROWS}`);
  const workerResp = await responsiveness(`${BASE}/heavy?rows=${ROWS}`);
  console.table([
    { mode: 'main-thread', 'small-request latency ms': syncResp },
    { mode: 'worker pool', 'small-request latency ms': workerResp },
  ]);
  console.log('Lower small-request latency under load = main event loop stayed free.\n');
} finally {
  server.kill('SIGTERM');
  await new Promise((r) => server.once('exit', r));
}