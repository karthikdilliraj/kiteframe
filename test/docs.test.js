// Docs site gates: every page renders cleanly and the site is 100% exportable.
import { test } from 'bun:test';
import assert from 'node:assert/strict';
import path from 'node:path';
import { rmSync } from 'node:fs';
import { createRouter } from '../framework/router.js';

const DOCS = path.join(import.meta.dir, '..', 'docs');
const PAGES = ['/', '/getting-started', '/concepts', '/directives', '/themes', '/components', '/auth-security', '/plugins', '/search', '/realtime-export', '/reference', '/api', '/api/engine', '/api/fine', '/api/router', '/api/server', '/api/auth', '/api/security', '/api/actions', '/api/ws', '/api/export', '/api/plugins', '/benchmarks'];
const relOf = (p) => (p === '/' ? 'index.html' : `${p.slice(1)}.html`);

test('every docs page renders cleanly through the router', async () => {
  const router = await createRouter({ root: DOCS });
  try {
    for (const p of PAGES) {
      const res = await router.handle(new Request(`http://docs.local${p}`));
      assert.equal(res.status, 200, `${p} renders`);
      const html = await res.text();
      assert.ok(html.includes('<main>'), `${p} has the shell`);
      assert.ok(!html.includes('<k-include'), `${p} resolves its partials`);
      // escaped code samples legitimately contain k-text/k-bind prose — but no
      // real YES unresolved elements may remain:
      assert.ok(!/<k-[a-z]+[\s>]/.test(html), `${p} has no unresolved component elements`);
    }
  } finally {
    await router.close();
  }
});

test('docs navigation shares one source and marks the exact current link', async () => {
  const router = await createRouter({ root: DOCS });
  try {
    for (const p of ['/', '/getting-started', '/api', '/api/router']) {
      const html = await (await router.handle(new Request(`http://docs.local${p}`))).text();
      const current = [...html.matchAll(/<a\b[^>]*aria-current="page"[^>]*>/g)].map((m) => m[0]);
      // The rail and the drawer/fallback render the same partial: both carry it.
      assert.equal(current.length, 2, `${p} marks the current link once per nav copy`);
      for (const link of current) {
        assert.equal(link.match(/href="([^"]*)"/)[1], p, `${p} marks only its own exact link`);
      }
    }

    // Every destination is reachable from the shared nav.
    const home = await (await router.handle(new Request('http://docs.local/'))).text();
    for (const p of PAGES) {
      if (p === '/') continue;
      assert.ok(home.includes(`href="${p}"`), `${p} is linked from the shared nav`);
    }

    // API routes use that shared tree instead of a second local sidebar.
    const api = await (await router.handle(new Request('http://docs.local/api/router'))).text();
    assert.ok(!api.includes('aria-label="API modules"'), 'no secondary API nav');
    assert.ok(!api.includes('class="api-grid"'), 'no secondary API sidebar layout');
    assert.ok(api.includes('href="/api/engine"') && api.includes('href="/api/fine"'),
      'API module tree is part of the shared nav');
  } finally {
    await router.close();
  }
});

test('the docs export to static HTML with nothing skipped', async () => {
  const { exportApp } = await import('../framework/export.js');
  const report = await exportApp({ root: DOCS, out: 'dist' });
  try {
    for (const p of PAGES) {
      assert.ok(report.pages.includes(relOf(p)), `${p} exported as ${relOf(p)}`);
    }
    assert.equal(report.skipped.length, 0, 'docs are 100% exportable');
  } finally {
    rmSync(path.join(DOCS, 'dist'), { recursive: true, force: true });
  }
});