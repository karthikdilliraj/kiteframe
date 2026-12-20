# 🪁 Kiteframe

A zero-dependency, server-rendered web framework for Bun. Write HTML with
`k-*` directives and pass in data. Kiteframe evaluates the directives on the
server and sends rendered HTML to the browser. Add hydration islands where
you need client-side interactivity.

```js
import { render } from 'kiteframe';

render(
  `<div k-data="{ user: { name: 'Ada' }, show: true }">
     <h1 k-text="'Hello, ' + user.name + '!'"></h1>
     <p k-if="show">Visible only when show is truthy.</p>
     <ul><li k-for="n in [1, 2, 3]" k-text="n"></li></ul>
   </div>`,
);
// → <div>
//      <h1>Hello, Ada!</h1>
//      <p>Visible only when show is truthy.</p>
//      <ul><li>1</li><li>2</li><li>3</li></ul>
//    </div>
```

## Install from npm

```sh
bun add kiteframe
```

To start a new Bun app from the CLI:

```sh
bunx kiteframe new my-app
cd my-app
bun install
bun start.js
```

## Quick start from a checkout

```bash
bun run start    # demo server at http://localhost:3000
bun run app      # Kiteframe framework demo at http://localhost:3005 (ada@kite.dev / kite123)
bun run app:dev  # same, with auto-reload + error overlay (dev mode)
bun run dev      # engine demo, with auto-restart on file changes
bun framework/cli.js new my-app --framework .   # scaffold a new app from this checkout
bun framework/cli.js routes --root app          # print the route table + metadata
bun framework/cli.js export --root app --out dist   # pre-render to static HTML
bun run docs      # the docs site itself (a Kiteframe app) at :3010
bun run docs:build # …exported to docs/dist — static, framework-free
bun scripts/pack-check.mjs              # end-to-end: pack tarball → install → test → boot
bun test         # test suite (bun:test)
bun run bench    # engine + HTTP latency benchmarks
bun run bench:heavy   # streaming + worker-thread heavy-page benchmark
bun run bench:kit     # full-stack bench: auth + CSRF + sqlite loaders
```

- **`/`** — directive playground driven by query params (`?name=Ada&admin=on&debug=on&qty=7`).
  Every form submit re-renders the whole page on the server.
- **`/todos`** — a classic todo app (add / toggle / delete / clear completed) with an
  in-memory store and **zero client-side JavaScript**.
- **`/board`** — a **client-hydrated drag-and-drop board**: a `k-model.trim` text filter,
  a `k-model` `<select>` tag filter, and per-card remove buttons
  (`k-on:click="remove(item.id)"` with live item scope). Only dirty expressions
  re-evaluate; card nodes are preserved across reorders. Add `?hydrate=markers` for
  in-place hydration.
- **`/heavy?rows=N`** — a large table rendered in a **worker thread** and **streamed** to
  the client in chunks (default 10k rows, up to 200k). `/heavy-sync` renders the same page
  on the main thread as a benchmark baseline.
- **`POST /api/render`** renders a built-in text template with request data.

  ```bash
  curl -s localhost:3000/api/render \
    -H 'content-type: application/json' \
    -d '{"data":{"msg":"hi <b>there</b>"}}'
  # → <p>hi &lt;b&gt;there&lt;/b&gt;</p>
  ```

## Runtime: Bun only

Kiteframe supports **Bun 1.3+**. This checkout pins **Bun 1.4.5** for development
and deployment. The server uses `Bun.serve`; the engine, worker pool and
backpressure use standard JS plus Bun-compatible `node:` modules (`node:worker_threads`,
`node:path`); the client runtime is browser code and unaffected by the server runtime.

```bash
bun run start     # demo server
bun test          # test suite (bun:test)
bun run bench     # benchmarks under Bun.serve
```

To include the headless Chromium smoke test, set `KITE_BROWSER` to your Chrome or
Chromium executable and run `bun test test/export.test.js`.

Measured on this machine (Bun 1.3.14, loopback, indicative):

- HTTP demo pages are **~2.5–3× faster than the earlier Node `node:http` setup**
  (`GET /` 0.39 → 0.16 ms, `GET /todos` 0.26 → 0.09 ms), ~4.6× on `POST /api/render`,
  and ~2.2× at 50 concurrent clients (~16.7k req/s).
- Compiled SSR is ~12–16% faster than Node; the tree path is ~14% slower.
- Heavy page: Bun renders faster overall (main-thread 74 ms vs 114 ms); worker messaging
  gives slightly worse TTFB (29 vs 24 ms) and higher responsive-request latency
  (17 vs 7 ms — still ~4× better than blocking the main thread).

## The full-stack framework layer

Phase 1 of a file-based framework on top of the engine: routing, data loaders,
form actions and nested layouts ([framework/](framework/) + demo app in [app/](app/)).

```
app/
├── start.js                    # bun app/start.js → Bun.serve on :3005
├── layouts/default.html        # outer shell, <main k-html="children"></main>
├── pages/
│   ├── index.html + index.loader.js + index.islands.js
│   ├── login.html/.loader.js/.action.js/.page.js   # guest-only, rate-limited
│   ├── logout.html + logout.action.js
│   ├── todos.html + todos.loader.js + todos.action.js + todos.page.js  # auth-gated
│   ├── items/[id].html + [id].loader.js     # dynamic segment
│   └── 404.html
├── lib/
│   ├── db.js                    # declarative users + todos schema and demo seed
│   ├── auth.js                  # authenticate (Bun.password) + session → user
│   └── todos.js                 # per-user todo queries
├── plugins/
│   └── logger.js                # router plugins (auto-discovered, sorted)
├── themes/                    # theme plugins (default + dark demos)
│   ├── default/               # index.js manifest + layout + partials + css + runtime
│   └── dark/
├── components/                # component library (pulled in by themes)
│   ├── card/                  # partial + css + typed props
│   ├── button/                # partial + island (k-button) + css + typed props
│   ├── badge/ alert/ field/   # labels, feedback, native form chrome
│   ├── input/ textarea/ select/ checkbox/ radio-group/  # native form controls
│   └── empty-state/ pagination/ disclosure/
└── public/style.css
framework/
├── router.js                   # createRouter({ root }) / NotFound
└── server.js                   # start({ root, port }) — Bun.serve + static
```

**Conventions**

- `pages/index.html` → `/`; `pages/items/[id].html` → `/items/:id` (`[id]` → `params.id`).
- `pages/x.loader.js` — `export const loader = ({ params, query }) => data`; return `null` for 404.
- `pages/x.action.js` — `export const action = ({ params, query, form, request }) => location | Response`; form posts redirect (PRG).
- `_layout.html` in any directory wraps pages below it (innermost first); `layouts/default.html` is the outer shell. Layouts receive page data + `children` via `k-html="children"`, plus `title`/`runtime` defaults.
- **Hydration islands** use `k-hydrate="name"`. The router renders each instance
  with its surrounding scope and injects the page's `.islands.js` module. Use
  `k-with="{ count }"` to select the initial browser state. Islands that omit
  `k-with` start with an empty state. Define the component and call `bootFine()`
  in the client entry module.

  ```html
  <!-- pages/index.html -->
  <div k-hydrate="counter" k-with="{ count }">
    <button k-on:click="inc()">+</button>
    <span k-text="count"></span>
  </div>
  ```

  ```js
  // pages/index.islands.js — served as an ES module, loaded automatically
  import { defineFine, bootFine } from '/fine.js';
  defineFine('counter', { init(state) { return { inc() { state.count++; } }; } });
  bootFine();
  ```

  Pages **without** `k-hydrate` keep the pure-compiled SSR path (no payload, no client JS).
  Verified in Chrome: the island mounts from the payload and clicks update state with
  **zero network calls**.

- **React islands (opt-in, [kiteframe/react](framework/react.js))**: React is not a
  framework dependency. Install `react` + `react-dom` in the app, register server
  components from an auto-discovered `plugins/react.js` with
  `reactIslands({ components: { Counter } })`, then use
  `<div k-react="Counter" k-with="{ initial }"></div>` (server-rendered with
  `renderToString` + `hydrateRoot`) or add `k-react-client` for a client-only
  `createRoot` mount. `k-with` is the only data serialized (explicit JSON props,
  script-safe escaping) — loader data, template scope and `ctx` are never included.
  Each island gets its own `<div data-kite-react>` mount node and a stable unique
  `identifierPrefix` (so `useId()` matches SSR/hydration), and Fine never mounts
  inside it. The page's `.islands.js` entry imports `defineReactIsland` /
  `bootReact` from `kiteframe/react/client`; add `clientBundle: true` to `start()`
  so the live server bundles entries importing TSX/bare React on demand (no build
  command), and `kiteframe export --base /site` bundles them automatically.
  Pages without a React island load no entry and no React bytes. Limits: no
  RSC/streaming/whole-page React, no `k-react` inside `k-hydrate`, JSON-only props.
  Runnable example: [examples/react-islands/](examples/react-islands/).

- **Theme plugins** (Phase 3): `themes/<name>/index.js` is a plugin module — css links
  injected into `<head>`, an outer layout, `k-include` partials, SSR magics, client runtime
  (magics + `$store` seed), and optional `head()`/`transform()` hooks:

  ```js
  // themes/dark/index.js
  export default {
    css: ['style.css'],                      // <link> into <head>
    layout: 'layout.html',                   // outer shell (defaults to layouts/default.html)
    partials: { nav: 'partials/nav.html' },  // used as <k-include name="nav" k-with="expr">
    magics: { $theme: () => ({ label: 'Dark', accent: '#9db4ff' }) }, // SSR expressions
    store: { theme: 'dark' },                // seeded onto the client $store
    runtime: 'runtime.js',                   // client module: registerMagic + Object.assign(store, …)
    head({ params, query }) { return '<meta name="theme-color" content="#101423">'; },
  };
  ```

  - `<k-include name="nav">` replaces the element with the partial (SSR); `k-with="expr"`
    evaluates to a child scope for it (props). Partials nest, with a depth guard.
  - CSS links, `head()`, the theme layout, and script order (theme `runtime.js` **before**
    the islands entry) are all handled by the router; `?theme=dark` switches per request.
  - Active-theme magic factories are re-bound per render, so SSR `$theme` always matches the
    request's theme (verified across mixed requests; default and dark demo themes ship in [app/themes/](app/themes/)).

- **Page metadata** `*.page.js`: `export default { layout: 'theme' | 'app' | false, stream: true, cache: 30 }` —
  keep the theme shell, use `layouts/default.html` instead, or render the bare fragment
  (e.g. `/embed` for HTMX-style partials); **stream** the page's content from a worker
  (shell sent first, `Transfer-Encoding: chunked`); or **cache** the rendered HTML for a
  TTL in seconds (cache is checked *before* loaders run, keyed by path + query + middleware
  ctx; `router.clearCache()` invalidates).

- **Deferred sections** `<div k-defer="name">`: the subtree renders in a **worker**
  (`WorkerPool`) off the main event loop and is spliced into the page. Uses the compiled
  path, so deferred sections can't contain islands/partials and their data must be
  structured-cloneable.

- **Middleware** `start({ middleware })` (or `createRouter({ middleware })`): runs before
  routing; returning a `Response` short-circuits, returning `toRoute` skips the remaining
  middleware, returning an object extends `ctx` (given to loaders/actions/`head()`). Entries
  may be `{ path, handler }` to scope them to a path prefix. The demo app logs each request
  through it. `ctx` carries anything you put there — attaching the database is idiomatic
  (and injectable): `async () => ({ db })` puts `db` in every `ctx`, cache keys degrade
  gracefully for non-JSON values.

- **Sessions + guards** ([framework/auth.js](framework/auth.js)): stateless signed-cookie
  sessions, zero dependencies. `createRouter({ auth: { secret, getUser, … } })` parses the
  cookie **before** middleware runs and exposes `ctx.session` / `ctx.user` everywhere
  (middleware, loaders, actions, theme `head()`), then enforces page metadata —
  `*.page.js` with 303 redirects before any loader or action executes:

  ```js
  // pages/login.action.js — begin a session in an action, PRG handles the rest
  import { beginSession } from '../../framework/auth.js';
  import { safeRedirect } from '../../framework/security.js';
  export const action = async ({ form, request }) => {
    const user = await authenticate(form.get('email'), form.get('password')); // Bun.password
    if (!user) return '/login?error=1';
    const { header } = beginSession(user, { secret: Bun.env.SESSION_SECRET }); // user fields (role…) ride along, signed
    return new Response(null, { status: 303, headers: { location: safeRedirect(form.get('next')), 'set-cookie': header } });
  };
  // …and logout: beginSession's sibling endSession() clears the cookie.
  ```

  Tokens are HMAC-SHA256 signed (constant-time verify, expiry checked); revocation is by
  TTL or an app-level deny-list. Sessions key into the page cache via `ctx`, so cached
  pages stay per-user. `{next}` in `loginPath` (default `/login?next=<url>`) customizes the
  bounce-back location; `homePath` receives role/guest redirects.

  **Bring your own auth** (Better Auth, Lucia, …): drop the built-in cookies entirely —
  `auth: {}` with **no secret** skips cookie parsing, and guards just work off whatever
  your middleware puts in ctx. The standard recipe:

  ```js
  // better-auth: auth.instance — mount its handler + read its sessions
  netAuthMiddleware: [
    { path: '/api/auth', handler: (req) => auth.handler(req) },   // its HTTP routes (sign-in, callbacks…)
    async (req) => {
      const { session, user } = await auth.api.getSession({ headers: req.headers }) ?? {};
      return session ? { session, user } : undefined;             // → ctx.session / ctx.user
    },
  ],
  ```

  Page metadata (`auth: true`, `auth: ['admin']`, `guest: true`), loaders and actions then
  key off the *foreign* session/user exactly like the built-in ones. CSRF stays sound:
  tokens bind to the foreign session object when no built-in cookie exists (never a
  site-wide constant), so `csrf: { secret }` works across both providers.

  Guard forms (`auth:` in `*.page.js`) cover authorization too — `true` (any session),
  `['admin']` (role list), `'todos:write'` / `{ permission: '…' }` / `{ any: […] }` /
  `{ all: […] }` (user permissions — exactly what Better Auth's `admin`/`permissions`
  plugins provide), or a predicate `({ session, user }) => boolean` for anything bespoke.
  Fine-grained, per-row authorization stays in loaders/actions on `ctx.user`.

- **Router plugins** — reusable seams like the above, packaged. A plugin is a module
  exporting an object (or a factory returning one):

  ```js
  export default {
    name: 'request-logger',          // defaults to the filename
    middleware: async (req, info) => { … },   // runs before your middleware; may return { … } → ctx
    options: { security: { headers: { … } } }, // router option defaults
  };
  ```

  Discovery mirrors themes-as-plugins: every `plugins/*.js` at the app root loads
  automatically (sorted by filename; `_name.js` files are disabled), then explicit
  `createRouter({ plugins: [...] })` entries. Ordering is deterministic — middleware runs
  **file plugins → explicit plugins → your middleware**, options compose in the same
  direction (later wins; `auth`/`csrf`/`security.headers` deep-merge so plugins can each
  contribute a piece of config without clobbering each other). A plugin may also declare a
  **`respond(res, info)` hook** — the after-render half of the template hooks themes get —
  to post-process responses (merge headers via a returned object, replace via a returned
  `Response`); `info` carries method/pathname/status/headers/requestHeaders/`ctx` for
  correlation. Ships with two auth plugins:
  the **built-in stack packaged** (`kite-auth`) and a **Better Auth adapter** — both
  collapse into one line:

  ```js
  import { kiteAuth, requireAuth, requireRole } from 'kiteframe/framework/plugins/kite-auth';
  import { betterAuth } from 'kiteframe/framework/plugins/better-auth';

  // ours: signed-cookie sessions + guards + CSRF in one plugin
  start({ plugins: [kiteAuth({ secret: Bun.env.SESSION_SECRET, getUser })], security: {} });
  // or theirs: mounts /api/auth/* AND settles ctx.session / ctx.user per request
  start({ plugins: [betterAuth(authInstance)] });

  // path-scoped guards without page metadata:
  middleware: [{ path: '/admin', handler: requireRole(['admin']) }],   // or requireAuth()
  ```

  The adapter is written against Better Auth's contract (`auth.handler` +
  `auth.api.getSession`) — zero dependencies, pass any version's instance.

  Shipped respond-hook plugins: `etag()` (content hash + `If-None-Match` → 304, skipping
  streamed/no-store responses) and `requestId()` (one ID per request, ctx → response
  header). Both power the demo app's `app/plugins/`.

- **Database plugins**. Declare one portable `models`/`fields`/`indexes`
  schema, keep connection settings separate, call `initialize(schema)`, then
  register `database(adapter)` with `start()`. Loaders and actions share the
  native client on `ctx.db`, and `server.stop()` or `router.close()` closes
  the registered adapter. **SQLite** (`framework/database/sqlite.js`) is
  synchronous on Bun SQLite and adopts the demo's `app/data.db`.
  **PostgreSQL** (`framework/database/postgres.js`) uses Bun's built-in
  `SQL` client, maps tables/constraints/indexes inside a configured schema,
  inspects status in a read-only transaction, and runs explicit migrations
  under a database/schema advisory lock with atomic tracking and target
  verification. **MongoDB** (`framework/database/mongo.js`) is opt-in with
  zero framework dependencies: pass a connected caller-owned `MongoClient`,
  get a scoped native `Db` as `ctx.db`; compatible models map to collection
  validators and indexes, unsupported defaults/null-unique semantics are
  rejected before writes, status is read-only, and explicit idempotent native
  migration steps use a lease lock plus clear incomplete-migration recovery
  (MongoDB DDL has no rollback). Keep database setup in your server entry
  point. The [database guide](docs/pages/plugins.html#database) covers the
  schema contract, native mappings, ownership/shutdown, compatibility limits
  and migration behavior.

- **Search plugin (opt-in; Meilisearch, Typesense, Elasticsearch)**.
  `search(adapter)` from `kiteframe/framework/plugins/search` attaches a
  server-only adapter's public methods as non-enumerable `ctx.search` for
  loaders and actions, outside page cache keys, without exposing credentials or
  engine config. `openMeilisearch({ host, index, searchKey?, indexKey?, apiKey? })`
  from `kiteframe/framework/search/meilisearch`,
  `openTypesense({ host, collection, searchKey?, indexKey?, apiKey?, queryBy? })`
  from `kiteframe/framework/search/typesense`, and
  `openElasticsearch({ host, index, searchKey?, indexKey?, apiKey?, searchFields?, refresh?, numberOfShards?, numberOfReplicas? })`
  from `kiteframe/framework/search/elasticsearch` all use Bun fetch (zero npm
  dependencies), reuse the shared contract validation, expose explicit
  `setup`/`index`/`delete`/`listIds`/`query` round trips, and keep native
  schema/mapping settings and credentials inside the adapter. Meilisearch waits
  for its tasks; Typesense checks every JSONL import row even on HTTP 200;
  Elasticsearch checks every bulk item even on HTTP 200 and waits for search
  visibility (`refresh=wait_for` by default). Incompatible pre-existing
  collection/index schemas reject setup without modifying data. The docs
  demonstrate opt-in search at `/search` and select the provider with
  server-side `DOCS_SEARCH_PROVIDER=meilisearch|typesense|elasticsearch` (a
  single configured `*_URL` is inferred; existing `MEILISEARCH_*` settings
  remain backwards compatible). Runtime reads only the search-scoped key, the
  indexing command reads only the indexing key, and static export/static docs
  stay independent of services and credentials with `/search` rendering its
  unconfigured state. The [search guide](docs/pages/plugins.html#search) covers
  startup, indexing, scoped keys/privileges, limits and setup per engine.

- **Production template caching**: `start()` reuses template files, parsed trees,
  and layout lookups while each request still runs its loader and evaluates its
  directives. Use `start({ dev: true })` for live HTML edits. Direct router callers
  can enable caching with `createRouter({ root, cacheTemplates: true })`.

- **Dev mode + tooling**: `start({ dev: true })` (or `bun run app:dev`) injects an
  EventSource-based reload listener into HTML, watches pages/layouts/themes/components/
  lib/plugins and broadcasts on change, and renders a styled **error overlay** (stack
  included) for 500s — all local to the server, nothing shipped to prod. `kiteframe routes`
  prints the route table: loader/action/islands flags plus page metadata (layout, stream,
  cache, auth/guest guards). Type declarations for the public contracts (loaders, actions,
  page meta, theme/router plugins, auth/csrf/security helpers) live in `types/index.d.ts` (`@types` not required).

- **WebSockets** ([framework/ws.js](framework/ws.js)): `start({ websocket })` wires Bun's
  native WebSocket handlers — `{ path?, identify?, open, message, close, drain? }`; the
  `identify(req)` result becomes `ws.data` on upgrade. A tiny `hub()` pub/sub tags sockets
  with an identity and routes `sendTo(id, …)`/`broadcast(…)` (dead sockets are dropped on
  failed sends). The demo's /todos is **live multi-device**: a `live-todos` island opens
  `/live`, actions push the user's fresh rows via the hub in `ctx`, and the fine runtime
  re-renders the list without navigation — verified in two browsers + a socket.*

  ```js
  const live = hub();
  start({
    middleware: [async () => ({ hub: live })],            // actions read ctx.hub
    websocket: {
      path: '/live',
      identify: (req) => ({ userId: verify(getCookie(req), SECRET)?.sub }),
      open(ws) { live.add(ws, ws.data?.userId); },
      close(ws) { live.remove(ws); },
    },
  });
  // in an action, after mutating:
  ctx.hub?.sendTo(ctx.user.id, { type: 'todos', todos: todosFor(ctx.user.id) });
  ```

  Republication is per identity, so different users' sockets never see each other's rows
  (asserted by a leak test).

- **Static export** ([framework/export.js](framework/export.js)): `kiteframe export` renders
  every eligible route through the SAME router pipeline (themes, components, island
  payloads, page cache) into plain HTML, copies assets and bundles the client
  modules with a shared Fine runtime (and app-installed React for entries that import
  `kiteframe/react/client`). `--base /site` rewrites absolute HTML URLs
  for subpath hosting; dynamic segments enumerate from `*.page.js`: `export default
  { export: ['a', 'b'] }`. Honest boundaries: pages with `auth`/`guest` guards or actions
  are SKIPPED with a reason (they need a live session/server), and loaders run with an
  empty ctx — the anonymous truth. The exported directory serves from any static host
  (verified with a framework-free file server).

- **Action failures** ([framework/actions.js](framework/actions.js)): actions return a
  redirect location or a `Response`; for validation, `fail(status, data)` re-renders the
  route's page IN PLACE — loader data first, then your `errors`/`values` merged on top,
  at the status you choose, with the page cache skipped (the action just changed things).

  ```js
  import { fail } from 'kiteframe/framework/actions';
  export const action = ({ form }) => {
    if (!form.get('title')?.trim()) {
      return fail(422, { errors: { title: 'required' }, values: { title: form.get('title') } });
    }
    return '/todos';
  };
  ```

  The demo's login page uses it: wrong password → 422, error shown, entered email kept.
  `compression: true` on `start()` appends the [compress](framework/plugins/compress.js)
  respond plugin — Bun.serve itself has no gzip option, so Kiteframe ships its own
  (`Bun.gzipSync`, size floor, `Vary: Accept-Encoding`, never compresses streams or below
  the floor, etags keep hashing the identity body because compression runs last). The
  `etag()` plugin sends `Cache-Control: must-revalidate` so 200/304 validation flows stay
  honest. [scripts/pack-check.mjs](scripts/pack-check.mjs) is the packaging gate: pack the
  tarball, install it into a bare-specifier scaffold, run its tests, boot it.

- **i18n**: `createRouter({ i18n: { locales, defaultLocale, messages } })` — locale from
  the URL prefix (`/de/todos`), visible as `locale` in middleware ctx, loader/action args
  and page data alongside `i18n.messages` for templates (`k-text="i18n.messages.title"`).
  Cache keys separate locales; static export emits the default locale unprefixed plus every
  other locale under its prefix.

- **Store seams for horizontal scale**: `rateLimit({ store })` and
  `createRouter({ cacheStore })` swap the in-memory backends for shared async `{ get, set }`
  stores — several instances share one throttle budget and one page cache (counts are
  best-effort, right for throttling, not for exact accounting). Defaults remain per-process.

- **Documentation site**: `docs/` IS a
  Kiteframe app — themes, partials, loaders, nested layouts, export — shipped via
  <code>bun run docs:build</code> as static HTML with zero server behind it. A full manual:
  guide pages (getting started, concepts incl. islands→server, directives reference,
  themes, components, auth &amp; security, plugins, realtime &amp; export, configuration
  reference, benchmarks) plus an <strong>API reference</strong> with a sidebar — every
  engine module (<code>src/*</code>), the <code>fine</code> client runtime, and each
  framework module, all under <code>/api/*</code>. The dogfooding test asserts every page
  renders cleanly and nothing is skipped at export.

  The demo's login page uses it: wrong password → 422, error shown, entered email kept.
  `compression: true` on `start()` appends the [compress](framework/plugins/compress.js)
  respond plugin — Bun.serve itself has no gzip option, so Kiteframe ships its own
  (`Bun.gzipSync`, size floor, `Vary: Accept-Encoding`, never compresses streams or below
  the floor, etags keep hashing the identity body because compression runs last). The
  `etag()` plugin sends `Cache-Control: must-revalidate` so 200/304 validation flows stay
  honest. [scripts/pack-check.mjs](scripts/pack-check.mjs) is the packaging gate: pack the
  tarball, install it into a bare-specifier scaffold, run its tests, boot it.

- **CSRF protection** ([framework/csrf.js](framework/csrf.js)): `createRouter({ csrf: {} })`
  (secret defaults to `auth.secret`). Tokens are *derived synchronizer tokens* —
  `HMAC(secret|csrf, <raw session cookie>)` — stateless, of course cache-safe (they key to
  the same session that keys the cache), and they rotate with every new session. Every page
  gets `csrfToken` injected into its data, so forms are one line:

  ```html
  <form method="post" action="/todos/add">
    <input type="hidden" name="_csrf" k-bind:value="csrfToken">
    …
  </form>
  ```

  The router 403s any POST to an action whose token (form field `_csrf` or `x-kite-csrf`
  header) doesn't match the live session — before the action runs — and anonymous POSTs
  pass (a CSRF attack needs the victim's session to be worth exploiting; gate anonymous
  mutations behind `auth` if they matter).

- **Security hardening** ([framework/security.js](framework/security.js)): three small,
  zero-dependency pieces —
  - **Response headers** `createRouter({ security: { headers } })`: sensible defaults
    (`X-Content-Type-Options: nosniff`, `X-Frame-Options: DENY`, `Referrer-Policy:
    strict-origin-when-cross-origin`) applied to every rendered page and 404; extend them
    globally or set `headers` in `*.page.js` to override per page (e.g. a strict CSP for a
    payment page). HSTS/CSP/COOP/Permissions-Policy are deliberately opt-in. Existing
    response headers (location, cache-control, set-cookie) always win.
  - **Rate limiting** `rateLimit({ windowMs, max, key })` — fixed-window, in-memory, use it
    as path-scoped middleware: `{ path: '/login', handler: rateLimit({ max: 5 }) }` for
    brute-force/lockout protection (per-process; one Bun server per process or plug a
    shared store later). `retry-after` included; `now` injectable for tests.
  - **Open-redirect protection** `safeRedirect(next, fallback)` — for the login `next`
    parameter and any user-influenced location: rejects absolute URLs, `//`-relative,
    legacy `\` tricks and CR/LF injection, keeps same-origin paths.

  HTTPS note: set `secure: true` on `beginSession(…)` for `Secure`-only cookies behind
  TLS; HSTS is a one-line `security.headers` addition once you're on HTTPS.

- **Component library**: `components/<name>/index.js` packages a reusable partial (+ optional
  client island) with its own styles and a typed-prop schema; a theme pulls the components it
  wants in with `components: ['card', 'button']`. Everything is ordinary HTML — no shadow DOM,
  no custom elements:

  ```js
  // components/button/index.js
  export default {
    partial: 'button.html',                              // <k-include name="button">
    element: true,                                       // ALSO register <k-button>
    island: { name: 'k-button', file: 'island.js' },     // client defineFine() module
    css: 'button.css',                                   // string or array → <link>s
    props: { label: 'string', kind: ['primary', 'ghost'], 'size?': 'number' },
  };
  ```

  - Partial templates are served through `k-include` with their own prop scope: pages render
    them as `<k-include name="card" k-with="{ title, body }">`. Partials nest.
  - **Custom element form**: `element: true` also registers a tag (`<k-card>`, or
    `element: 'k-btn'` for a custom name) that renders the same partial — still plain
    server-rendered HTML, no shadow DOM or client registration. Attribute values are string
    props; wrap a value in `{expr}` (or use `k-bind:name`) to evaluate, pass a whole object
    with `k-with="item"`, and bare attributes coerce to `true` for boolean-typed props.
    Child content renders in the page scope and arrives as the `children` prop — put
    `k-html="children"` in the partial for a slot, or `k-slot="children"` where the
    content must be inserted as siblings (e.g. table sections beside a `<caption>`).
  - `k-with` props are **type-checked** against `props` (string/number/boolean/object/array/
    function/`'any'`, enum lists, `key?` = optional) — on both the `k-include` and the
    element form. Mismatches are dev-time warnings, never render failures.
  - Component css is added to the theme's `<head>` links. If the page uses an island whose
    name matches a component (`k-hydrate="k-button"`), the component's island module is
    injected **between** the theme runtime and the page entry, so its `defineFine()`
    registration exists before `bootFine()` runs.
  - Even the `element` form is **not** a Web Component: `<k-card>` is ordinary markup the
    server resolves into the partial before the HTML leaves the router — no shadow DOM,
    no `customElements.define`, no client-side cost.

```bash
bun run app    # → http://localhost:3005  — demo accounts: ada@kite.dev (admin) / bob@kite.dev, password "kite123"
```

Verified: routing + params + loaders, nested layouts (3 layers), actions with 303 redirects,
loader-`null` → 404 page, hydration islands (client-side, zero network), theme plugins
(css/layout/partials/SSR magics/client runtime + `?theme=` switching), per-page layout
overrides, `k-defer` worker sections, middleware (short-circuit / `toRoute` / path-scoped /
`ctx` extension), streamed pages (chunked, worker-rendered), TTL page caching, the
component library (partials + islands + css + typed props, `<k-include>` and `<k-card>`
element forms, theme-registered), sessions + page-level auth guards (signed cookies,
`auth`/`guest` metadata, 303 guards before loaders/actions, plus bring-your-own auth),
CSRF tokens (session-bound derived synchronizers for all actions, field + header, 403
before actions run), security hardening (response headers, rate limiting, safe
redirects), and router plugins (middleware + option-default seams; first shipped plugin:
Better Auth). The demo app ([app/](app/)) runs the complete stack end-to-end: bun:sqlite
users + per-user todos (`data.db`, auto-seeded), login/logout with `Bun.password`,
page-metadata guards, CSRF on every form, login rate limiting, and hardening headers.
Packaged as `kiteframe` (exports map + bin) with a zero-dependency CLI scaffolder
(`kiteframe new my-app`), a full-stack bench (`bun run bench:kit`), dev mode with
auto-reload + error overlay, respond-hook plugins (ETags, request IDs), type
declarations — see [types/](types/) — live WebSocket sync (per-user hub, /todos
islands re-rendering across devices), static export (`kiteframe export`), in-place
action failures (`fail()`), gzip + honest cache-control, and a packaging gate
([scripts/pack-check.mjs](scripts/pack-check.mjs)) proving the packed tarball installs
and boots.

## How it works

```
                 ┌─ compiled (default): compile once → JS render fn → call(data) → HTML
template ─▶ parse ┤
                 └─ tree: clone cached tree → patch k-* → serialize → HTML
```

Both paths share one parser ([src/parser.js](src/parser.js)) — a hand-written HTML
tokenizer handling quoted/unquoted/boolean attributes, void elements, self-closing tags,
raw-text elements (`<script>`, `<style>`), comments, doctypes and entities — and one set
of directive semantics. `test/compiled.test.js` differentially verifies that the two
paths produce identical output.

**Compiled path (default)** — [src/compiler.js](src/compiler.js) takes lit-html's
"compile once, evaluate the holes" idea to its conclusion for SSR. The template is
parsed once and emitted as a JavaScript function: static markup becomes string
literals, each directive becomes inline code (`k-if` → `if`, `k-for` → `for..of`,
`k-data` → a new scope, `k-text`/`k-bind`/… → helper calls), and expressions are
interned into a table of precompiled sandboxed functions. Render time is just: call
the holes, push strings, join — no tree walk, no cloning, no serialization pass. One
sandbox Proxy is created per scope and shared by all its expressions. Compiled
functions are cached by template content (LRU, 128 entries); a cold compile of a
1,000-row template costs ~0.9 ms, paid once.

**Tree path** — [src/directives.js](src/directives.js) clones the cached parsed tree
(`cloneNode`, a shape-specialized deep clone — the server-side analogue of lit's native
`importNode`), then walks it depth-first with a **scope chain**, evaluating and applying
each directive and consuming its attribute. Per-element order:
`k-data → k-for → k-if → k-slot or k-text/k-html → k-bind:* → k-show → k-class`, then recurse.
The serializer ([src/serializer.js](src/serializer.js)) escapes text/attribute values
and strips any leftover `k-*` attributes. Kept as the correctness oracle
(`renderTree`) and for tree introspection.

Expressions ([src/evaluator.js](src/evaluator.js)) run inside `with (sandbox)` against a
Proxy-backed scope chain. Nested `k-data` scopes inherit from their parents (prototype
chain), with `$parent` available for disambiguation. A small whitelist of globals
(`Math`, `JSON`, `Date`, …) is exposed; `process`, `require`, `globalThis` etc. resolve
to `undefined`.

## Directive reference

| Directive | Example | Behavior |
|---|---|---|
| `k-data` | `k-data="{ count: 0, user: { name: 'Ada' } }"` | Evaluates an object expression and opens a data scope for the element and its descendants. Scopes nest and inherit. |
| `k-text` | `k-text="`Hi ${user.name}`"` | Replaces the element's children with the expression result, **HTML-escaped**. `null`/`undefined` → empty string. |
| `k-if` | `k-if="user.isAdmin"` | Renders the element (and subtree) only when truthy; otherwise it is removed from the output entirely. |
| `k-for` | `k-for="item in items"` · `k-for="(item, i) in items"` · `k-for="(value, key) in obj"` | Clones the element once per item. Arrays give an index, objects give keys. Each clone gets its own item scope. |
| `k-bind:attr` | `k-bind:href="url"` · `k-bind:checked="done"` | Sets any attribute from an expression. `false`/`null`/`undefined` removes it; `true` renders a boolean attribute. |
| `k-show` | `k-show="isVisible"` | When falsy, merges `display: none` into the element's `style` (element stays in the DOM). |
| `k-class` | `k-class="{ active: isActive, done: item.done }"` | Merges truthy keys into the existing `class` list. |
| `k-html` | `k-html="trustedMarkup"` | Replaces children with parsed **raw HTML** (the fragment is itself patched for directives). Never use with untrusted input. |
| `k-slot` | `k-slot="trustedMarkup"` | Replaces the element with parsed **raw HTML** during server rendering. Same trust rules as `k-html`; lets a partial put caller content next to component markup, e.g. `<thead>`/`<tbody>` beside a `<caption>`. |
| `k-on:event` | `k-on:click="save($event)"` | Preserved as `data-k-on-event` (the expression is **not** evaluated on the server). After hydration the client runtime binds it as a delegated listener. Inert without client JS. |
| `k-model` | `k-model="query"` · `k-model.number.trim="age"` | **Two-way binding** for `<input>` / `<textarea>` / `<select>` (single + multiple). Server renders the current value and preserves `data-k-model`; the client writes user input back into reactive state. Modifiers: `.number`, `.trim`, `.lazy`. |
| `k-ref` | `k-ref="field"` | Registers the element on the component as `$refs.field` (fine runtime). Stripped from SSR output. |

Directives compose naturally:

```html
<ul k-data="{ todos }">
  <li k-for="todo in todos" k-if="!todo.archived" k-class="{ done: todo.done }">
    <input type="checkbox" k-bind:checked="todo.done">
    <span k-text="todo.title"></span>
  </li>
</ul>
```

## Client hydration

The whole engine (parser, evaluator, compiler, patcher) is **browser-compatible** — no
Node APIs — so the client runs the *same* renderer as the server. That makes hydration
straightforward and flicker-free:

1. **Server** — `hydrateRegion(name, template, data)` ([src/hydrate.js](src/hydrate.js))
   emits the SSR markup **plus** a `<script type="application/json">` payload carrying the
   original template and initial state (with `<` escaped so it can't break out of the tag).
2. **Client** — [public/fine.js](public/fine.js) reads the payload, wraps the state in a
   dependency-tracking reactive `Proxy`, and mounts the component into DOM **parts**. The
   first client paint is visually identical to the SSR markup (formatting whitespace is
   normalized), so nothing visibly changes.
3. **Reactivity** — a write re-runs **only the effects that read that property**: leaf
   parts update their text node / attribute directly, and `k-if`/`k-for` are block effects
   reconciled with minimal keyed moves. No whole-template re-render, no innerHTML swaps —
   so focus, caret, drag state and node identity survive. Events use **delegation** on the
   component root, so listeners need no re-binding.

### Hydration modes

By default the client **re-renders** the region from the payload: SSR paints first, then
the runtime clears and rebuilds an identical DOM in the same synchronous task, so there's
no visible flicker (the browser never paints the empty state).

Pass `{ hydrate: 'markers' }` to `hydrateRegion(...)` (or open `/board?hydrate=markers`)
to emit comment markers around `k-if`/`k-for` blocks + per-item keys, and have the client
**adopt the existing SSR DOM in place**:

- Elements, text and attributes are reused → focus, scroll, media and expando state
  survive the handoff (verified: a pre-hydration focused input stays focused and marked
  nodes are the same objects).
- The markers become the block anchors for later updates.
- If the markup doesn't match the template (missing/extra markers), hydration **falls
  back to a normal re-render** and logs a warning.
- Marker mode normalizes formatting whitespace and adds invisible comment nodes to the DOM.
- Marker SSR runs through the **compiled renderer** too (`renderMarkers`); the tree-path
  marker implementation is kept as a differential reference so the two are verified equal.

Use it when preserving pre-hydration DOM state matters; keep the default for simplicity.

```js
// public/board.js
import { defineFine, bootFine } from '/fine.js';
defineFine('board', {
  init(state) {                 // state is the reactive proxy
    return {
      drop(event) {
        const id = Number(event.target.closest('[data-item]').dataset.item);
        // ...mutate state.items → one batched update
      },
    };
  },
});
bootFine();
```

**Handler scope contract:** `k-on` expressions evaluate against the component root scope
plus `$event`, `$el`, and — inside `k-for` — the **live item scope**, so handlers can
reference loop variables directly: `k-on:click="remove(item.id)"` or
`k-on:click="pick(n, i)"`. Because it's the actual reactive scope, per-item writes like
`item.done = !item.done` are reactive too.

### Two-way binding (`k-model`)

`k-model="expr"` is sugar for `k-bind:value` **plus** the matching write-back listener
(`input` for text/number/range, `change` for checkbox/radio/select). On an event the
runtime evaluates `expr = $value` against reactive state, triggering a batched update so
every bound part updates. Supported controls: text-like inputs, textarea, checkbox,
radio, and `<select>` (single or `multiple`, which binds an array). Two mechanisms make
write-back work:

- The evaluator sandbox has a **`set` trap** that forwards assignments down the scope
  chain to whichever object owns the key — so writes reach the reactive state, not a
  shadow scope property (and never `Object.prototype`).
- The **root scope delegates to the state object** without copying its keys, so a write
  like `query = $value` lands on the reactive proxy. Nested lvalues (`user.name`,
  `items[i].title`) work because they resolve to reactive objects directly.

**Modifiers** (combinable, e.g. `k-model.number.trim`): `.trim` trims string input,
`.number` casts via `parseFloat` (keeps the original on `NaN`), `.lazy` switches text
controls from `input` to `change`. They're preserved as `data-k-model-mods` and applied
on write-back.

Because updates are reconciled (not innerHTML swaps), the control node is preserved
mid-typing — **focus and caret survive naturally**. Verified in headless Chrome: typing
filters the board live, a `<select>` filters by tag, and `.number.trim` yields a number,
all with zero network calls.

*Limitations:* assigning a brand-new key creates it scope-local rather than on state —
declare such keys in `k-data` or the initial data.

### List reconciliation

`k-for` blocks are matched by key (`k-bind:data-key="item.id"`) and positioned with a
backwards pass that moves only blocks not already immediately before their successor —
a single-item move costs **1** DOM move and reversing N items costs **N−1**. Reused blocks
keep their live effects; inner parts update independently. Form properties
(`value`/`checked`/`selected`) are assigned as properties, skipping the active control's
value so an in-progress edit is never disturbed.

Verified in headless Chrome: a DOM expando marker survives a drag-reorder (nodes moved,
not rebuilt); reversing a 5-item list performs 4 moves with 0 creates; a single move
performs 1.

**Drag-and-drop note:** transient drag feedback (`.dragging` / `.over` classes) is applied
directly to the DOM and kept out of reactive state, so mid-drag re-renders never destroy
the dragged node (which would cancel HTML5 drag). Only the final `drop` commits a reorder
to state. Verified in headless Chrome: repeated drags reorder with **zero network calls**.

### Fine-grained reactivity (dirty expressions only)

[public/fine.js](public/fine.js) is the client runtime: the template mounts **once** into
parts, and only dirty expressions re-evaluate on a state change:

- **Dependency tracking:** state is a reactive `Proxy` whose `get` trap records reads
  against the currently-running *effect*. Expressions run through the same evaluator
  against a scope chain that bottoms out at this Proxy, so dependencies are collected
  automatically — no manual annotation.
- **Parts:** the template is mounted **once** into DOM parts. Leaf directives
  (`k-text`/`k-bind`/`k-show`/`k-class`/`k-html`/`k-model`) become effects that update a
  single text node / attribute. `k-if`/`k-for` become block effects anchored by comment
  nodes; keyed blocks reconcile with LIS and keep their live inner effects.
- **Scheduler:** a write triggers only the effects that read that property; they're
  batched into one microtask flush. Array mutations notify `length`/iteration dependents
  (index writes auto-extend `length`, which would otherwise hide the change).
- **Live handler scopes:** `k-on` handlers resolve the *actual* reactive item scope (not a
  JSON snapshot), so per-item reactive writes like `item.done = !item.done` work directly.
- **`k-data` write-through:** a `k-data` scope is a persistent reactive holder. Keys that
  *pass through* an existing scope value (`{ user }`) stay delegated — live and
  write-through to state — while literal/transformed values (`{ count: 0 }`,
  `{ items: [...items] }`) become **local reactive state initialized once**. So
  `k-model="count"` inside `k-data="{ count: 0 }"` updates every part that reads `count`
  (verified: a sibling `k-text="count"` follows typed input). Derived values are just
  inline expressions (`k-text="todos.filter(t => !t.done).length"`), which re-evaluate
  only when dirty.

This runtime backs `bootFine()` and the compatibility `Kite.*` global (mount/boot/define).

Verified in headless Chrome:
- Two independent `k-text` parts: changing one state key re-evaluates **exactly 1**
  expression, not the whole template.
- Reversing a 5-item keyed list: **6** evals (list + 5 keys), **0** title re-evals,
  4 moves, 0 creates, nodes reused.
- Board filter keystroke: **6** evals (the `k-if` conditions + model value), **not** the
  per-card title/tag parts.

### `$` magics

Every expression evaluated inside a hydrated component (fine runtime) can use `$` magics —
built-in or user-registered. They're injected as a lazy, non-enumerable layer over the
scope, so they cost nothing unless referenced.

| Magic | Value |
|---|---|
| `$el` | the current element |
| `$event` | the current event (in `k-on` handlers) |
| `$root` | the component root element |
| `$data` | the component's reactive state |
| `$refs` | elements registered with `k-ref="name"` |
| `$id` | per-component id |
| `$store` | shared reactive app store (cross-component) |
| `$nextTick` | `() => Promise` resolved after the next flushed update |
| `$dispatch` | `(name, detail)` → dispatches a bubbling `CustomEvent` |
| `$watch` | `(expr, cb)` → calls `cb(value, old)` when a tracked expression changes |
| `$parent` | parent scope (from the scope chain, not the magic layer) |

**Custom magics** — one line, with access to `(ctx, extra)`:

```js
KiteFine.magic('format', (ctx, extra) => (n) => n.toLocaleString());
KiteFine.magic('now', () => Date.now());
```

```html
<p k-text="$format(price)"></p>   <time k-text="$now()"></time>
```

Magics are also imported from the engine for registration outside the browser runtime:
`import { registerMagic, listMagics, unregisterMagic } from './src/magics.js'`.
Unknown `$names` log a one-time warning instead of failing silently.

**Where magics apply:**

- **Client runtime** — all expressions (`k-text`, `k-bind`, `k-if`, `k-for`, `k-on`,
  `k-model`), including `$refs` and `$watch`.
- **SSR string rendering** — plain scope + `$parent` (no DOM magics).

## Programmatic API

```js
import {
  render, renderTree, compile, parse, patch, serialize,
  createScope, evaluate, cloneNode, clearTemplateCache,
} from './src/index.js';

render(template, data);              // compiled path (default) → HTML string
const fn = compile(template);        // cached (data) => HTML string
fn(data);                            // reuse across renders
renderToSink(template, data, sink);  // push HTML chunks into sink.push(chunk)
renderTree(template, data);          // tree patcher path (correctness oracle)
const tree = parse('<p k-text="x"></p>');   // HTML → node tree (uncached)
tree.children = patch(tree.children, createScope({ x: 42 })); // mutate tree
serialize(tree);                     // tree → HTML string
cloneNode(tree);                     // fast deep clone of a parse tree
clearTemplateCache();                // drop cached templates + compiled functions
```

Hydration helpers ([src/hydrate.js](src/hydrate.js)):

```js
import { hydrateRegion, renderWithMarkers } from './src/hydrate.js';

hydrateRegion('board', template, data);                    // SSR + payload (re-render hydration)
hydrateRegion('board', template, data, { hydrate: 'markers' }); // SSR + markers (in-place hydration)
renderWithMarkers(template, data);                         // marker SSR string
```

## Project layout

```
kite-ssr/
├── src/
│   ├── parser.js       HTML tokenizer → node tree (+ cloneNode)
│   ├── evaluator.js    scope chains + cached, sandboxed expression evaluation
│   ├── compiler.js     template → JS render function (default path)
│   ├── directives.js   the k-* tree patcher (oracle path)
│   ├── serializer.js   tree → escaped HTML (strips k-* attributes)
│   ├── hydrate.js      SSR region + JSON payload for client hydration
│   ├── magics.js       $ magic registry (built-in + custom)
│   ├── worker-pool.js  worker pool for off-main-thread rendering
│   ├── render-worker.js worker entry: renders + streams chunks
│   ├── index.js        public API: render / compile / renderTree / renderToSink
│   └── server.js       demo server (Bun.serve) + /api/render + /heavy
├── templates/          index.html, todos.html, board.html + board-component.html
├── framework/          Kiteframe: router.js + server.js (file routes, layouts, auth, …)
│   ├── cli.js          `kiteframe new` scaffolder + `kiteframe routes` (zero-dependency)
│   ├── ws.js           WebSocket pub/sub hub (per-identity routing)
│   ├── export.js       static export (pages + assets → plain HTML)
│   ├── actions.js      fail() — in-place action failures for form validation
│   └── plugins/        router plugins: kite-auth.js, better-auth.js, etag.js, request-id.js,
│                       compress.js
├── types/              public-contract declarations (loaders, actions, meta, plugins, auth)
├── scripts/
│   └── pack-check.mjs  end-to-end packaging gate (pack → install → test → boot)
├── app/                Kiteframe demo app (pages/, layouts/, lib/, public/, plugins/, themes/)
├── docs/               the documentation site — itself a Kiteframe app (export → static)
├── public/
│   ├── style.css
│   ├── fine.js         client runtime: dependency tracking + parts + list reconcile
│   └── board.js        drag-and-drop component definition
├── bench/
│   ├── bench.js        compiled-vs-tree + HTTP latency benchmarks
│   ├── heavy.mjs       streaming + worker-thread heavy-page benchmark
│   └── kit.js          full-stack bench (router + auth + csrf + sqlite)
└── test/               parser, directive, differential, hydration, reactive, stream,
                        router/auth/csrf/security/plugins/cli tests
```

## Benchmarks

```bash
bun run bench    # engine micro-benchmarks + HTTP end-to-end latency
```

Measured on Bun 1.3.14 / Apple Silicon (loopback, keep-alive, indicative numbers),
compiled path (default):

| Workload | Mean | p99 | Throughput |
|---|---|---|---|
| `render()` — tiny (1 `k-text`) | 0.001 ms | 0.001 ms | ~1.6M ops/s |
| `render()` — card (~12 directives) | 0.006 ms | 0.011 ms | ~172k ops/s |
| `render()` — demo playground page | 0.036 ms | 0.050 ms | ~28k ops/s |
| `render()` — todos page (100 items) | 0.225 ms | 0.50 ms | ~4.4k ops/s |
| `render()` — 1,000-row table (6 directives/row) | 2.08 ms | 2.48 ms | ~481 ops/s |
| `render()` — 10,000-row table | 21.2 ms | 23.6 ms | ~47 ops/s |
| HTTP `GET /` (full page, sequential) | 0.156 ms | 0.77 ms | ~6.4k req/s |
| HTTP `GET /` (50 concurrent) | 2.85 ms | 5.8 ms | ~16.7k req/s |

Takeaways:

- Typical pages render in **tens of microseconds**; cost scales linearly with
  directive count (~2.1 µs per table row with 6 directives).
- **Compiled vs tree path:** ~2× on directive-heavy tables, ~2.4× on the playground,
  ~3.7× on the 100-item todos page; even static-only output is ~2.3× faster (no
  serialization walk). `bun run bench` prints both side by side.
- **Cumulative vs the first `structuredClone` implementation:** ~5× on tables,
  ~5.5× on the playground, ~10× on todos-100.
- Cold compile costs ~0.9 ms per 1,000-row template, amortized to zero by the LRU
  cache. Remaining render-time hot spots: sandboxed expression calls and the
  per-`k-for` entries allocation.
- Rendering is synchronous CPU work on the event loop, so heavy pages raise tail
  latency under concurrency. For large lists: paginate, cache rendered fragments,
  or move rendering to worker threads.

## Streaming & worker threads

For heavy pages, rendering moves **off the main event loop** and the HTML is
**streamed** to the client in chunks instead of one buffered string.

- The compiler emits a function that pushes chunks into an injectable **sink**. Normal
  `render()` uses an array and joins; `renderToSink(template, data, sink)` pushes into any
  `{ push(chunk) }` sink as the template evaluates.
- [src/render-worker.js](src/render-worker.js) runs in a worker thread, renders via
  `renderToSink`, and `postMessage`s buffered chunks (flushed every 16 KB) back to the
  parent — **pausing when the consumer can't keep up** (see backpressure below).
- [src/worker-pool.js](src/worker-pool.js) manages a small pool (default `min(4, cpus−1)`,
  override with `WORKERS=N`), queues jobs when busy, replaces dead workers, surfaces
  render errors, and runs credit-based flow control. The server pipes chunks straight to
  the response (`GET /heavy?rows=N`).

Because the CPU work happens in a worker, the main loop keeps serving other requests
while a heavy page renders; because output is streamed, the browser gets its first bytes
long before the full page is done.

`bun run bench:heavy` (50k-row table, ~4 MB) measured on Bun 1.3.14 / Apple Silicon:

| Metric | Main-thread (buffered) | Worker (streamed, backpressured) |
|---|---|---|
| Time to first byte | 74.1 ms | **29.3 ms** |
| Total time | 75.4 ms | 101.4 ms |
| Small `/todos` request fired *during* the heavy render | 69.6 ms | **17.2 ms** |

Total CPU time is similar (same work), but TTFB drops ~2.5× and — the real win — the main
loop stays responsive: a concurrent small request is ~4× faster under load.

### Backpressure-aware flow control

A slow client must never make the server buffer an unbounded page in memory. Flow control
uses a **credit window** shared between parent and worker via `SharedArrayBuffer` +
`Atomics`:

- Each flush spends one credit; the worker **blocks in `Atomics.wait`** when credits run
  out, so render time is paced to the consumer's read rate. In-flight data is bounded by
  `WINDOW` chunks (8 × 16 KB ≈ 128 KB), regardless of page size.
- The parent replenishes a credit when the consumer accepts a chunk. `onChunk` returns
  `true` (accepted) or a Promise that resolves on readiness — the server returns
  `res.write()`'s boolean, or a `drain`/`close` promise when the socket buffer is full.
  Client disconnects resolve any pending drain so a worker can never hang.
- For a fast client the window is replenished immediately, so flow control costs almost
  nothing (total render time unchanged in the benchmark below).

Verified three ways: a unit test with a deliberately slow consumer shows **in-flight
chunks ≤ WINDOW**; a fast consumer streams correct output; and an end-to-end slow HTTP
client (3 ms between reads, 20 000 rows) receives the **complete** page with no deadlock
or truncation.

## Safety notes

- `k-text` and attribute bindings are **escaped by default** — data can't inject markup.
- `k-html` and `k-slot` are the explicit escape hatches for raw HTML; only feed them trusted content.
- The expression sandbox is a convenience for **developer-authored templates**. It is not a
  security boundary against hostile template authors (they control the expressions themselves).
  Don't accept templates from untrusted users.

## Ideas for extending

- Template partials / layout inheritance (`k-include`)
- HTTP/2 server push / early hints for the streamed shell
