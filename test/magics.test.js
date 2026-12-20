import { test } from 'bun:test';
import assert from 'node:assert/strict';
import { evaluate, createScope } from '../src/index.js';
import { registerMagic, unregisterMagic, listMagics } from '../src/magics.js';

const makeCtx = () => ({
  root: 'ROOT', state: { a: 1 }, refs: { btn: 'BTN' }, id: 7, store: { x: 2 }, watch() {},
});

test('built-in magics are injected with a component context', () => {
  const ctx = makeCtx();
  const s = () => createScope({});
  assert.equal(evaluate('$id', s(), { ctx }), 7);
  assert.equal(evaluate('$root', s(), { ctx }), 'ROOT');
  assert.equal(evaluate('$data.a', s(), { ctx }), 1);
  assert.equal(evaluate('$refs.btn', s(), { ctx }), 'BTN');
  assert.equal(evaluate('$store.x', s(), { ctx }), 2);
  assert.equal(evaluate('typeof $nextTick', s(), { ctx }), 'function');
  assert.equal(evaluate('$el', s(), { ctx, $el: 'EL' }), 'EL');
  assert.equal(evaluate('$event', s(), { ctx, $event: 'EV' }), 'EV');
});

test('magics are absent without a context (SSR/unit path unchanged)', () => {
  assert.equal(evaluate('typeof $el', createScope({})), 'undefined');
  assert.equal(evaluate('$parent.x', createScope({}, createScope({ x: 1 }))), 1);
});

test('custom magics can be registered, listed and removed', () => {
  registerMagic('now', () => 123);
  assert.ok(listMagics().includes('$now'));
  assert.equal(evaluate('$now', createScope({}), { ctx: makeCtx() }), 123);
  unregisterMagic('$now');
  assert.ok(!listMagics().includes('$now'));
});

test('the magic layer does not interfere with writes to scope data', () => {
  const data = { n: 1 };
  evaluate('n = n + 1', createScope(data), { ctx: makeCtx() });
  assert.equal(data.n, 2);
});

test('magic factories receive ctx and per-evaluation extras', () => {
  registerMagic('who', (ctx, extra) => `${ctx.id}:${extra?.$el ?? '-'}`);
  assert.equal(evaluate('$who', createScope({}), { ctx: makeCtx(), $el: 'X' }), '7:X');
  unregisterMagic('who');
});