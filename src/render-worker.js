// Render worker: runs Kiteframe off the main event loop and streams buffered
// HTML chunks back to the parent with credit-based backpressure.
//
// The parent shares a credit counter (SharedArrayBuffer). Each flushed chunk
// spends one credit; when credits are exhausted the worker blocks here
// (Atomics.wait) until the parent replenishes — i.e. until the consumer accepts
// more data. This bounds in-flight memory for slow clients without blocking the
// server's main loop.

import { parentPort } from 'node:worker_threads';
import { renderToSink } from './index.js';

const FLUSH_BYTES = 16 * 1024;

parentPort.on('message', ({ id, template, data, sab }) => {
  const credits = new Int32Array(sab);

  const acquireCredit = () => {
    let c = Atomics.load(credits, 0);
    while (c <= 0) {
      Atomics.wait(credits, 0, c); // block until the parent replenishes
      c = Atomics.load(credits, 0);
    }
    Atomics.sub(credits, 0, 1);
  };

  const sink = {
    buf: [],
    size: 0,
    push(chunk) {
      if (typeof chunk !== 'string' || chunk === '') return;
      this.buf.push(chunk);
      this.size += chunk.length;
      if (this.size >= FLUSH_BYTES) this.flush();
    },
    flush() {
      if (this.size === 0) return;
      acquireCredit(); // backpressure: wait for capacity BEFORE posting
      parentPort.postMessage({ id, type: 'chunk', data: this.buf.join('') });
      this.buf = [];
      this.size = 0;
    },
  };

  try {
    renderToSink(template, data, sink);
    sink.flush();
    parentPort.postMessage({ id, type: 'end' });
  } catch (err) {
    parentPort.postMessage({ id, type: 'error', error: err.message });
  }
});