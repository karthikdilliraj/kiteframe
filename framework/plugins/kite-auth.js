// Kiteframe's own auth plugin — the built-in signed-cookie stack, packaged the
// same way third-party adapters are: one plugin, one line.
//
//   import { start } from 'kiteframe/framework/server';
//   import { kiteAuth } from 'kiteframe/framework/plugins/kite-auth';
//
//   start({ root, plugins: [kiteAuth({ secret: Bun.env.SESSION_SECRET, getUser })] });
//
// Enables: cookie sessions in ctx, page-metadata guards (auth / roles /
// permissions / predicates / guest), CSRF tokens on every action, and `user`
// injected into every page's data. For path-scoped guarding instead of page
// metadata, use the requireAuth / requireRole middleware factories:
//
//   middleware: [
//     { path: '/admin', handler: requireRole(['admin']) },
//   ]
import { safeRedirect } from '../security.js';

export function kiteAuth({
  secret,
  getUser,
  cookieName,
  loginPath,
  homePath,
  csrf = true,
} = {}) {
  const auth = {
    ...(secret ? { secret } : {}),
    ...(getUser ? { getUser } : {}),
    ...(cookieName ? { cookieName } : {}),
    ...(loginPath ? { loginPath } : {}),
    ...(homePath ? { homePath } : {}),
  };
  const csrfOpts = csrf === false ? null : csrf === true ? { csrf: {} } : { csrf };
  return {
    name: 'kite-auth',
    options: { ...(Object.keys(auth).length ? { auth } : {}), ...(csrfOpts ?? {}) },
  };
}

// Middleware factories for path-scoped guards (alternative to page metadata).
// Both redirect instead of erroring, matching the metadata guards' semantics.

export const requireAuth = ({ loginPath = '/login' } = {}) => async (req, info) => {
  if (info.ctx?.session) return undefined;
  const url = new URL(req.url);
  const next = encodeURIComponent(url.pathname + url.search);
  return new Response(null, { status: 303, headers: { location: `${loginPath}?next=${next}` } });
};

export const requireRole = (roles, { homePath = '/' } = {}) => async (req, info) => {
  const blocked = await requireAuth()(req, info);
  if (blocked) return blocked;
  if (!roles.includes(info.ctx.user?.role)) {
    return new Response(null, { status: 303, headers: { location: safeRedirect(homePath) } });
  }
};