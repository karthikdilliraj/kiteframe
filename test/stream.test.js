import { test } from 'bun:test';
import assert from 'node:assert/strict';
import { render, renderToSink } from '../src/index.js';
import { WorkerPool, WINDOW } from '../src/worker-pool.js';

test('renderToSink concatenates to the same output as render', () => {
  const tpl = '<ul><li k-for="n in nums" k-text="n"></li></ul>';
  const data = { nums: [1, 2, 3] };
  const chunks = [];
  renderToSink(tpl, data, { push: (c) => chunks.push(c) });
  assert.equal(chunks.join(''), render(tpl, data));
  assert.ok(chunks.length > 1); // emitted in pieces, not one string
});

test('worker pool renders and streams chunks', async () => {
  const pool = new WorkerPool(1);
  try {
    const chunks = [];
    await pool.run('<p k-text="x"></p>', { x: 'hi' }, (c) => chunks.push(c));
    assert.equal(chunks.join(''), '<p>hi</p>');
  } finally {
    await pool.close();
  }
});

test('worker pool handles concurrent jobs across workers', async () => {
  const pool = new WorkerPool(2);
  try {
    const tpl = '<ul><li k-for="n in nums" k-text="n"></li></ul>';
    const collect = (nums) => {
      const c = [];
      return pool.run(tpl, { nums }, (x) => c.push(x)).then(() => c.join(''));
    };
    const [a, b, c] = await Promise.all([collect([1, 2]), collect([3, 4]), collect([5, 6])]);
    assert.equal(a, '<ul><li>1</li><li>2</li></ul>');
    assert.equal(b, '<ul><li>3</li><li>4</li></ul>');
    assert.equal(c, '<ul><li>5</li><li>6</li></ul>');
  } finally {
    await pool.close();
  }
});

test('worker pool surfaces render errors', async () => {
  const pool = new WorkerPool(1);
  try {
    await assert.rejects(pool.run('<p k-text="a +"></p>', {}, () => {}), /Expression failed/);
  } finally {
    await pool.close();
  }
});

test('backpressure bounds in-flight chunks for a slow consumer', async () => {
  const pool = new WorkerPool(1);
  try {
    const tpl = '<ul><li k-for="n in nums" k-text="n"></li></ul>';
    const nums = Array.from({ length: 20000 }, (_, i) => i); // ~20 chunks > WINDOW
    let inFlight = 0, maxInFlight = 0;
    const chunks = [];
    await pool.run(tpl, { nums }, (chunk) => {
      inFlight++;
      maxInFlight = Math.max(maxInFlight, inFlight);
      chunks.push(chunk);
      return new Promise((r) => setTimeout(() => { inFlight--; r(); }, 1)); // slow drain
    });
    assert.equal(chunks.join(''), render(tpl, { nums }));
    assert.ok(chunks.length > WINDOW, 'enough chunks to exercise the window');
    assert.ok(maxInFlight <= WINDOW, `in-flight ${maxInFlight} must be <= WINDOW ${WINDOW}`);
  } finally {
    await pool.close();
  }
});

test('fast consumer (returns true) streams correct output', async () => {
  const pool = new WorkerPool(1);
  try {
    const tpl = '<ul><li k-for="n in nums" k-text="n"></li></ul>';
    const nums = Array.from({ length: 5000 }, (_, i) => i);
    const chunks = [];
    await pool.run(tpl, { nums }, (c) => { chunks.push(c); return true; });
    assert.equal(chunks.join(''), render(tpl, { nums }));
  } finally {
    await pool.close();
  }
});

test('a throwing consumer rejects the job and the pool stays usable', async () => {
  const pool = new WorkerPool(1);
  try {
    await assert.rejects(
      pool.run('<p k-text="x"></p>', { x: 'hi' }, () => { throw new Error('consumer broke'); }),
      /consumer broke/,
    );
    const chunks = [];
    await pool.run('<p k-text="x"></p>', { x: 'ok' }, (c) => { chunks.push(c); return true; });
    assert.equal(chunks.join(''), '<p>ok</p>');
  } finally {
    await pool.close();
  }
});
test('a failed worker dispatch releases its slot for the next render', async () => {
  const pool = new WorkerPool(1);
  try {
    const template = '<p k-text="label"></p>';
    await assert.rejects(pool.render(template, { label: 'invalid', format() {} }), { name: 'DataCloneError' });
    assert.equal(await pool.render(template, { label: 'recovered' }), '<p>recovered</p>');
  } finally {
    await pool.close();
  }
});

test('closing rejects queued and active jobs', async () => {
  const pool = new WorkerPool(1);
  const active = assert.rejects(pool.render('<p>active</p>', {}), /closed/);
  const queued = assert.rejects(pool.render('<p>queued</p>', {}), /closed/);
  await pool.close();
  await Promise.all([active, queued]);
});

test('aborting a blocked worker rejects the job and lets queued work proceed', async () => {
  const pool = new WorkerPool(1);
  try {
    const controller = new AbortController();
    const job = pool.run('<p k-for="row in rows" k-text="row"></p>', {
      rows: Array.from({ length: 1000 }, () => 'a'.repeat(500)),
    }, () => {
      controller.abort();
      return new Promise(() => {});
    }, { signal: controller.signal });
    const next = pool.render('<p>next</p>', {});
    await assert.rejects(job, { name: 'AbortError' });
    assert.equal(await next, '<p>next</p>');
  } finally {
    await pool.close();
  }
});
