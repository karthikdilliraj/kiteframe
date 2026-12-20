// Lightweight, zero-dependency security helpers for Kiteframe.

// ---------------------------------------------------------------------- headers
// Sensible HTTP response hardening. Applied by the router to rendered pages
// (and 404s) when createRouter({ security: {} }); per-page *.page.js
// `headers` override/extend this set. HSTS/CSP/COOP/dPermissions-Policy are
// deliberately opt-in — set them here or per page.
export const SECURITY_DEFAULTS = {
  'x-content-type-options': 'nosniff',
  'x-frame-options': 'DENY',
  'referrer-policy': 'strict-origin-when-cross-origin',
};

// ------------------------------------------------------------------- redirects
// Coerce a user-influenced `next`/return-to target into a safe same-origin
// path. Rejects absolute URLs, scheme-relative //, legacy-backslash tricks
// (browsers treat \ as /), and CR/LF header-injection.
export function safeRedirect(to, fallback = '/') {
  if (typeof to !== 'string') return fallback;
  const trimmed = to.trim();
  if (!trimmed) return fallback;
  if (/^[a-z][a-z0-9+.-]*:/i.test(trimmed)) return fallback; // "https:", "javascript:"
  if (trimmed.startsWith('//')) return fallback;
  if (trimmed.includes('\\') || trimmed.includes('\r') || trimmed.includes('\n')) return fallback;
  return trimmed.startsWith('/') ? trimmed : `/${trimmed}`;
}

// ---------------------------------------------------------------- rate limiting
// Fixed-window limiter, usable directly as router middleware:
//
//   middleware: [
//     { path: '/login', handler: rateLimit({ windowMs: 60_000, max: 5 }) },
//   ]
//
// Keys default to the client IP (x-forwarded-for aware). The default store is
// an in-memory Map PER LIMITER; pass a shared { get, set } store (async) to
// span processes — multi-node apps share one budget, but note counts are
// best-effort (read-modify-write, no atomicity): fine for throttling, not for
// exact accounting. `now` is injectable for tests; memory maps prune once
// they grow past 10,000 keys.
export function rateLimit({
  windowMs = 60_000,
  max = 100,
  key = (req) => req?.headers?.get?.('x-forwarded-for')?.split(',')[0]?.trim() ?? 'local',
  now = Date.now,
  message = 'Too many requests',
  store = null,
} = {}) {
  const buckets = store ? null : new Map();
  const getBucket = async (k) => ((store ? await store.get(k) : buckets.get(k)) ?? null);
  const saveBucket = async (k, b) => {
    if (store) await store.set(k, b);
    else buckets.set(k, b);
  };
  const prune = (t) => {
    if (!buckets || buckets.size <= 10_000) return;
    for (const [bKey, b] of buckets) if (b.resetAt <= t) buckets.delete(bKey);
  };
  return async (req) => {
    const k = typeof key === 'function' ? key(req) : String(key);
    const t = now();
    let bucket = await getBucket(k);
    if (!bucket || bucket.resetAt <= t) {
      bucket = { count: 0, resetAt: t + windowMs };
      await saveBucket(k, bucket);
      prune(t);
    }
    bucket.count += 1;
    await saveBucket(k, bucket);
    if (bucket.count > max) {
      const retry = Math.max(1, Math.ceil((bucket.resetAt - t) / 1000));
      return new Response(message, { status: 429, headers: { 'retry-after': String(retry) } });
    }
    return undefined;
  };
}