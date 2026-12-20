// Better Auth adapter plugin — one call, both seams:
//
//   import { start } from '../framework/server.js';
//   import { betterAuth } from '../framework/plugins/better-auth.js';
//   import { auth } from './lib/auth.js';  // your better-auth instance
//
//   start({ plugins: [betterAuth(auth)] });   // csrf: { secret } optional
//
// The plugin (1) mounts Better Auth's HTTP routes and (2) settles each
// request's session into ctx, unblocking everything else: page metadata
// guards (auth / roles / guest), loaders and actions reading ctx.user, and
// session-bound CSRF tokens.
//
// Written against the library's contract, not its code — zero dependencies.
// If you run Better Auth at a non-default base, pass { mountPath } to match.

export function betterAuth(authInstance, opts = {}) {
  const { mountPath = '/api/auth' } = opts;
  if (!authInstance || typeof authInstance.handler !== 'function') {
    throw new Error('[Kiteframe] betterAuth plugin needs a better-auth instance (auth.handler)');
  }
  return {
    name: 'better-auth',
    // Guards work off ctx.session/user without built-in cookies — no cookie
    // secret needed (Better Auth signs its own).
    options: { auth: {} },
    middleware: [
      // Seam 1: its HTTP routes (sign-in, callbacks, refresh…), all methods.
      { path: mountPath, handler: (req) => authInstance.handler(req) },
      // Seam 2: settle the session for every request → ctx.session / ctx.user.
      async (req) => {
        const data = await authInstance.api?.getSession?.({ headers: req.headers });
        return data?.session ? data : undefined;
      },
    ],
  };
}