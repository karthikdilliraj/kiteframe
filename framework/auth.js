// Auth primitives for Kiteframe — signed-cookie sessions, zero dependencies.
//
// Sessions are STATELESS: the payload (sub, iat, exp, + app-provided fields)
// travels inside the cookie, signed with HMAC-SHA256. The server can verify
// without a session store; revocation happens by expiry or by the app keeping
// a deny-list. Password hashing is your dance: Bun ships Bun.password.
//
//   // begin a session in a login action:
//   import { beginSession } from '../framework/auth.js';
//   export const action = async ({ form }) => {
//     const user = await authenticate(form.get('email'), form.get('password'));
//     if (!user) return '/login?error=1';
//     const { header } = beginSession({ id: user.id, role: user.role },
//       { secret: Bun.env.SESSION_SECRET });
//     return new Response(null, { status: 303, headers: { location: '/', 'set-cookie': header } });
//   };
//
//   // guard pages with *.page.js metadata:
//   //   export default { auth: true };            // any valid session
//   //   export default { auth: ['admin'] };       // role must match
//   //   export default { guest: true };           // must NOT have a session
//
// Router wiring: createRouter({ auth: { secret, ... } }) parses the cookie
// before middleware runs and exposes ctx.session / ctx.user, then enforces
// the page metadata (303 redirects to login/home).

import { createHmac, timingSafeEqual } from 'node:crypto';

export const AUTH_DEFAULTS = {
  cookieName: 'kitekit.sid',
  loginPath: '/login',
  homePath: '/',
  sessionKey: 'session',
  userKey: 'user',
  maxAge: 60 * 60 * 24 * 7, // one week
};

// payload → "b64url(payload).hmac" — the token is self-describing.
export function sign(payload, secret) {
  if (!secret) throw new Error('[Kiteframe] auth secret is required');
  const body = Buffer.from(JSON.stringify(payload)).toString('base64url');
  const mac = createHmac('sha256', secret).update(body).digest('base64url');
  return `${body}.${mac}`;
}

// token → payload, or null when malformed, tampered, wrong-secret or expired.
export function verify(token, secret, nowSec = Math.floor(Date.now() / 1000)) {
  if (!token || !secret) return null;
  const dot = token.indexOf('.');
  if (dot === -1) return null;
  const body = token.slice(0, dot);
  const mac = token.slice(dot + 1);
  const expected = createHmac('sha256', secret).update(body).digest('base64url');
  const a = Buffer.from(expected);
  const b = Buffer.from(mac);
  if (a.length !== b.length || !timingSafeEqual(a, b)) return null;
  try {
    const payload = JSON.parse(Buffer.from(body, 'base64url').toString());
    if (typeof payload !== 'object' || payload === null) return null;
    if (payload.exp !== undefined && !(payload.exp > nowSec)) return null;
    return payload;
  } catch {
    return null;
  }
}

export function parseCookies(header) {
  const out = {};
  for (const part of (header ?? '').split(';')) {
    const idx = part.indexOf('=');
    if (idx === -1) continue;
    const name = part.slice(0, idx).trim();
    if (name) out[name] = part.slice(idx + 1).trim();
  }
  return out;
}

export const getCookie = (request, name = AUTH_DEFAULTS.cookieName) =>
  parseCookies(request.headers?.get?.('cookie') ?? '')[name];

// Start a session for a user: returns { token, header } where `header` is a
// ready-made Set-Cookie value. The user's own fields (role, name, …) travel in
// the signed payload alongside `sub`; `include` adds/overrides — keep the
// payload small and JSON-safe.
export function beginSession(user, opts = {}) {
  const {
    secret,
    cookieName = AUTH_DEFAULTS.cookieName,
    maxAge = AUTH_DEFAULTS.maxAge,
    include = null,
    path = '/',
    sameSite = 'Lax',
    httpOnly = true,
    secure = false,
  } = opts;
  const now = Math.floor(Date.now() / 1000);
  const { id, sub, ...extra } = user ?? {};
  const payload = { sub: id ?? sub, ...extra, ...(include ?? {}), iat: now, exp: now + maxAge };
  const token = sign(payload, secret);
  const header = `${cookieName}=${token}; Path=${path}; Max-Age=${maxAge}; SameSite=${sameSite}`
    + `${httpOnly ? '; HttpOnly' : ''}${secure ? '; Secure' : ''}`;
  return { token, header };
}

// The Set-Cookie header value that clears a session.
export function endSession(cookieName = AUTH_DEFAULTS.cookieName, path = '/') {
  return `${cookieName}=; Path=${path}; Max-Age=0; SameSite=Lax; HttpOnly`;
}