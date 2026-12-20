import { test } from 'bun:test';
import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { hydrateRegion } from '../src/hydrate.js';
import { renderWithMarkers, renderWithMarkersTree } from '../src/hydrate.js';
import { parse } from '../src/index.js';
import { render } from '../src/index.js';

const ROOT = path.join(path.dirname(fileURLToPath(import.meta.url)), '..');

const payloadOf = (region, name) => {
  const match = region.match(new RegExp(`<script type="application/json" data-kite-state="${name}">([\\s\\S]*?)</script>`));
  assert.ok(match, 'payload script present');
  return JSON.parse(match[1]);
};

test('hydrateRegion emits SSR markup plus a JSON payload', () => {
  const tpl = '<p k-text="msg"></p>';
  const region = hydrateRegion('demo', tpl, { msg: 'hi' });
  assert.ok(region.includes('<div data-kite="demo"><p>hi</p></div>'));
  assert.deepEqual(payloadOf(region, 'demo'), { template: tpl, data: { msg: 'hi' } });
});

test('payload escapes < so it cannot break out of the script tag', () => {
  const region = hydrateRegion('x', '<p k-text="m"></p>', { m: '</script><script>alert(1)</script>' });
  const scriptBody = region.split('data-kite-state="x">')[1].split('</script>')[0];
  assert.ok(!scriptBody.includes('</script>'));
  assert.ok(scriptBody.includes('\\u003c'));
  assert.equal(payloadOf(region, 'x').data.m, '</script><script>alert(1)</script>');
});

test('region injected via k-html preserves the payload script verbatim', async () => {
  const component = await readFile(path.join(ROOT, 'templates/board-component.html'), 'utf8');
  const items = [{ id: 1, title: 'A & <B>', tag: 't', done: false }];
  const region = hydrateRegion('board', component, { items, query: '', tag: '' });
  const page = render('<main k-html="region"></main>', { region });
  assert.ok(page.includes('data-kite="board"'));
  assert.ok(page.includes('data-k-on-drop="drop($event)"'));
  assert.ok(page.includes('data-k-model="query"'));
  assert.deepEqual(payloadOf(page, 'board').data, { items, query: '', tag: '' });
});

test('rejects unsafe region names', () => {
  assert.throws(() => hydrateRegion('bad"name', '<p></p>'), /Invalid hydration region name/);
});

test('renderWithMarkers emits k-if/k-for markers and item keys', () => {
  const html = renderWithMarkers(
    '<div><ul><li k-for="(x, i) in xs" k-bind:data-key="x.id" k-text="x.t"></li></ul><p k-if="false">no</p></div>',
    { xs: [{ id: 7, t: 'a' }] },
  );
  assert.ok(html.includes('<!--k-for-->'));
  assert.ok(html.includes('<!--k-item:7-->'));
  assert.ok(html.includes('<!--/k-item-->'));
  assert.ok(html.includes('<!--/k-for-->'));
  assert.ok(html.includes('<!--k-if--><!--/k-if-->'));
  assert.ok(html.includes('<li data-key="7">a</li>'));
});

test('hydrateRegion markers payload carries the hydration mode', () => {
  const tpl = '<p k-text="m"></p>';
  const region = hydrateRegion('demo', tpl, { m: 'hi' }, { hydrate: 'markers' });
  assert.ok(region.includes('data-kite="demo"'));
  assert.deepEqual(payloadOf(region, 'demo'), { template: tpl, data: { m: 'hi' }, hydrate: 'markers' });
});

const normalizeMarkup = (html) => {
  const tree = parse(html);
  const walk = (n) => {
    if (n.type === 'element') n.attrs.sort((a, b) => a.name.toLowerCase().localeCompare(b.name.toLowerCase()));
    n.children?.forEach(walk);
  };
  walk(tree);
  return tree;
};

const markerCases = [
  ['if true', '<div><p k-if="true">yes</p></div>', {}],
  ['if false', '<div><p k-if="false">no</p></div>', {}],
  ['for keyed', '<ul><li k-for="(x, i) in xs" k-bind:data-key="x.id" k-text="x.t"></li></ul>', { xs: [{ id: 1, t: 'a' }, { id: 2, t: 'b' }] }],
  ['for unkeyed', '<ul><li k-for="n in nums" k-text="n"></li></ul>', { nums: [1, 2] }],
  ['nested if in for', '<ul><li k-for="n in nums" k-if="n > 1" k-text="n"></li></ul>', { nums: [1, 2, 3] }],
  ['whitespace', '<div>\n  <p>hi</p>\n  <span k-text="x"></span>\n</div>', { x: 'y' }],
  ['void elements', '<div><input k-bind:value="v"><br><img src="a.png"></div>', { v: 'q' }],
  ['select', '<select k-model="pick"><option value="a">A</option><option value="b">B</option></select>', { pick: 'b' }],
];

for (const [name, tpl, data] of markerCases) {
  test(`marker output matches tree: ${name}`, () => {
    assert.deepEqual(
      normalizeMarkup(renderWithMarkers(tpl, data)),
      normalizeMarkup(renderWithMarkersTree(tpl, data)),
    );
  });
}