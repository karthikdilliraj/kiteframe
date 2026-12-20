// Opt-in React islands adapter for Kiteframe.
//
//   // plugins/react.js (auto-discovered by the router and static export)
//   import { reactIslands } from 'kiteframe/react';
//   import { Counter } from '../components/Counter.tsx';
//   export default reactIslands({ components: { Counter } });
//
//   // pages/index.html
//   <div k-react="Counter" k-with="{ initial }"></div>
//   <div k-react="Counter" k-react-client k-with="{ initial: 10 }"></div>
//
// React and react-dom are app dependencies, never framework dependencies.
// They are resolved from the app root and imported lazily on the first render
// that needs the adapter, so pages/apps that don't use React stay React-free.
//
// Props are the explicit JSON object from k-with — never the template scope,
// loader result or request context. The same normalized props are used for
// renderToString and the client payload, and each instance gets a stable,
// unique identifierPrefix so React.useId() matches across SSR and hydration.

import path from 'node:path';
import { createRequire } from 'node:module';
import { pathToFileURL } from 'node:url';
import { escapeAttr } from '../src/serializer.js';
import { serializeJsonForScript } from '../src/hydrate.js';

const PREFIX_RE = /^[A-Za-z][A-Za-z0-9_-]*$/;

function resolveFromRoot(root, specifier) {
  const appRoot = path.resolve(root);
  try {
    return Bun.resolveSync(specifier, appRoot);
  } catch { /* try require-style resolution next */ }
  try {
    return createRequire(path.join(appRoot, 'package.json')).resolve(specifier);
  } catch { /* fall through to the actionable error */ }
  throw new Error(
    `[Kiteframe] React islands need "${specifier}" installed in the app. `
    + `Run "bun add react react-dom" in ${appRoot} (could not resolve it from the app root).`,
  );
}

// Strict JSON-prop validation keeps SSR props and client props byte-for-byte
// equivalent after JSON normalization (no server-only functions, Dates, Maps,
// BigInts, undefined holes or cycles silently diverging across hydration).
function assertJsonValue(value, at, seen) {
  if (value === null || typeof value === 'boolean' || typeof value === 'string') return;
  if (typeof value === 'number') {
    if (!Number.isFinite(value)) throw new TypeError(`${at} must be a finite JSON number`);
    return;
  }
  if (typeof value !== 'object') {
    throw new TypeError(`${at} must be JSON-serializable (got ${typeof value})`);
  }
  if (seen.has(value)) throw new TypeError(`${at} contains a circular reference`);
  seen.add(value);
  try {
    if (Array.isArray(value)) {
      for (let i = 0; i < value.length; i++) {
        if (!(i in value)) throw new TypeError(`${at}[${i}] is an empty array slot; use null instead`);
        assertJsonValue(value[i], `${at}[${i}]`, seen);
      }
      return;
    }
    const proto = Object.getPrototypeOf(value);
    if ((proto !== Object.prototype && proto !== null) || Object.prototype.toString.call(value) !== '[object Object]') {
      throw new TypeError(`${at} must be a plain JSON object`);
    }
    if (Object.getOwnPropertySymbols(value).length) {
      throw new TypeError(`${at} must not use symbol keys`);
    }
    for (const key of Object.keys(value)) {
      assertJsonValue(value[key], `${at}.${key}`, seen);
    }
  } finally {
    seen.delete(value);
  }
}

function normalizeProps(props) {
  if (props === null || typeof props !== 'object' || Array.isArray(props)) {
    throw new TypeError('[Kiteframe] React island props must be a JSON object');
  }
  try {
    assertJsonValue(props, 'props', new Set());
    return JSON.parse(JSON.stringify(props));
  } catch (err) {
    if (err instanceof TypeError && !err.message.startsWith('[Kiteframe]')) {
      throw new TypeError(`[Kiteframe] React island props must be JSON-serializable: ${err.message}`);
    }
    throw err;
  }
}

// Expose the adapter as a Kiteframe plugin. It contributes the router option
// `react`; the client entry is bundled from `kiteframe/react/client`.
export function reactIslands(options = {}) {
  const { components = {}, prefix = 'kite-react' } = options ?? {};
  if (!components || typeof components !== 'object' || Array.isArray(components)) {
    throw new TypeError('[Kiteframe] reactIslands({ components }) expects an object map of name → component');
  }
  if (typeof prefix !== 'string' || !PREFIX_RE.test(prefix)) {
    throw new TypeError('[Kiteframe] reactIslands({ prefix }) must match /^[A-Za-z][A-Za-z0-9_-]*$/');
  }
  return {
    name: 'react-islands',
    options: { react: { components: { ...components }, prefix } },
  };
}

// Internal runtime factory used by the router once `react` is configured.
// Loads app-installed React only when the adapter is actually invoked.
export async function createReactRuntime({ root, config = {} } = {}) {
  const appRoot = path.resolve(root);
  const components = config.components ?? {};
  const prefix = config.prefix ?? 'kite-react';
  if (!PREFIX_RE.test(prefix)) {
    throw new TypeError('[Kiteframe] React island prefix must match /^[A-Za-z][A-Za-z0-9_-]*$/');
  }
  const [reactUrl, serverUrl] = [
    pathToFileURL(resolveFromRoot(appRoot, 'react')).href,
    pathToFileURL(resolveFromRoot(appRoot, 'react-dom/server')).href,
  ];
  const [reactMod, serverMod] = await Promise.all([import(reactUrl), import(serverUrl)]);
  const createElement = reactMod.createElement ?? reactMod.default?.createElement;
  const renderToString = serverMod.renderToString ?? serverMod.default?.renderToString;
  if (typeof createElement !== 'function' || typeof renderToString !== 'function') {
    throw new Error('[Kiteframe] app-installed react/react-dom did not expose createElement/renderToString');
  }

  const staticAttrs = (attrs) => (attrs ?? [])
    .filter((attr) => {
      const lower = attr.name.toLowerCase();
      return !lower.startsWith('k-') && lower !== 'data-kite' && !lower.startsWith('data-kite-');
    })
    .map((attr) => (attr.value === '' ? ` ${attr.name}` : ` ${attr.name}="${escapeAttr(attr.value)}"`))
    .join('');

  return {
    prefix,
    render({ index, name, props, clientOnly = false, attrs = [] }) {
      if (typeof name !== 'string' || !name) throw new TypeError('[Kiteframe] k-react requires a component name');
      const normalized = normalizeProps(props);
      const id = `${prefix}-${index}`;
      const identifierPrefix = `${id}-`;
      const mode = clientOnly ? 'client' : 'hydrate';
      let markup = '';
      if (!clientOnly) {
        const Component = components[name];
        if (Component === undefined) {
          const known = Object.keys(components);
          throw new Error(
            `[Kiteframe] React island "${name}" is not registered with reactIslands(). `
            + (known.length ? `Registered: ${known.join(', ')}` : 'No components were registered.'),
          );
        }
        if (typeof Component !== 'function' && (typeof Component !== 'object' || Component === null)) {
          throw new TypeError(`[Kiteframe] React island "${name}" is not a valid React component`);
        }
        try {
          markup = renderToString(createElement(Component, normalized), { identifierPrefix });
        } catch (err) {
          throw new Error(`[Kiteframe] React island "${name}" failed to render: ${err?.message ?? err}`, { cause: err });
        }
      }
      // Escape the payload through the same script-safe serializer the Fine
      // hydration regions use (covers </script>, <!--, &, and U+2028/U+2029).
      const safePayload = serializeJsonForScript({ name, props: normalized, mode, prefix: identifierPrefix });
      return `<div${staticAttrs(attrs)} data-kite-react="${escapeAttr(name)}" data-kite-react-id="${escapeAttr(id)}" data-kite-react-mode="${mode}" data-kite-react-prefix="${escapeAttr(identifierPrefix)}">${markup}</div>`
        + `<script type="application/json" data-kite-react-state="${escapeAttr(id)}">${safePayload}</script>`;
    },
  };
}
