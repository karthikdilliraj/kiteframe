import { test } from 'bun:test';
import assert from 'node:assert/strict';
import { render, renderTree, renderToTree, serialize, clearTemplateCache, createScope, evaluate } from '../src/index.js';

test('renders a full document end-to-end', () => {
  const template = `<!doctype html>
<html><head><title k-text="title"></title></head>
<body k-data="{ items: ['a', 'b'] }">
<ul><li k-for="item in items" k-text="item"></li></ul>
<p k-if="false">never</p>
<script>const x = 1 < 2;</script>
</body></html>`;
  const html = render(template, { title: 'Demo & <test>' });
  assert.ok(html.startsWith('<!doctype html>'));
  assert.ok(html.includes('<title>Demo &amp; &lt;test&gt;</title>'));
  assert.ok(html.includes('<li>a</li><li>b</li>'));
  assert.ok(!html.includes('never'));
  assert.ok(html.includes('<script>const x = 1 < 2;</script>'));
  assert.ok(!html.includes('k-'));
});

test('whitespace and static content are preserved', () => {
  const template = '<div>\n  <p>static</p>\n</div>';
  assert.equal(render(template), template);
});

test('comments survive rendering', () => {
  assert.equal(render('<!-- note --><p k-text="1"></p>'), '<!-- note --><p>1</p>');
});

test('deeply nested scopes resolve through the chain', () => {
  const tpl = `<div k-data="{ a: 1 }">
    <div k-data="{ b: 2 }">
      <div k-data="{ c: 3 }">
        <p k-text="a + b + c"></p>
      </div>
    </div>
  </div>`;
  assert.ok(render(tpl).includes('<p>6</p>'));
});

test('template cache: repeated renders with different data stay correct', () => {
  clearTemplateCache();
  const tpl = '<ul><li k-for="n in nums" k-text="n"></li></ul>';
  assert.equal(render(tpl, { nums: [1, 2] }), '<ul><li>1</li><li>2</li></ul>');
  assert.equal(render(tpl, { nums: [3] }), '<ul><li>3</li></ul>');
  assert.equal(render(tpl, { nums: [] }), '<ul></ul>');
  assert.equal(render(tpl, { nums: [1, 2] }), '<ul><li>1</li><li>2</li></ul>');
});

test('template cache: k-if branches do not leak between renders', () => {
  const tpl = '<div><p k-if="show">yes</p></div>';
  assert.equal(render(tpl, { show: true }), '<div><p>yes</p></div>');
  assert.equal(render(tpl, { show: false }), '<div></div>');
  assert.equal(render(tpl, { show: true }), '<div><p>yes</p></div>');
});

test('template cache: k-text replacements do not corrupt the skeleton', () => {
  const tpl = '<p k-text="msg">original</p>';
  assert.equal(render(tpl, { msg: 'first' }), '<p>first</p>');
  assert.equal(render(tpl, { msg: 'second' }), '<p>second</p>');
});

test('root scope delegates reads and writes to the underlying data', () => {
  const data = { count: 1 };
  const scope = createScope(data);
  assert.equal(evaluate('count', scope), 1);
  evaluate('count = count + 1', scope);
  assert.equal(data.count, 2);
});

test('sandbox assignments write through nested lvalues', () => {
  const data = { user: { name: 'a' } };
  evaluate('user.name = "b"', createScope(data));
  assert.equal(data.user.name, 'b');
});

test('sandbox assignments never write to Object.prototype', () => {
  evaluate('toString = 1', createScope({}));
  assert.equal(typeof ({}).toString, 'function');
});

test('renderToTree returns a patched tree matching renderTree output', () => {
  const tpl = '<ul><li k-for="n in nums" k-text="n"></li></ul>';
  const tree = renderToTree(tpl, { nums: [1, 2] });
  assert.equal(tree.type, 'root');
  assert.equal(serialize(tree), renderTree(tpl, { nums: [1, 2] }));
  assert.equal(serialize(tree), '<ul><li>1</li><li>2</li></ul>');
});