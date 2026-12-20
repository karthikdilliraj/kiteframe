import { test } from 'bun:test';
import assert from 'node:assert/strict';
import { parse, decodeEntities, cloneNode } from '../src/parser.js';
import { serialize } from '../src/serializer.js';
import { render, renderTree } from '../src/index.js';

test('parses nested elements into a tree', () => {
  const tree = parse('<div><p>hi <b>there</b></p></div>');
  const div = tree.children[0];
  assert.equal(div.type, 'element');
  assert.equal(div.tag, 'div');
  assert.equal(div.children[0].tag, 'p');
  assert.equal(div.children[0].children[1].tag, 'b');
});

test('parses quoted, unquoted and boolean attributes', () => {
  const tree = parse(`<input type="text" name='q' value=a+b required disabled>`);
  const input = tree.children[0];
  assert.deepEqual(input.attrs, [
    { name: 'type', value: 'text' },
    { name: 'name', value: 'q' },
    { name: 'value', value: 'a+b' },
    { name: 'required', value: '' },
    { name: 'disabled', value: '' },
  ]);
});

test('keeps > inside quoted attribute values', () => {
  const tree = parse('<a title="a > b" href="/x">link</a>');
  assert.equal(tree.children[0].attrs[0].value, 'a > b');
});

test('void elements have no children and no closing tag', () => {
  const tree = parse('<p>a<br>b<img src="x.png">c</p>');
  const p = tree.children[0];
  assert.equal(p.children.length, 5);
  assert.equal(p.children[1].void, true);
  assert.equal(serialize(tree), '<p>a<br>b<img src="x.png">c</p>');
});

test('self-closing syntax is accepted', () => {
  const tree = parse('<div><span/></div>');
  assert.equal(tree.children[0].children[0].tag, 'span');
  assert.equal(serialize(tree), '<div><span></span></div>');
});

test('preserves doctype and comments', () => {
  const html = '<!doctype html><!-- hello --><p>x</p>';
  assert.equal(serialize(parse(html)), html);
});

test('script and style content is raw (not entity-decoded or tag-parsed)', () => {
  const html = '<script>if (a < b && c > d) { x("<p>"); }</script>';
  const tree = parse(html);
  assert.equal(tree.children[0].children[0].raw, true);
  assert.equal(serialize(tree), html);
});

test('decodes entities in text and attributes', () => {
  assert.equal(decodeEntities('&amp;&lt;&gt;&quot;&#39;&nbsp;&#x1F600;'), '&<>"\'\u00A0😀');
  const tree = parse('<p title="a &amp; b">5 &lt; 6</p>');
  assert.equal(tree.children[0].attrs[0].value, 'a & b');
  assert.equal(tree.children[0].children[0].value, '5 < 6');
});

test('re-escapes on serialize (round-trip safety)', () => {
  const tree = parse('<p title="a &amp; b">5 &lt; 6</p>');
  assert.equal(serialize(tree), '<p title="a &amp; b">5 &lt; 6</p>');
});

test('lowercases tag names but preserves attribute name case', () => {
  const tree = parse('<DIV k-bind:viewBox="box"></DIV>');
  assert.equal(tree.children[0].tag, 'div');
  assert.equal(tree.children[0].attrs[0].name, 'k-bind:viewBox');
});

test('stray closing tags are ignored', () => {
  const tree = parse('<p>a</span>b</p>');
  assert.equal(serialize(tree), '<p>ab</p>');
});

test('cloneNode round-trips every node type and flag', () => {
  const html = '<!doctype html><!-- c --><div a="1" b><p>x &amp; y</p><br>'
    + '<img src="z.png"/><script>raw < text</script><span/></div>';
  const tree = parse(html);
  assert.deepEqual(cloneNode(tree), tree);
});

test('cloneNode produces fully independent trees', () => {
  const tree = parse('<div a="1"><p>x</p></div>');
  const clone = cloneNode(tree);
  const origDiv = tree.children[0];
  const cloneDiv = clone.children[0];
  cloneDiv.attrs[0].value = '2';
  cloneDiv.children[0].children[0].value = 'changed'; // the text node inside <p>
  cloneDiv.children.push({ type: 'text', value: '!', raw: false });
  assert.equal(origDiv.attrs[0].value, '1');
  assert.equal(origDiv.children[0].children[0].value, 'x');
  assert.equal(origDiv.children.length, 1);
});

test('cloneNode rejects unknown node types loudly', () => {
  assert.throws(() => cloneNode({ type: 'mystery' }), /Cannot clone node/);
});
test('named and numeric references follow text and attribute rules', () => {
  const html = '<p title="&copy; &notit=1">&copy; &CounterClockwiseContourIntegral; &#X80; &#0; &notit;</p>';
  const node = parse(html).children[0];
  assert.equal(node.attrs[0].value, '© &notit=1');
  assert.equal(node.children[0].value, '© ∳ € � ¬it;');
  assert.equal(render(html), '<p title="© &amp;notit=1">© ∳ € � ¬it;</p>');
  assert.equal(renderTree(html), render(html));
});

test('RCDATA decodes references and preserves literal markup as text', () => {
  const node = parse('<textarea>&copy;<b>literal</b></textarea>').children[0];
  assert.equal(node.children[0].value, '©<b>literal</b>');
  assert.equal(serialize(node), '<textarea>©&lt;b&gt;literal&lt;/b&gt;</textarea>');
});

test('optional list end tags keep sibling directive scopes independent', () => {
  const html = `<ul><li k-data="{ label: 'first' }">First<li k-text="label">Second</ul>`;
  const data = { label: 'second' };
  const expected = '<ul><li>First</li><li>second</li></ul>';
  assert.equal(render(html, data), expected);
  assert.equal(renderTree(html, data), expected);
  assert.equal(serialize(parse('<ul><li>outer<ul><li>a<li>b</ul><li>next</ul>')),
    '<ul><li>outer<ul><li>a</li><li>b</li></ul></li><li>next</li></ul>');
});

test('optional paragraph, option, and table cell end tags close on siblings', () => {
  assert.equal(serialize(parse('<p>First<p>Second<section>Third</section>')),
    '<p>First</p><p>Second</p><section>Third</section>');
  assert.equal(serialize(parse('<select><optgroup label="a"><option>1<option>2<optgroup label="b"><option>3</select>')),
    '<select><optgroup label="a"><option>1</option><option>2</option></optgroup><optgroup label="b"><option>3</option></optgroup></select>');
  assert.equal(serialize(parse('<table><tr><td>A<td>B<tr><td>C</table>')),
    '<table><tr><td>A</td><td>B</td></tr><tr><td>C</td></tr></table>');
});
