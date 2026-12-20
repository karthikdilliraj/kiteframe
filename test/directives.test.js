import { test } from 'bun:test';
import assert from 'node:assert/strict';
import { render } from '../src/index.js';

test('k-text interpolates and escapes', () => {
  assert.equal(render('<p k-text="msg"></p>', { msg: 'hello' }), '<p>hello</p>');
  assert.equal(
    render('<p k-text="msg"></p>', { msg: '<script>alert(1)</script>' }),
    '<p>&lt;script&gt;alert(1)&lt;/script&gt;</p>',
  );
});

test('k-text supports expressions and null becomes empty', () => {
  assert.equal(render('<p k-text="a + b"></p>', { a: 2, b: 3 }), '<p>5</p>');
  assert.equal(render('<p k-text="missing"></p>', {}), '<p></p>');
});

test('k-if keeps truthy elements and strips the directive', () => {
  assert.equal(render('<p k-if="show">yes</p>', { show: true }), '<p>yes</p>');
});

test('k-if removes falsy elements entirely', () => {
  assert.equal(render('<div><p k-if="show">yes</p><span>kept</span></div>', { show: false }),
    '<div><span>kept</span></div>');
});

test('k-data opens a scope for the element and children', () => {
  assert.equal(
    render('<div k-data="{ user: { name: \'Ada\' } }"><p k-text="user.name"></p></div>'),
    '<div><p>Ada</p></div>',
  );
});

test('nested k-data scopes inherit and can use $parent', () => {
  const tpl = `<div k-data="{ x: 1 }"><div k-data="{ x: 2 }"><p k-text="x + ':' + $parent.x"></p></div><p k-text="x"></p></div>`;
  assert.equal(render(tpl), '<div><div><p>2:1</p></div><p>1</p></div>');
});

test('k-data rejects non-object expressions', () => {
  assert.throws(() => render('<div k-data="42"></div>'), /k-data expects an object/);
});

test('k-for repeats elements with item scope', () => {
  assert.equal(
    render('<ul><li k-for="n in nums" k-text="n"></li></ul>', { nums: [1, 2, 3] }),
    '<ul><li>1</li><li>2</li><li>3</li></ul>',
  );
});

test('k-for supports (item, index) syntax', () => {
  assert.equal(
    render('<p k-for="(name, i) in names" k-text="`${i}:${name}`"></p>', { names: ['a', 'b'] }),
    '<p>0:a</p><p>1:b</p>',
  );
});

test('k-for iterates objects with (value, key)', () => {
  assert.equal(
    render('<p k-for="(v, k) in obj" k-text="`${k}=${v}`"></p>', { obj: { a: 1, b: 2 } }),
    '<p>a=1</p><p>b=2</p>',
  );
});

test('k-for over empty/missing lists renders nothing', () => {
  assert.equal(render('<div><p k-for="x in []">x</p></div>'), '<div></div>');
  assert.equal(render('<div><p k-for="x in missing">x</p></div>'), '<div></div>');
});

test('k-for clones see outer scope and combine with k-if', () => {
  const tpl = '<ul><li k-for="n in nums" k-if="n > 1" k-text="n * factor"></li></ul>';
  assert.equal(render(tpl, { nums: [1, 2, 3], factor: 10 }), '<ul><li>20</li><li>30</li></ul>');
});

test('k-bind sets attributes from expressions', () => {
  assert.equal(render('<a k-bind:href="url">x</a>', { url: '/a?b=1&c=2' }),
    '<a href="/a?b=1&amp;c=2">x</a>');
});

test('k-bind false/null removes the attribute, true makes it boolean', () => {
  assert.equal(render('<input k-bind:disabled="off">', { off: false }), '<input>');
  assert.equal(render('<input k-bind:checked="on">', { on: true }), '<input checked>');
});

test('k-bind replaces an existing static attribute', () => {
  assert.equal(render('<a href="/old" k-bind:href="url">x</a>', { url: '/new' }),
    '<a href="/new">x</a>');
});

test('k-show merges display:none into style when falsy', () => {
  assert.equal(render('<p k-show="false">x</p>'), '<p style="display: none">x</p>');
  assert.equal(render('<p style="color: red" k-show="false">x</p>'),
    '<p style="color: red; display: none">x</p>');
  assert.equal(render('<p k-show="true">x</p>'), '<p>x</p>');
});

test('k-class merges truthy keys with existing classes', () => {
  assert.equal(
    render('<p class="a" k-class="{ b: yes, c: no }">x</p>', { yes: true, no: false }),
    '<p class="a b">x</p>',
  );
});

test('k-html injects parsed raw HTML', () => {
  assert.equal(render('<div k-html="body"></div>', { body: '<b>bold</b>' }),
    '<div><b>bold</b></div>');
});

test('k-html content is itself patched for directives', () => {
  assert.equal(render('<div k-html="body"></div>', { body: '<b k-text="name"></b>', name: 'Ada' }),
    '<div><b>Ada</b></div>');
});

test('k-slot splices parsed HTML as siblings and drops the element', () => {
  assert.equal(
    render('<table><caption>c</caption><k-slot k-slot="rows"></k-slot></table>', {
      rows: '<thead><tr><th scope="col">Region</th></tr></thead><tbody><tr><td>North</td></tr></tbody>',
    }),
    '<table><caption>c</caption><thead><tr><th scope="col">Region</th></tr></thead><tbody><tr><td>North</td></tr></tbody></table>',
  );
});

test('k-slot content is patched for directives', () => {
  assert.equal(
    render('<div k-slot="rows"></div>', { rows: '<p k-text="name"></p>', name: '<Ada & Co>' }),
    '<p>&lt;Ada &amp; Co&gt;</p>',
  );
});

test('all k-* attributes are stripped from output', () => {
  const tpl = '<div k-data="{ n: 1 }"><p k-if="true" k-text="n" k-bind:title="n" k-show="true" k-class="{ x: true }"></p></div>';
  const html = render(tpl);
  assert.ok(!html.includes('k-'));
  assert.equal(html, '<div><p title="1" class="x">1</p></div>');
});

test('expressions can use safe globals but not server globals', () => {
  assert.equal(render('<p k-text="Math.max(1, 2)"></p>'), '<p>2</p>');
  assert.equal(render('<p k-text="typeof process"></p>'), '<p>undefined</p>');
  assert.equal(render('<p k-text="typeof require"></p>'), '<p>undefined</p>');
});

test('broken expressions throw a descriptive error', () => {
  assert.throws(() => render('<p k-text="a +"></p>'), /Expression failed/);
});

test('invalid k-for syntax throws', () => {
  assert.throws(() => render('<p k-for="n of nums"></p>', { nums: [] }), /Invalid k-for syntax/);
});

test('k-on is preserved as data-k-on without evaluating the expression', () => {
  assert.equal(render('<button k-on:click="doThing()">x</button>'),
    '<button data-k-on-click="doThing()">x</button>');
});

test('k-on combines with k-text and k-bind', () => {
  assert.equal(render('<a k-bind:href="url" k-on:click="go()" k-text="label"></a>', { url: '/x', label: 'Go' }),
    '<a data-k-on-click="go()" href="/x">Go</a>');
});

test('k-on inside k-for keeps the handler expression and carries item scope', () => {
  assert.equal(render('<li k-for="n in nums" k-on:click="pick(n)" k-text="n"></li>', { nums: [1, 2] }),
    '<li data-k-on-click="pick(n)" data-k-scope="{&quot;n&quot;:1}">1</li>'
    + '<li data-k-on-click="pick(n)" data-k-scope="{&quot;n&quot;:2}">2</li>');
});

test('k-on inside k-for carries the index in data-k-scope', () => {
  const html = render('<li k-for="(n, i) in nums" k-on:click="pick(n, i)" k-text="n"></li>', { nums: ['a'] });
  assert.ok(html.includes('data-k-scope="{&quot;n&quot;:&quot;a&quot;,&quot;i&quot;:0}"'));
});

test('k-model renders a text input value and preserves data-k-model', () => {
  assert.equal(render('<input k-model="name">', { name: 'Ada' }), '<input data-k-model="name" value="Ada">');
});

test('k-model empty value renders a bare value attribute', () => {
  assert.equal(render('<input k-model="x">', { x: '' }), '<input data-k-model="x" value>');
});

test('k-model escapes the value attribute', () => {
  assert.equal(render('<input k-model="v">', { v: 'a"b&c' }), '<input data-k-model="v" value="a&quot;b&amp;c">');
});

test('k-model checkbox reflects truthiness', () => {
  assert.equal(render('<input type="checkbox" k-model="on">', { on: true }), '<input type="checkbox" data-k-model="on" checked>');
  assert.equal(render('<input type="checkbox" k-model="on">', { on: false }), '<input type="checkbox" data-k-model="on">');
});

test('k-model radio checks the matching value', () => {
  assert.equal(render('<input type="radio" value="a" k-model="pick">', { pick: 'a' }), '<input type="radio" value="a" data-k-model="pick" checked>');
  assert.equal(render('<input type="radio" value="a" k-model="pick">', { pick: 'b' }), '<input type="radio" value="a" data-k-model="pick">');
});

test('k-model textarea sets escaped content', () => {
  assert.equal(render('<textarea k-model="bio"></textarea>', { bio: 'hi <b>' }), '<textarea data-k-model="bio">hi &lt;b&gt;</textarea>');
});

test('k-model rejects unsupported tags', () => {
  assert.throws(() => render('<div k-model="x"></div>'), /k-model supports/);
});

test('k-model select marks the matching option selected', () => {
  assert.equal(
    render('<select k-model="pick"><option value="a">A</option><option value="b">B</option></select>', { pick: 'b' }),
    '<select data-k-model="pick"><option value="a">A</option><option value="b" selected>B</option></select>');
});

test('k-model select uses option text when no value attribute', () => {
  assert.equal(render('<select k-model="x"><option>Ada</option></select>', { x: 'Ada' }),
    '<select data-k-model="x"><option selected>Ada</option></select>');
});

test('k-model multiple select marks all matching options', () => {
  assert.equal(
    render('<select multiple k-model="picks"><option value="a">A</option><option value="b">B</option></select>', { picks: ['a', 'b'] }),
    '<select multiple data-k-model="picks"><option value="a" selected>A</option><option value="b" selected>B</option></select>');
});

test('k-model modifiers are preserved as data-k-model-mods', () => {
  assert.equal(render('<input k-model.number.trim="q">', { q: 'hi' }),
    '<input data-k-model="q" data-k-model-mods="number trim" value="hi">');
  assert.equal(render('<input k-model.lazy="q">', { q: 'hi' }),
    '<input data-k-model="q" data-k-model-mods="lazy" value="hi">');
});