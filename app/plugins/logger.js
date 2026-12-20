// app/plugins/logger.js — a router plugin discovered from the plugins/
// directory (no wiring needed in start.js).
export default {
  name: 'request-logger',
  middleware: async (req) => {
    const url = new URL(req.url);
    console.log(`${req.method} ${url.pathname}${url.search}`);
  },
};