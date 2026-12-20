// CLI scaffolder tests — scaffold into temp dirs, run the generated smoke test.
import { test } from 'bun:test';
import assert from 'node:assert/strict';
import { mkdtempSync, mkdirSync, writeFileSync, existsSync, readFileSync } from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { spawnSync } from 'node:child_process';

const CLI = path.join(import.meta.dir, '..', 'framework', 'cli.js');
const REPO = path.join(import.meta.dir, '..');
const { name: packageName, version } = JSON.parse(readFileSync(path.join(REPO, 'package.json'), 'utf8'));
const runCli = (args) => spawnSync('bun', [CLI, ...args], { encoding: 'utf8' });

test('scaffolds a runnable app: right files, relative imports, passing smoke test', () => {
  const dir = mkdtempSync(path.join(os.tmpdir(), 'kitekit-scaffold-'));
  const target = path.join(dir, 'my-app');
  const r = runCli(['new', target, '--framework', REPO]);
  assert.equal(r.status, 0, r.stderr);
  for (const f of ['package.json', 'start.js', 'layouts/default.html', 'pages/index.html',
    'pages/index.loader.js', 'pages/404.html', 'public/style.css', 'plugins/logger.js', 'test/smoke.test.js']) {
    assert.ok(existsSync(path.join(target, f)), f);
  }
  const startSrc = readFileSync(path.join(target, 'start.js'), 'utf8');
  assert.ok(!startSrc.includes(`'${packageName}/framework`), 'imports stay relative into the checkout');
  assert.ok(startSrc.includes('auth: { secret'), 'full-stack recipe included as comments');

  const smoke = spawnSync('bun', ['test'], { cwd: target, encoding: 'utf8' });
  assert.equal(smoke.status, 0, smoke.stdout + smoke.stderr);
  // The scaffolded request logger fires during the smoke test — solid proof
  // the router actually booted and served (nested `bun test` stdout summaries
  // aren't reliable to match on, but the status code above is).
  assert.ok(smoke.stdout.includes('GET /'), smoke.stdout);
});

test('uses the package name and version without --framework', () => {
  const dir = mkdtempSync(path.join(os.tmpdir(), 'kitekit-scaffold-'));
  const target = path.join(dir, 'packaged-app');
  const r = runCli(['new', target]);
  assert.equal(r.status, 0, r.stderr);
  const startSrc = readFileSync(path.join(target, 'start.js'), 'utf8');
  assert.ok(startSrc.includes(`from '${packageName}/framework/server'`), startSrc);
  const manifest = JSON.parse(readFileSync(path.join(target, 'package.json'), 'utf8'));
  assert.deepEqual(manifest.dependencies, { [packageName]: `^${version}` });
});

test('refuses to overwrite a non-empty target', () => {
  const dir = mkdtempSync(path.join(os.tmpdir(), 'kitekit-scaffold-'));
  const target = path.join(dir, 'taken');
  mkdirSync(target, { recursive: true });
  writeFileSync(path.join(target, 'keep.txt'), 'mine');
  const r = runCli(['new', target, '--framework', REPO]);
  assert.equal(r.status, 1);
  assert.ok(r.stderr.includes('not empty'));
  assert.ok(existsSync(path.join(target, 'keep.txt')), 'existing file untouched');
});
test('routes command prints the route table with metadata', () => {
  const dir = mkdtempSync(path.join(os.tmpdir(), 'kitekit-routes-'));
  mkdirSync(path.join(dir, 'pages'), { recursive: true });
  writeFileSync(path.join(dir, 'pages', 'index.html'), '<p>a</p>');
  writeFileSync(path.join(dir, 'pages', 'index.loader.js'), 'export const loader = () => ({});');
  writeFileSync(path.join(dir, 'pages', 'todos.html'), '<p>b</p>');
  writeFileSync(path.join(dir, 'pages', 'todos.action.js'), 'export const action = () => "/todos";');
  writeFileSync(path.join(dir, 'pages', 'todos.page.js'), 'export default { auth: true, cache: 30 };');
  const r = runCli(['routes', '--root', dir]);
  assert.equal(r.status, 0, r.stderr);
  assert.ok(r.stdout.includes('/todos'), r.stdout);
  assert.ok(r.stdout.includes('auth: true'), r.stdout);
  assert.ok(r.stdout.includes('cache: 30'), r.stdout);
  assert.ok(!r.stdout.includes('/missing'), 'not listed for files that do not exist');
});
