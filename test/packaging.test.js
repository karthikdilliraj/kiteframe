// Packaging gate: `bun pm pack` must produce a tarball with the published file set.
import { test } from 'bun:test';
import assert from 'node:assert/strict';
import { mkdtempSync, existsSync, readdirSync } from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { spawnSync } from 'node:child_process';

const REPO = path.join(import.meta.dir, '..');

test('bun pm pack produces a self-contained kiteframe tarball', () => {
  const dir = mkdtempSync(path.join(os.tmpdir(), 'kitekit-pack-'));
  const r = spawnSync('bun', ['pm', 'pack', '--destination', dir, '--ignore-scripts', '--quiet'], {
    cwd: REPO, encoding: 'utf8',
  });
  assert.equal(r.status, 0, r.stderr);
  const tgz = readdirSync(dir).find((f) => f.endsWith('.tgz'));
  assert.ok(tgz, 'tarball written');
  const listing = spawnSync('tar', ['-tzf', path.join(dir, tgz)], { encoding: 'utf8' });
  assert.equal(listing.status, 0, listing.stderr);
  for (const expected of [
    'package/package.json',
    'package/README.md',
    'package/LICENSE',
    'package/src/index.js',
    'package/public/fine.js',
    'package/types/index.d.ts',
    'package/framework/router.js',
    'package/framework/server.js',
    'package/framework/client-bundle.js',
    'package/framework/react.js',
    'package/framework/react-client.js',
    'package/types/framework/react.d.ts',
    'package/types/framework/react-client.d.ts',
    'package/framework/auth.js',
    'package/framework/csrf.js',
    'package/framework/security.js',
    'package/framework/ws.js',
    'package/framework/export.js',
    'package/framework/actions.js',
    'package/framework/cli.js',
    'package/framework/plugins/database.js',
    'package/framework/plugins/search.js',
    'package/framework/search/meilisearch.js',
    'package/framework/search/typesense.js',
    'package/framework/search/elasticsearch.js',
    'package/framework/search/contract.js',
    'package/types/framework/plugins/search.d.ts',
    'package/types/framework/search/meilisearch.d.ts',
    'package/types/framework/search/typesense.d.ts',
    'package/types/framework/search/elasticsearch.d.ts',
    'package/framework/database/schema.js',
    'package/framework/database/sqlite.js',
    'package/framework/database/postgres.js',
    'package/framework/database/mongo.js',
    'package/types/framework/plugins/database.d.ts',
    'package/types/framework/database/schema.d.ts',
    'package/types/framework/database/sqlite.d.ts',
    'package/types/framework/database/postgres.d.ts',
    'package/types/framework/database/mongo.d.ts',
    'package/framework/plugins/kite-auth.js',
    'package/framework/plugins/better-auth.js',
    'package/framework/plugins/etag.js',
    'package/framework/plugins/request-id.js',
  ]) {
    assert.ok(listing.stdout.includes(expected), `tarball contains ${expected}`);
  }
  // nothing app-specific leaks into the published package
  assert.ok(!listing.stdout.includes('package/src/server.js'), 'demo server excluded');
  assert.ok(!listing.stdout.includes('package/app/'), 'app/ excluded');
  assert.ok(!listing.stdout.includes('package/test/'), 'tests excluded');
  assert.ok(!listing.stdout.includes('package/bench/'), 'bench excluded');
});