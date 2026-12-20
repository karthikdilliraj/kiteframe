import path from 'node:path';
import { createRouter } from '../../framework/router.js';
import { getUser, secret } from './data.js';

const framework = process.argv[2];
let handle;
if (framework === 'kiteframe') {
  const router = await createRouter({
    root: path.join(import.meta.dir, 'fixture'),
    cacheTemplates: true,
    auth: { secret, getUser },
    csrf: {},
  });
  handle = (request) => router.handle(request);
} else if (framework === 'hono') {
  const { createHonoApp } = await import('./hono.jsx');
  const app = createHonoApp();
  handle = (request) => app.fetch(request);
} else {
  throw new Error('Select kiteframe or hono');
}

const server = Bun.serve({
  hostname: '127.0.0.1',
  port: 0,
  fetch(request) {
    if (new URL(request.url).pathname === '/__benchmark_metrics') {
      return Response.json({ ...process.cpuUsage(), rss: process.memoryUsage.rss() });
    }
    return handle(request);
  },
});
console.log(server.url.href);
