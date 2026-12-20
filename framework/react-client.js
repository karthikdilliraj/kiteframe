// Browser half of the opt-in React islands adapter. Bundled into app client
// entries; it imports the app-installed react / react-dom/client packages
// through the Kiteframe client bundler (live `clientBundle: true` requests and
// static export), so pages without React islands never download these bytes.
//
//   // pages/index.islands.js
//   import { defineReactIsland, bootReact } from 'kiteframe/react/client';
//   import { Counter } from '../components/Counter.tsx';
//   defineReactIsland('Counter', Counter);
//   bootReact();

import { createElement } from 'react';
import { createRoot, hydrateRoot } from 'react-dom/client';

const definitions = new Map();
const mounted = new WeakSet();

export function defineReactIsland(name, component) {
  if (typeof name !== 'string' || !name.trim()) {
    throw new TypeError('[kite/react] defineReactIsland(name, component) requires a component name');
  }
  if (component === null || (typeof component !== 'function' && typeof component !== 'object')) {
    throw new TypeError(`[kite/react] defineReactIsland("${name}") requires a React component`);
  }
  definitions.set(name, component);
}

export function bootReact() {
  const payloads = new Map();
  for (const payload of document.querySelectorAll('script[data-kite-react-state]')) {
    payloads.set(payload.getAttribute('data-kite-react-state'), payload);
  }
  for (const root of document.querySelectorAll('[data-kite-react]')) {
    // Idempotent: repeated bootReact() calls (or a second bundle) never remount
    // a root React already owns.
    if (mounted.has(root) || root.hasAttribute('data-kite-react-mounted')) continue;
    const name = root.getAttribute('data-kite-react');
    const id = root.getAttribute('data-kite-react-id') ?? name;
    const payloadEl = payloads.get(id);
    if (!payloadEl) {
      console.warn(`[kite/react] no payload for "${name}" (${id})`);
      continue;
    }
    let payload;
    try {
      payload = JSON.parse(payloadEl.textContent);
    } catch (err) {
      console.error(`[kite/react] invalid payload for "${name}" (${id}):`, err);
      continue;
    }
    const component = definitions.get(payload.name ?? name);
    if (!component) {
      console.warn(
        `[kite/react] no component defined for "${payload.name ?? name}" — `
        + `call defineReactIsland("${payload.name ?? name}", Component) before bootReact()`,
      );
      continue;
    }
    const options = {
      identifierPrefix: payload.prefix ?? `${id}-`,
      onRecoverableError(error) {
        console.error(`[kite/react] recoverable hydration error in "${payload.name ?? name}":`, error);
      },
    };
    const element = createElement(component, payload.props ?? {});
    const mode = payload.mode ?? root.getAttribute('data-kite-react-mode') ?? 'hydrate';
    try {
      if (mode === 'client') {
        if (root.firstChild) root.replaceChildren();
        createRoot(root, options).render(element);
      } else {
        // Hydrate the exact server markup inside this mount node; React does
        // not touch siblings, and Fine never mounts inside [data-kite-react].
        hydrateRoot(root, element, options);
      }
    } catch (err) {
      console.error(`[kite/react] failed to mount "${payload.name ?? name}":`, err);
      continue;
    }
    mounted.add(root);
    root.setAttribute('data-kite-react-mounted', '');
  }
}

if (typeof window !== 'undefined') {
  window.KiteReact = { defineReactIsland, bootReact };
}
