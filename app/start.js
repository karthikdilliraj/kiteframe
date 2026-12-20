// Kiteframe demo — signed sessions, CSRF and per-user SQLite persistence.
import path from 'node:path';
import { start } from '../framework/server.js';
import { rateLimit } from '../framework/security.js';
import { kiteAuth } from '../framework/plugins/kite-auth.js';
import { database } from '../framework/plugins/database.js';
import { openSQLite } from '../framework/database/sqlite.js';
import { hub } from '../framework/ws.js';
import { getCookie, verify } from '../framework/auth.js';
import { schema, seedDemo } from './lib/db.js';
import { userFromSession } from './lib/auth.js';

export async function startDemo({
  filename = path.join(import.meta.dir, 'data.db'),
  port = Number(process.env.PORT || 3005),
  dev = process.argv.includes('--dev') || process.env.KITE_DEV === '1',
  secret = process.env.SESSION_SECRET ?? 'kitekit-dev-secret-change-me',
} = {}) {
  const adapter = openSQLite({ filename });
  try {
    adapter.initialize(schema);
    adapter.client.query('PRAGMA journal_mode = WAL').get();
    seedDemo(adapter.client);

    const live = hub(); // ws → userId, for per-user todo pushes
    return await start({
      root: import.meta.dir,
      port,
      dev,
      compression: true,
      plugins: [
        database(adapter),
        kiteAuth({ secret, getUser: (session) => userFromSession(adapter.client, session) }),
        { serverContext: { sessionSecret: secret } },
      ],
      security: {},
      middleware: [
        { path: '/login', handler: rateLimit({ windowMs: 60_000, max: 10 }) },
        async () => ({ hub: live }),
      ],
      websocket: {
        path: '/live',
        identify: (req) => {
          const session = verify(getCookie(req), secret);
          return { userId: session ? Number(session.sub) : null };
        },
        open(ws) { live.add(ws, ws.data?.userId ?? null); },
        close(ws) { live.remove(ws); },
      },
    });
  } catch (error) {
    adapter.close();
    throw error;
  }
}

if (import.meta.main) {
  if (!process.env.SESSION_SECRET) {
    console.warn('[demo] SESSION_SECRET not set — using the dev default (fine locally; set it in production)');
  }
  await startDemo();
}
