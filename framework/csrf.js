// CSRF protection for Kiteframe actions — synchronizer tokens bound to the
// signed session cookie. Zero dependencies.
//
// A token is HMAC(secret|csrf, <raw session cookie>) — *derived*, not stored:
// stateless, safe with the page cache (cached HTML embeds the token of the
// session that rendered it), and it rotates for free on every new session.
//
// Forms include it as a hidden field; fetch-based actions send it as a header:
//
//   <form method="post" action="/todos/add">
//     <input type="hidden" name="_csrf" k-bind:value="csrfToken">
//     …
//   </form>
//
//   await fetch('/todos/add', { method: 'POST', headers: { 'x-kite-csrf': token }, body: … });
//
// Router wiring: createRouter({ csrf: { … } }) — the secret falls back to
// auth.secret. Only requests with a live session are gated (a CSRF attack
// needs the victim's session to be worth anything); anonymous actions are
// yours to judge safe, or put them behind auth.

import { createHmac, timingSafeEqual } from 'node:crypto';

export const CSRF_DEFAULTS = {
  field: '_csrf',
  header: 'x-kite-csrf',
  dataKey: 'csrfToken', // name injected into every page's loader data
  sessionKey: 'session',
};

// Deterministic per-session token: same session → same token (page cache OK),
// different session → different token, unforgeable without the secret.
export function csrfToken(rawSessionToken, secret) {
  if (!secret) throw new Error('[Kiteframe] csrf secret is required');
  return createHmac('sha256', `${secret}|csrf`).update(rawSessionToken ?? '').digest('base64url');
}

// Constant-time comparison against the token derived for the live session.
export function csrfMatches(rawSessionToken, secret, provided) {
  if (!provided || !secret) return false;
  const expected = csrfToken(rawSessionToken, secret);
  const a = Buffer.from(expected);
  const b = Buffer.from(String(provided));
  return a.length === b.length && timingSafeEqual(a, b);
}