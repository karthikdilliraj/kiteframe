import assert from 'node:assert/strict';
import os from 'node:os';
import path from 'node:path';
import { parseArgs } from 'node:util';
import { AUTH_DEFAULTS, beginSession } from '../../framework/auth.js';
import { csrfToken } from '../../framework/csrf.js';
import { secret } from './data.js';
import comparison from './package.json' with { type: 'json' };

const { values } = parseArgs({
  options: { seconds: { type: 'string', default: '1.5' }, rounds: { type: 'string', default: '3' } },
});
const seconds = Number(values.seconds);
const rounds = Number(values.rounds);
if (!Number.isFinite(seconds) || seconds <= 0 || !Number.isSafeInteger(rounds) || rounds < 1) {
  throw new Error('Use a positive --seconds value and a positive integer --rounds value.');
}

const concurrencies = [1, 16, 64];
const frameworks = ['kiteframe', 'hono'];
const { token } = beginSession({ id: 1 }, { secret });
const headers = { cookie: AUTH_DEFAULTS.cookieName + '=' + token };
const form = new URLSearchParams({ _csrf: csrfToken(token, secret), intent: 'toggle' });
const accountRead = { path: '/account', init: { headers }, status: 200 };
const accountWrite = {
  path: '/account',
  init: { headers, method: 'POST', body: form, redirect: 'manual' },
  status: 303,
};
const workloads = [
  { name: 'fortunes', request: () => ({ path: '/fortunes', status: 200 }) },
  { name: 'account', request: (i) => i % 5 === 4 ? accountWrite : accountRead },
];

async function start(framework) {
  const child = Bun.spawn(['bun', path.join(import.meta.dir, 'server.mjs'), framework], {
    stdout: 'pipe', stderr: 'inherit', signal: AbortSignal.timeout(60_000 + 12 * rounds * seconds * 1000),
  });
  try {
    const reader = child.stdout.getReader();
    const decoder = new TextDecoder();
    let stdout = '';
    try {
      while (!stdout.includes('\n')) {
        const { done, value } = await reader.read();
        if (done) throw new Error(framework + ' quit before opening a port');
        stdout += decoder.decode(value, { stream: true });
      }
    } finally {
      reader.releaseLock();
    }
    return { child, origin: new URL(stdout.split('\n')[0]) };
  } catch (error) {
    child.kill();
    await child.exited;
    throw error;
  }
}

async function preflight(origin) {
  const get = (route, init) => fetch(new URL(route, origin), init);
  const fortunes = await get('/fortunes');
  assert.equal(fortunes.status, 200);
  const fortunesHtml = (await fortunes.text()).trim().replaceAll('/>', '>');
  assert.ok(fortunesHtml.includes('&lt;b&gt;markup&lt;/b&gt; &amp; symbols.'));
  assert.ok(fortunesHtml.includes('寿司とお茶'));
  assert.equal((fortunesHtml.match(/<tr>/g) ?? []).length, 14);

  const guest = await get('/account', { redirect: 'manual' });
  assert.equal(guest.status, 303);
  assert.equal(guest.headers.get('location'), '/login?next=%2Faccount');
  await guest.arrayBuffer();

  const account = await get('/account', accountRead.init);
  assert.equal(account.status, 200);
  const accountHtml = (await account.text()).trim().replaceAll('/>', '>');
  assert.ok(accountHtml.includes('Ada &amp; Co'));
  assert.ok(accountHtml.includes('Digest off'));
  const disallowed = await get('/account', { ...accountWrite.init, body: new URLSearchParams({ intent: 'toggle' }) });
  assert.equal(disallowed.status, 403);
  await disallowed.arrayBuffer();
  const saved = await get('/account', accountWrite.init);
  assert.equal(saved.status, 303);
  assert.equal(saved.headers.get('location'), '/account');
  await saved.arrayBuffer();
  const response = await get('/account', accountRead.init);
  assert.ok((await response.text()).includes('Digest on'));
  return { fortunesHtml, accountHtml };
}

const metrics = async (origin) => (await fetch(new URL('/__benchmark_metrics', origin))).json();

const percentile = (ordered, p) => ordered[Math.ceil(ordered.length * p) - 1] ?? null;

async function measure(origin, workload, concurrency, duration, record = true) {
  const latencies = [];
  let issued = 0;
  let writes = 0;
  let failures = 0;
  const before = record ? await metrics(origin) : null;
  const started = performance.now();
  const stopAt = started + duration;
  await Promise.all(Array.from({ length: concurrency }, async () => {
    while (performance.now() < stopAt) {
      const spec = workload.request(issued++);
      const requestStarted = performance.now();
      try {
        const res = await fetch(new URL(spec.path, origin), spec.init);
        await res.arrayBuffer();
        if (res.status !== spec.status) {
          failures++;
          continue;
        }
        if (spec.init?.method === 'POST') writes++;
        if (record) latencies.push(performance.now() - requestStarted);
      } catch {
        failures++;
      }
    }
  }));
  const elapsed = performance.now() - started;
  if (!record) {
    assert.equal(failures, 0, 'warmup requests should succeed');
    return;
  }

  const after = await metrics(origin);
  latencies.sort((a, b) => a - b);
  return {
    requests: issued,
    writes,
    errors: failures,
    rps: (issued - failures) / (elapsed / 1000),
    p50Ms: percentile(latencies, 0.5),
    p95Ms: percentile(latencies, 0.95),
    p99Ms: percentile(latencies, 0.99),
    rssMiB: after.rss / 1024 ** 2,
    serverCpuMs: (after.user + after.system - before.user - before.system) / 1000,
  };
}

const med = (values) => {
  const ordered = [...values].sort((a, b) => a - b);
  const middle = Math.floor(ordered.length / 2);
  return ordered.length % 2 ? ordered[middle] : (ordered[middle - 1] + ordered[middle]) / 2;
};

const rows = [];
let expected;
for (let round = 1; round <= rounds; round++) {
  const order = round % 2 === 1 ? frameworks : [...frameworks].reverse();
  for (const framework of order) {
    console.error('Round ' + round + '/' + rounds + ' ' + framework);
    const { child, origin } = await start(framework);
    try {
      const html = await preflight(origin);
      if (expected === undefined) expected = html;
      else assert.deepEqual(html, expected, 'Both frameworks must send the same HTML');

      for (const workload of workloads) {
        for (const concurrency of concurrencies) {
          await measure(origin, workload, concurrency, 400, false);
          rows.push({
            framework, workload: workload.name, concurrency, round,
            ...await measure(origin, workload, concurrency, seconds * 1000),
          });
        }
      }
    } finally {
      child.kill();
      await child.exited;
    }
  }
}

const summary = [];
for (const workload of workloads) {
  for (const concurrency of concurrencies) {
    for (const framework of frameworks) {
      const group = rows.filter((row) => row.workload === workload.name && row.concurrency === concurrency && row.framework === framework);
      summary.push({
        workload: workload.name, concurrency, framework,
        rps: med(group.map((r) => r.rps)),
        p50Ms: med(group.map((r) => r.p50Ms)),
        p95Ms: med(group.map((r) => r.p95Ms)),
        p99Ms: med(group.map((r) => r.p99Ms)),
        rssMiB: med(group.map((r) => r.rssMiB)),
        cpuMsPerRequest: med(group.map((r) => r.serverCpuMs / (r.requests - r.errors))),
        errors: group.reduce((total, r) => total + r.errors, 0),
        requests: group.reduce((total, r) => total + r.requests, 0),
      });
    }
  }
}

console.log(JSON.stringify({
  bun: Bun.version, hono: comparison.dependencies.hono,
  arch: os.arch(), os: os.platform(), cpu: os.cpus()[0].model,
  seconds, rounds, summary, rows,
}, null, 2));
if (summary.some((row) => row.errors)) process.exitCode = 1;
