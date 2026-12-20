// A small worker pool for off-main-thread rendering with chunk streaming and
// BACKPRESSURE-aware flow control.
//
//   const pool = new WorkerPool(4);
//   await pool.run(template, data, (chunk) => {
//     const ok = res.write(chunk);
//     return ok ? true : new Promise(r => res.once('drain', r));
//   });
//   await pool.close();
//
// onChunk returns `true` when the chunk was accepted, or a Promise that resolves
// when the consumer can accept more (e.g. socket 'drain'). Flow control uses a
// shared credit counter (SharedArrayBuffer + Atomics): the worker spends one
// credit per flushed chunk and blocks when credits are exhausted; the parent
// replenishes a credit on acceptance. In-flight data is bounded by WINDOW chunks,
// so a slow consumer never causes unbounded buffering.

import { Worker } from 'node:worker_threads';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const WORKER_PATH = path.join(path.dirname(fileURLToPath(import.meta.url)), 'render-worker.js');

export const WINDOW = 8; // max chunks in flight (× 16 KB flush size)

export class WorkerPool {
  constructor(size = Math.max(1, Math.min(4, os.cpus().length - 1))) {
    if (!Number.isInteger(size) || size < 1) throw new RangeError('WorkerPool size must be a positive integer');
    this.slots = new Set();
    this.queue = [];
    this.terminating = new Set();
    this.nextId = 1;
    this.closed = false;
    this.closing = null;
    for (let i = 0; i < size; i++) this.#spawn();
  }

  #spawn() {
    const worker = new Worker(WORKER_PATH);
    const slot = { worker, job: null };
    this.slots.add(slot);
    worker.on('message', (msg) => this.#onMessage(slot, msg));
    worker.on('error', (err) => this.#retire(slot, err));
    worker.on('exit', (code) => this.#retire(slot, new Error(`Render worker exited (${code})`)));
  }

  run(template, data, onChunk, { signal } = {}) {
    if (this.closed) return Promise.reject(new Error('WorkerPool is closed'));
    if (signal?.aborted) return Promise.reject(signal.reason);
    return new Promise((resolve, reject) => {
      const credits = new Int32Array(new SharedArrayBuffer(4));
      Atomics.store(credits, 0, WINDOW);
      const job = {
        id: this.nextId++, template, data, onChunk, credits, resolve, reject, signal,
        slot: null, pending: 0, ended: false,
      };
      if (signal) {
        job.abort = () => {
          if (job.slot) {
            this.#retire(job.slot, signal.reason);
          } else {
            const index = this.queue.indexOf(job);
            if (index !== -1) this.queue.splice(index, 1);
            this.#settle(job, false, signal.reason);
          }
        };
        signal.addEventListener('abort', job.abort, { once: true });
      }
      this.queue.push(job);
      this.#drain();
    });
  }

  render(template, data, options) {
    const chunks = [];
    return this.run(template, data, (chunk) => chunks.push(chunk), options).then(() => chunks.join(''));
  }

  #drain() {
    for (const slot of this.slots) {
      while (!this.closed && !slot.job && this.queue.length) {
        const job = this.queue.shift();
        slot.job = job;
        job.slot = slot;
        try {
          slot.worker.postMessage({
            id: job.id, template: job.template, data: job.data, sab: job.credits.buffer,
          });
        } catch (err) {
          this.#settle(job, false, err);
        }
      }
    }
  }

  #settle(job, success, reason) {
    if (job.slot) job.slot.job = null;
    job.slot = null;
    job.signal?.removeEventListener('abort', job.abort);
    if (success) job.resolve();
    else job.reject(reason);
  }

  #onMessage(slot, msg) {
    const job = slot.job;
    if (!job || job.id !== msg.id) return;
    if (msg.type === 'chunk') {
      const replenish = () => {
        if (slot.job !== job) return;
        Atomics.add(job.credits, 0, 1);
        Atomics.notify(job.credits, 0);
      };
      try {
        const result = job.onChunk(msg.data);
        if (result && typeof result.then === 'function') {
          job.pending++;
          Promise.resolve(result).then(() => {
            if (slot.job !== job) return;
            job.pending--;
            replenish();
            this.#finish(job);
          }, (err) => {
            if (slot.job === job) this.#retire(slot, err);
          });
        } else {
          replenish();
        }
      } catch (err) {
        this.#retire(slot, err);
      }
    } else if (msg.type === 'end') {
      job.ended = true;
      this.#finish(job);
    } else if (msg.type === 'error') {
      this.#settle(job, false, new Error(msg.error));
      this.#drain();
    }
  }

  #finish(job) {
    if (!job.ended || job.pending) return;
    this.#settle(job, true);
    this.#drain();
  }

  #retire(slot, reason) {
    if (!this.slots.delete(slot)) return;
    if (slot.job) this.#settle(slot.job, false, reason);
    const terminating = slot.worker.terminate().catch(() => {});
    this.terminating.add(terminating);
    terminating.then(() => {
      this.terminating.delete(terminating);
      if (!this.closed) {
        this.#spawn();
        this.#drain();
      }
    });
  }

  close() {
    if (this.closing) return this.closing;
    this.closed = true;
    const error = new Error('WorkerPool is closed');
    for (const job of this.queue.splice(0)) this.#settle(job, false, error);
    for (const slot of this.slots) this.#retire(slot, error);
    this.closing = Promise.all(this.terminating).then(() => {});
    return this.closing;
  }
}
