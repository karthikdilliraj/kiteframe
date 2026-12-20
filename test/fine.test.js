import { test } from 'bun:test';
import assert from 'node:assert/strict';
import { reactive, effect } from '../public/fine.js';

const tick = () => new Promise((r) => setTimeout(r, 10));

test('effect re-runs only when its own dependencies change', async () => {
  const state = reactive({ a: 1, b: 2 });
  let aRuns = 0, bRuns = 0;
  effect(() => { void state.a; aRuns++; });
  effect(() => { void state.b; bRuns++; });
  assert.equal(aRuns, 1);
  assert.equal(bRuns, 1);

  state.a = 10;
  await tick();
  assert.equal(aRuns, 2);
  assert.equal(bRuns, 1); // b untouched

  state.b = 20;
  await tick();
  assert.equal(aRuns, 2);
  assert.equal(bRuns, 2);
});

test('multiple synchronous writes batch into one re-run', async () => {
  const state = reactive({ x: 0 });
  let runs = 0;
  effect(() => { void state.x; runs++; });
  state.x = 1; state.x = 2; state.x = 3;
  await tick();
  assert.equal(runs, 2); // initial + one batched update
});

test('nested object reads are tracked deeply', async () => {
  const state = reactive({ user: { name: 'a' } });
  let runs = 0, seen;
  effect(() => { seen = state.user.name; runs++; });
  state.user.name = 'b';
  await tick();
  assert.equal(seen, 'b');
  assert.equal(runs, 2);
});

test('array mutation triggers iterating effects', async () => {
  const state = reactive({ items: [1, 2, 3] });
  let runs = 0, len;
  effect(() => { len = state.items.length; runs++; });
  state.items.push(4);
  await tick();
  assert.equal(len, 4);
  assert.equal(runs, 2);
});

test('writing an unchanged value does not trigger', async () => {
  const state = reactive({ a: 1 });
  let runs = 0;
  effect(() => { void state.a; runs++; });
  state.a = 1; // same value
  await tick();
  assert.equal(runs, 1);
});