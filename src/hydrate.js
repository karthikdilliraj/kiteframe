// Server-side hydration helper.
//
// Emits a server-rendered region PLUS a JSON payload carrying the original
// template and initial state. The client runtime (public/fine.js) reads the
// payload, mounts a reactive component with the SAME engine that rendered the
// server HTML, and re-renders on state changes — so the first client render is
// byte-identical to the SSR markup (no flicker).
//
// With { hydrate: 'markers' } the markup also contains comment markers around
// structural blocks and per-item keys, enabling IN-PLACE hydration: the client
// adopts the existing DOM nodes (preserving focus/scroll/media) instead of
// replacing them.

import { render, renderMarkers, parse, patch, serialize, createScope } from './index.js';

function normalizeMarkupTree(node) {
  if (node.children) {
    const out = [];
    for (const child of node.children) {
      normalizeMarkupTree(child);
      if (child.type === 'text') {
        if (!child.value) continue;
        if (!child.raw && /^\s+$/.test(child.value)) continue;
        const prev = out[out.length - 1];
        if (prev && prev.type === 'text' && prev.raw === child.raw) prev.value += child.value;
        else out.push(child);
      } else out.push(child);
    }
    node.children = out;
  }
  return node;
}

// Compiled SSR with markers around k-if/k-for blocks and per-item keys.
export function renderWithMarkers(template, data = {}) {
  return renderMarkers(template, data);
}

// Tree-path reference implementation (kept to differentially verify the
// compiled marker output).
export function renderWithMarkersTree(template, data = {}) {
  const tree = parse(template);
  tree.children = patch(tree.children, createScope(data), {}, { markers: true });
  normalizeMarkupTree(tree);
  return serialize(tree);
}

// JSON destined for a <script type="application/json"> body. Escaping <, >,
// &, and the JS line separators keeps the payload inert inside raw-text
// script parsing and safe if embedded in inline scripts.
export function serializeJsonForScript(value) {
  return JSON.stringify(value)
    .replace(/</g, '\\u003c')
    .replace(/>/g, '\\u003e')
    .replace(/&/g, '\\u0026')
    .replace(/\u2028/g, '\\u2028')
    .replace(/\u2029/g, '\\u2029');
}

export function hydrateRegion(name, template, data = {}, options = {}) {
  if (!/^[a-zA-Z0-9_-]+$/.test(name)) {
    throw new Error(`Invalid hydration region name: "${name}"`);
  }
  const id = options.id ?? name;
  if (!/^[a-zA-Z0-9_-]+$/.test(id)) {
    throw new Error(`Invalid hydration region ID: "${id}"`);
  }
  const hydrate = options.hydrate;
  const html = options.html ?? (hydrate === 'markers' ? renderWithMarkers(template, data) : render(template, data));
  // Escape <, >, &, and line separators so the JSON can't break out of <script>.
  const payload = serializeJsonForScript(hydrate ? { template, data, hydrate } : { template, data });
  const idAttr = options.id === undefined ? '' : ` data-kite-id="${id}"`;
  return `<div data-kite="${name}"${idAttr}>${html}</div>\n`
    + `<script type="application/json" data-kite-state="${id}">${payload}</script>`;
}