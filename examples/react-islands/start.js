// Live server for the React islands example. `clientBundle: true` makes the
// server bundle pages/**/*.islands.js on demand (TSX + app-installed React),
// so no separate build command is needed for local/production serving.
import { start } from '../../framework/server.js';

export async function startReactExample({ port = Number(process.env.PORT || 3030), dev = false } = {}) {
  return start({
    root: import.meta.dir,
    port,
    dev,
    clientBundle: true,
  });
}

if (import.meta.main) await startReactExample();
