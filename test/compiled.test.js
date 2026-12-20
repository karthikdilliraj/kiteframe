import { test } from 'bun:test';
import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { render, renderTree, compile, clearTemplateCache, parse } from '../src/index.js';

const ROOT = path.join(path.dirname(fileURLToPath(import.meta.url)), '..');

// Attribute order is semantically irrelevant in HTML; the two paths may place
// dynamic attributes differently (e.g. k-show with a static style). Normalize
// by sorting attributes, then compare full trees.
function normalize(html) {
  const tree = parse(html);
  const walk = (node) => {
    if (node.type === 'element') {
      node.attrs.sort((a, b) => a.name.toLowerCase().localeCompare(b.name.toLowerCase()));
    }
    node.children?.forEach(walk);
  };
  walk(tree);
  return tree;
}

const agree = (template, data) =>
  assert.deepEqual(normalize(render(template, data)), normalize(renderTree(template, data)));

const cases = [
  ['static', '<!doctype html><!-- c --><div class="x"><p>hello &amp; bye</p><br><img src="a.png"></div>', {}],
  ['raw script', '<script>if (a < b) { x("<p>"); }</script><style>.a{content:"<"}</style>', {}],
  ['k-text escape', '<p k-text="msg"></p>', { msg: '<b>&"\'</b>' }],
  ['k-text null', '<p k-text="missing"></p>', {}],
  ['k-slot splice', '<table><caption>c</caption><k-slot k-slot="rows"></k-slot></table>', { rows: '<thead><tr><th scope="col">A &amp; B</th></tr></thead><tbody><tr><td>1</td></tr></tbody>' }],
  ['k-slot can replace a void element', '<br k-slot="content">', { content: '<p>body</p>' }],
  ['k-slot takes precedence over content and model directives', '<div k-slot="content" k-html="ignored()" k-text="ignored()" k-model="ignored"></div>', { content: '<p>body</p>' }],
  ['k-if true', '<div><p k-if="show">yes</p></div>', { show: true }],
  ['k-if false', '<div><p k-if="show">yes</p><span>kept</span></div>', { show: false }],
  ['k-data nested', '<div k-data="{ x: 1 }"><div k-data="{ x: 2 }"><p k-text="x + \':\' + $parent.x"></p></div><p k-text="x"></p></div>', {}],
  ['k-for array', '<ul><li k-for="n in nums" k-text="n"></li></ul>', { nums: [1, 2, 3] }],
  ['k-for index', '<p k-for="(name, i) in names" k-text="`${i}:${name}`"></p>', { names: ['a', 'b'] }],
  ['k-for object', '<p k-for="(v, k) in obj" k-text="`${k}=${v}`"></p>', { obj: { a: 1, b: 2 } }],
  ['k-for empty', '<div><p k-for="x in missing">x</p></div>', {}],
  ['k-for + k-if + outer', '<ul><li k-for="n in nums" k-if="n > 1" k-text="n * factor"></li></ul>', { nums: [1, 2, 3], factor: 10 }],
  ['k-for + k-data on same el', '<div k-data="{ nums: [1,2] }"><p k-for="n in nums" k-text="n"></p></div>', {}],
  ['k-bind href', '<a k-bind:href="url">x</a>', { url: '/a?b=1&c=2' }],
  ['k-bind boolean', '<input k-bind:disabled="off" k-bind:checked="on">', { off: false, on: true }],
  ['k-bind replaces static', '<a href="/old" k-bind:href="url">x</a>', { url: '/new' }],
  ['k-bind null removes', '<input k-bind:value="v">', { v: null }],
  ['k-show falsy', '<p style="color: red" k-show="false">x</p>', {}],
  ['k-show truthy + static style', '<p style="color: red" k-show="true">x</p>', {}],
  ['k-class merge', '<p class="a" k-class="{ b: yes, c: no }">x</p>', { yes: true, no: false }],
  ['k-class empty removes', '<p k-class="{ a: false }">x</p>', {}],
  ['k-html', '<div k-html="body"></div>', { body: '<b k-text="name"></b>', name: 'Ada' }],
  ['k-html null', '<div k-html="missing"></div>', {}],
  ['k-on preserved', '<button k-on:click="doThing()" k-text="label"></button>', { label: 'Go' }],
  ['k-on in k-for', '<li k-for="n in nums" k-on:click="pick(n)" k-text="n"></li>', { nums: [1, 2] }],
  ['k-model text', '<input k-model="name">', { name: 'Ada' }],
  ['k-model empty', '<input k-model="x">', { x: '' }],
  ['k-model checkbox', '<input type="checkbox" k-model="on">', { on: true }],
  ['k-model radio', '<input type="radio" value="a" k-model="pick">', { pick: 'a' }],
  ['k-model textarea', '<textarea k-model="bio"></textarea>', { bio: 'hi <b>' }],
  ['k-model nested', '<input k-model="user.name">', { user: { name: 'Ada' } }],
  ['k-model + k-bind', '<input class="f" k-model="q" k-bind:placeholder="ph">', { q: 'x', ph: 'Search' }],
  ['k-model select', '<select k-model="pick"><option value="a">A</option><option value="b">B</option></select>', { pick: 'b' }],
  ['k-model select text', '<select k-model="x"><option>Ada</option></select>', { x: 'Ada' }],
  ['k-model multiple', '<select multiple k-model="picks"><option value="a">A</option><option value="b">B</option></select>', { picks: ['a'] }],
  ['k-model modifiers', '<input k-model.number.trim="q">', { q: 'hi' }],
  ['k-model lazy', '<input k-model.lazy="q">', { q: 'hi' }],
  ['keyed list', '<ul><li k-for="n in nums" k-bind:data-key="n" k-text="n"></li></ul>', { nums: [1, 2, 3] }],
  ['k-on per-item scope', '<li k-for="n in nums" k-on:click="pick(n)" k-text="n"></li>', { nums: [1, 2] }],
  ['k-on per-item index', '<li k-for="(n, i) in nums" k-on:click="pick(n, i)" k-text="n"></li>', { nums: ['a', 'b'] }],
  ['k-on nested for scope', '<div k-for="a in [1, 2]"><button k-for="b in [3, 4]" k-on:click="pick(a, b)" k-text="a * b"></button></div>', {}],
  ['void + k-bind', '<img src="s.png" k-bind:alt="alt" k-bind:hidden="h">', { alt: 'A & B', h: false }],
  ['self-closing', '<div><span/></div>', {}],
  ['everything combined', `<ul k-data="{ todos }">
    <li k-for="(t, i) in todos" k-if="!t.archived" k-class="{ done: t.done, first: i === 0 }">
      <input type="checkbox" k-bind:checked="t.done" k-bind:disabled="t.locked">
      <span k-text="t.title" k-show="t.visible" style="color: red"></span>
      <em k-if="t.note" k-text="t.note"></em>
    </li></ul>`, {
    todos: [
      { title: 'A & <B>', done: true, locked: false, visible: true, archived: false, note: 'hi' },
      { title: 'C', done: false, locked: true, visible: false, archived: false, note: null },
      { title: 'gone', done: false, locked: false, visible: true, archived: true, note: 'x' },
    ],
  }],
];

// Top-level tests (registered in a loop) run on both node:test and bun:test.
for (const [name, template, data] of cases) {
  test(`differential: ${name}`, () => agree(template, data));
}

test('compiled table rows preserve loop scope and escape dynamic cells', () => {
  const template = `<table k-data="{ label: 'Row' }"><tbody><tr k-for="(row, index) in rows">
    <td k-bind:data-index="index" k-text="$parent.label + ' ' + row"></td>
  </tr></tbody></table>`;
  const data = { rows: ['寿司', 'A & <B>'], row: 'outer', index: 99 };
  const html = render(template, data);
  assert.match(html, /<td data-index="0">Row 寿司<\/td>/);
  assert.match(html, /<td data-index="1">Row A &amp; &lt;B&gt;<\/td>/);
  assert.equal(html, renderTree(template, data));
});

// Pin the footer's non-deterministic clock so the two paths are comparable.
const indexTpl = (await readFile(path.join(ROOT, 'templates/index.html'), 'utf8'))
  .replaceAll('new Date().toISOString()', "'NOW'");
const todosTpl = await readFile(path.join(ROOT, 'templates/todos.html'), 'utf8');
const features = Array.from({ length: 8 }, (_, i) => ({ icon: '📦', name: `k-${i}`, summary: 'desc & <more>' }));
const serverRows = [{ label: 'Node', value: 'v22' }, { label: 'Uptime', value: '1s' }];
const banner = '<strong>raw</strong> & <em>html</em>';

const indexVariants = [
  {},
  { name: 'Ada' },
  { name: 'Ada', admin: 'on', debug: 'on', qty: '7' },
  { admin: 'on', qty: '2' },
  { debug: 'on', next: '/todos' },
];
for (const query of indexVariants) {
  test(`differential: index.html query=${JSON.stringify(query)}`, () => agree(indexTpl, { query, features, serverRows, banner }));
}

const makeTodos = (n) => Array.from({ length: n }, (_, i) => ({ id: i, title: `Todo ${i} & <x>`, done: i % 2 === 0 }));
for (const todos of [[], makeTodos(3), makeTodos(100)]) {
  test(`differential: todos.html (${todos.length} todos)`, () => agree(todosTpl, { todos }));
}

test('compile returns a reusable cached function', () => {
  clearTemplateCache();
  const tpl = '<p k-text="x"></p>';
  const fn = compile(tpl);
  assert.equal(typeof fn, 'function');
  assert.equal(fn({ x: 1 }), '<p>1</p>');
  assert.equal(fn({ x: 2 }), '<p>2</p>');
  assert.equal(compile(tpl), fn); // same content → same cached function
});

test('error parity between paths', () => {
  const bad = '<p k-text="a +"></p>';
  assert.throws(() => render(bad), /Expression failed/);
  assert.throws(() => renderTree(bad), /Expression failed/);

  const badFor = '<p k-for="n of nums"></p>';
  assert.throws(() => render(badFor, { nums: [] }), /Invalid k-for syntax/);
  assert.throws(() => renderTree(badFor, { nums: [] }), /Invalid k-for syntax/);

  const badData = '<div k-data="42"></div>';
  assert.throws(() => render(badData), /k-data expects an object/);
  assert.throws(() => renderTree(badData), /k-data expects an object/);
});