// End-to-end packaging check: pack Kiteframe, install the tarball into a fresh
// bare-specifier scaffold, run the scaffold's tests against the INSTALLED
// package, boot it, and hit it over HTTP. Run with: bun scripts/pack-check.mjs
import { mkdtempSync, readFileSync, writeFileSync } from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { spawn, spawnSync } from 'node:child_process';

const REPO = path.join(import.meta.dir, '..');
const run = (cmd, args, opts = {}) =>
  spawnSync(cmd, args, { encoding: 'utf8', cwd: REPO, stdio: ['ignore', 'pipe', 'pipe'], ...opts });
const log = (label, ok, extra = '') => console.log(`${ok ? '✓' : '✗'} ${label}${extra ? ` — ${extra}` : ''}`);
let failures = 0;
const check = (label, ok, extra) => { log(label, ok, extra); if (!ok) failures += 1; return ok; };

const tmp = mkdtempSync(path.join(os.tmpdir(), 'kitekit-packcheck-'));

const pack = run('bun', ['pm', 'pack', '--destination', tmp, '--ignore-scripts']);
if (!check('bun pm pack', pack.status === 0, pack.stderr)) process.exit(1);
const { readdirSync } = await import('node:fs');
const tarball = path.join(tmp, readdirSync(tmp).find((f) => f.endsWith('.tgz')));

const app = path.join(tmp, 'fresh-app');
check('kiteframe new (bare specifiers)', run('bun', ['framework/cli.js', 'new', app]).status === 0);

const appManifest = path.join(app, 'package.json');
const manifest = JSON.parse(readFileSync(appManifest, 'utf8'));
const { name: packageName } = JSON.parse(readFileSync(path.join(REPO, 'package.json'), 'utf8'));
manifest.dependencies[packageName] = `file:${tarball}`;
writeFileSync(appManifest, JSON.stringify(manifest));

const install = run('bun', ['install'], { cwd: app });
if (!check('bun install from the local tarball', install.status === 0, install.stderr)) process.exit(1);
const bin = run('bunx', ['--no-install', packageName, '--version'], { cwd: app });
check('installed kiteframe CLI runs', bin.status === 0, bin.stderr || bin.stdout.trim());

const test = spawnSync('bun', ['test'], { encoding: 'utf8', cwd: app, env: process.env });
check(`scaffold tests pass against the INSTALLED package (${test.stdout.trim().match(/(\d+) pass/)?.[1] ?? '?'} pass)`, test.status === 0, test.stderr || test.stdout.split('\n').slice(-3).join(' '));

const server = spawn('bun', ['start.js'], { cwd: app, env: { ...process.env, PORT: '3098' }, stdio: 'ignore' });
await new Promise((r) => setTimeout(r, 1400));
let served = '';
try {
  const res = await fetch('http://localhost:3098/');
  served = res.status === 200 ? await res.text() : '';
} catch { /* server didn't boot */ }
check('boots and serves from the tarball', served.includes('Hello from Kiteframe'), served.slice(0, 60));
server.kill();

console.log(failures === 0 ? '\n✅ pack-check: the published tarball is a working kiteframe' : `\n❌ pack-check failed (${failures})`);
process.exit(failures === 0 ? 0 : 1);