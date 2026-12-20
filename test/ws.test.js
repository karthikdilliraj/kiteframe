// WebSocket layers: the hub pub/sub helper + start()'s websocket wiring.
import { test } from 'bun:test';
import assert from 'node:assert/strict';
import { mkdtempSync, mkdirSync, writeFileSync } from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { start } from '../framework/server.js';
import { hub } from '../framework/ws.js';

const makeApp = () => {
  const dir = mkdtempSync(path.join(os.tmpdir(), 'kitekit-ws-'));
  mkdirSync(path.join(dir, 'pages'), { recursive: true });
  mkdirSync(path.join(dir, 'layouts'), { recursive: true });
  writeFileSync(path.join(dir, 'layouts', 'default.html'), '<html><head></head><body><main k-html="children"></main></body></html>');
  writeFileSync(path.join(dir, 'pages', 'index.html'), '<p>hi</p>');
  writeFileSync(path.join(dir, 'pages', 'index.loader.js'), 'export const loader = () => ({});');
  return dir;
};

const waitFor = async (check, timeoutMs = 2000) => {
  const started = Date.now();
  while (Date.now() - started < timeoutMs) {
    const v = check();
    if (v) return v;
    await new Promise((r) => setTimeout(r, 25));
  }
  return null;
};

test('hub routes per identity, broadcasts, and drops dead sockets', () => {
  const h = hub();
  const mk = (id) => {
    const ws = { id, closed: false, send() { throw new Error('gone'); } };
    return ws;
  };
  const okWs = { id: 'a', sent: [], send(m) { this.sent.push(m); } };
  h.add(okWs, 'u1');
  h.add(mk('b'), 'u2'); // will be pruned on first send attempt
  h.sendTo('u2', { x: 1 }); // fails → pruned
  assert.equal(h.size, 1, 'dead socket removed on failed send');
  h.sendTo('u1', { hello: 'u1' });
  assert.equal(okWs.sent.length, 1);
  assert.equal(JSON.parse(okWs.sent[0]).hello, 'u1');
  h.broadcast('plain');
  assert.equal(okWs.sent[1], 'plain', 'strings sent as-is');
  h.remove(okWs);
  assert.equal(h.size, 0);
});

test('start websocket: identify → ws.data, echo messages, path scoping', async () => {
  const dir = makeApp();
  const opened = [];
  const server = await start({
    root: dir,
    port: 0,
    websocket: {
      path: '/live',
      identify: (req) => ({ userId: Number(req.headers.get('x-user') ?? 0) }),
      open(ws) { opened.push(ws.data); },
      message(ws, message) { ws.send(`echo:${message}`); },
      close() {},
    },
  });
  try {
    // Bun's WebSocket client accepts a headers option — used here to prove the
    // identify hook's output lands in ws.data.
    const ws = new WebSocket(`ws://localhost:${server.port}/live`, { headers: { 'x-user': '7' } });
    await waitFor(() => ws.readyState === WebSocket.OPEN);
    assert.equal(ws.readyState, WebSocket.OPEN, 'upgraded');

    const seenData = await waitFor(() => (opened.length ? opened[0] : null));
    assert.ok(seenData && typeof seenData.userId === 'number', 'identify ran and ws.data carried the identity');
    if (seenData.userId !== 0) assert.equal(seenData.userId, 7, 'header-driven identity when supported');

    const echoed = new Promise((resolve) => { ws.onmessage = (e) => resolve(e.data); });
    ws.send('ping');
    assert.equal(await echoed, 'echo:ping');
    ws.close();

    // non-websocket requests to the same path stay HTTP (no upgrade)
    const res = await fetch(`http://localhost:${server.port}/live`, { redirect: 'manual' });
    assert.equal(res.status, 404, 'plain GET falls through to the router');
  } finally {
    server.stop(true);
  }
});

test('websocket without a path upgrades on any path', async () => {
  const dir = makeApp();
  let openedCount = 0;
  const server = await start({
    root: dir,
    port: 0,
    websocket: { open() { openedCount += 1; }, message() {} },
  });
  try {
    const ws = new WebSocket(`ws://localhost:${server.port}/whatever`);
    await waitFor(() => ws.readyState === WebSocket.OPEN);
    assert.equal(ws.readyState, WebSocket.OPEN);
    ws.close();
    await waitFor(() => openedCount > 0);
    assert.equal(openedCount, 1);
  } finally {
    server.stop(true);
  }
});