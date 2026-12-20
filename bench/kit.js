// Full-stack benchmark: routing + themes + auth + CSRF + sqlite loaders,
// in-process through the router (no socket noise). `bun run bench:kit`.
import path from 'node:path';
import { createRouter } from '../framework/router.js';
import { beginSession } from '../framework/auth.js';
import { SESSION_SECRET, userFromSession } from '../app/lib/auth.js';

const APP = path.join(import.meta.dir, '..', 'app');
const router = await createRouter({
  root: APP,
  auth: { secret: SESSION_SECRET, getUser: async (s) => userFromSession(s) },
  csrf: {},
  security: {},
});

const { token } = beginSession({ id: 1, role: 'admin' }, { secret: SESSION_SECRET });
const authed = { cookie: `kitekit.sid=${token}` };
const base = 'http://bench.local';

const results = [];
const bench = async (label, run, n) => {
  const started = performance.now();
  for (let i = 0; i < n; i++) await run();
  const ms = performance.now() - started;
  results.push(`${label.padEnd(34)} ${String(n).padStart(5)} req   ${ms.toFixed(0).padStart(6)} ms   ${(n / (ms / 1000)).toFixed(0).padStart(6)} req/s`);
};

// The app's request-logger plugin writes a line per request — silence it
// during the run, then restore console.log for the report.
const origLog = console.log;
console.log = () => {};

await bench('GET /todos — authed + sqlite', async () => {
  await (await router.handle(new Request(`${base}/todos`, { headers: authed }))).text();
}, 3000);

await bench('GET /todos — anon guard 303', async () => {
  await (await router.handle(new Request(`${base}/todos`))).text();
}, 3000);

await bench('POST /login — Bun.password.verify', async () => {
  const loginPage = await (await router.handle(new Request(`${base}/login`))).text();
  const tok = loginPage.match(/name="_csrf" value="([^"]+)"/)?.[1] ?? '';
  await router.handle(new Request(`${base}/login`, {
    method: 'POST',
    body: new URLSearchParams({ _csrf: tok, email: 'ada@kite.dev', password: 'wrong' }),
  }));
}, 300);

await bench('GET / — themes+components+islands', async () => {
  await (await router.handle(new Request(`${base}/`, { headers: authed }))).text();
}, 500);

await bench('GET /cached — TTL cache hit', async () => {
  await (await router.handle(new Request(`${base}/cached`))).text();
}, 3000);

console.log = origLog;
console.log(`Kiteframe full-stack bench (Bun ${Bun.version}, in-process router)`);
console.log(results.join('\n'));

await router.close();