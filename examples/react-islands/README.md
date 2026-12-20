# React islands example

A minimal Kiteframe app with a real TSX React component (`components/Counter.tsx`)
whose initial state comes from a loader, two independent server-rendered/hydrated
instances, one client-only `createRoot` instance, and a native Fine `k-hydrate`
island on the same page.

Kiteframe itself has no React dependency; React/ReactDOM come from this app's
`package.json` and are resolved from this app root.

```bash
cd examples/react-islands
bun install
bun start.js                 # live server on :3030 (clientBundle: true, no build step)
bun ../../framework/cli.js export --root . --out dist --base /site
```

- `plugins/react.js` — discovers `reactIslands({ components: { Counter } })` for
  both the live server and static export.
- `pages/index.html` — `k-react="Counter" k-with="{ initial, ... }"` (SSR +
  hydration) and `k-react="Counter" k-react-client` (client-only).
  `k-with` is the explicit JSON props object; loader data not passed there (see
  `serverOnly` in `pages/index.loader.js`) never reaches the payload.
- `pages/index.islands.js` — client entry: `defineReactIsland` + `bootReact` and a
  native Fine island's `defineFine` + `bootFine`.
- `pages/plain.html` — a route with no islands, so no client entry and no React
  bytes are referenced.

In an app using the installed package the imports are `kiteframe/react`,
`kiteframe/react/client`, and `kiteframe/framework/server`; this checkout example
uses relative imports into `../../framework/` and is auto-discovered by the
package's client bundler.

Limits: no RSC, streaming SSR or whole-page React routing; `k-react` cannot be
nested inside `k-hydrate`; props must be plain JSON (no functions, Dates, Maps,
BigInts, `undefined` or cycles); the mount node is a `<div data-kite-react>`
(static attributes are copied from the template element).
