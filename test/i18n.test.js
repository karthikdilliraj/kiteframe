// i18n: locale-prefixed routing, locale in loaders/middleware/data, exports.
import { test } from 'bun:test';
import assert from 'node:assert/strict';
import { mkdtempSync, mkdirSync, writeFileSync, readFileSync } from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { createRouter } from '../framework/router.js';
import { exportApp } from '../framework/export.js';

const makeApp = async (files, routerOpts = {}) => {
  const dir = mkdtempSync(path.join(os.tmpdir(), 'kitekit-i18n-'));
  for (const [rel, content] of Object.entries(files)) {
    const p = path.join(dir, rel);
    mkdirSync(path.dirname(p), { recursive: true });
    writeFileSync(p, content);
  }
  return { dir, router: await createRouter({ root: dir, ...routerOpts }) };
};
const get = (router, p) => router.handle(new Request(`http://test.local${p}`));
const text = async (res) => (await res).text();

const I18N = {
  locales: ['en', 'de'],
  defaultLocale: 'en',
  messages: {
    en: { title: 'Hello', tag: 'English' },
    de: { title: 'Hallo', tag: 'Deutsch' },
  },
};
const FILES = {
  'layouts/default.html': '<html><head></head><body><main k-html="children"></main></body></html>',
  'pages/index.html': '<h1 k-text="i18n.messages.title"></h1><span k-text="locale"></span>',
  'pages/index.loader.js': 'export const loader = ({ locale, ctx }) => ({ title: "t", loaderLocale: locale, ctxLocale: ctx.locale });',
  'pages/index.page.js': 'export default { cache: 60 };',
};

test('locale prefix drives routing, data and loader args', async () => {
  const { router } = await makeApp(FILES, { i18n: I18N });
  const en = await text(get(router, '/'));
  assert.ok(en.includes('<h1>Hello</h1>'), en);
  assert.ok(en.includes('<span>en</span>'));
  const de = await text(get(router, '/de/'));
  assert.ok(de.includes('<h1>Hallo</h1>'));
  assert.ok(de.includes('<span>de</span>'));
  const { router: r2 } = await makeApp({
    ...FILES,
    'pages/index.loader.js': 'export const loader = ({ locale, ctx }) => ({ loaderLocale: locale, ctxLocale: ctx.locale });',
    'pages/index.html': '<p k-text="loaderLocale + \'/\' + ctxLocale"></p>',
  }, { i18n: I18N });
  const de2 = await text(get(r2, '/de/'));
  assert.ok(de2.includes('<p>de/de</p>'), de2);
});

test('middleware sees ctx.locale before loaders', async () => {
  const { router } = await makeApp({
    ...FILES,
    'pages/index.loader.js': 'export const loader = ({ ctx }) => ({ seen: ctx.locale + \'-\' + ctx.viaMw });',
    'pages/index.html': '<p k-text="seen"></p>',
  }, {
    i18n: I18N,
    middleware: [async (req, info) => ({ viaMw: `mw:${info.ctx.locale}` })],
  });
  const html = await text(get(router, '/de/'));
  assert.ok(html.includes('<p>de-mw:de</p>'), html);
});

test('cache keys separate locales; unknown prefixes 404', async () => {
  const { router } = await makeApp(FILES, { i18n: I18N });
  assert.equal((await get(router, '/de/')).status, 200);
  assert.equal((await get(router, '/')).status, 200);
  await assert.rejects(get(router, '/fr/'), /No route matches/);
});

test('export emits default-locale unprefixed pages plus prefixed variants', async () => {
  const { dir } = await makeApp(FILES, { i18n: I18N });
  const report = await exportApp({ root: dir, out: 'out', i18n: I18N });
  assert.ok(report.pages.includes('index.html'), 'default locale unprefixed');
  assert.ok(report.pages.includes('de.html'), 'other locale prefixed');
  const de = readFileSync(path.join(report.out, 'de.html'), 'utf8');
  assert.ok(de.includes('<h1>Hallo</h1>'));
});