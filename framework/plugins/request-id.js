// Request-ID plugin — one ID per response, generated in the respond hook.
//
//   plugins: [requestId()]
//
// IDs are response-side on purpose: putting a per-request value into ctx
// would leak into the page-cache key (ctx is part of it) and turn every
// cached hit into a miss. For middleware/log correlation, generate your own
// token in middleware and accept the cache tradeoff — or log response IDs.
// Inbound x-request-id values are honored, prefixed.
export function requestId({ header = 'x-request-id', inbound = true } = {}) {
  return {
    name: 'request-id',
    respond: async (res, info) => {
      const seen = inbound ? info.requestHeaders?.[header] : null;
      return { [header]: seen ? `k-${seen}` : `k-${crypto.randomUUID()}` };
    },
  };
}