// Kiteframe — public API.
//
//   render(template, data)      → HTML string  (compiled path, default)
//   compile(template)           → (data) => HTML string  (cached)
//   renderTree(template, data)  → HTML string  (tree patcher path, oracle)
//
// Two rendering paths share the same parser and directive semantics:
//
//   compiled: parse once → emit a JS render function (static chunks +
//             precompiled expression holes + control flow) → call it per
//             render. No tree walk, clone or serialize at render time.
//   tree:     parse (cached) → clone → patch k-* directives → serialize.
//
// test/compiled.test.js differentially verifies that both paths agree.

import { cloneNode } from './parser.js';
import { patch } from './directives.js';
import { serialize } from './serializer.js';
import { createScope } from './evaluator.js';
import { compile as compileTemplate } from './compiler.js';
import { clearParsedTemplateCache, lruGet, lruSet, parsedTemplate } from './template-cache.js';

export { parse, cloneNode } from './parser.js';
export { patch } from './directives.js';
export { serialize } from './serializer.js';
export { createScope, evaluate, makeSandbox, evalStats } from './evaluator.js';

const compiledCache = new Map(); // template string → compiled render function

export function clearTemplateCache() {
  clearParsedTemplateCache();
  compiledCache.clear();
}

// Compiled path (default). The returned function is cached by template content.
function compiledEntry(template, markers = false) {
  const key = markers ? `m:${template}` : template;
  let entry = lruGet(compiledCache, key);
  if (!entry) {
    const { run } = compileTemplate(template, { markers });
    entry = {
      run,
      render: (data) => {
        const out = [];
        run(data ?? {}, out);
        return out.join('');
      },
    };
    lruSet(compiledCache, key, entry);
  }
  return entry;
}

export function compile(template) {
  return compiledEntry(template, false).render;
}

export function render(template, data = {}) {
  return compiledEntry(template, false).render(data);
}

// Compiled SSR with hydration markers (comment markers around k-if/k-for + keys).
export function compileMarkers(template) {
  return compiledEntry(template, true).render;
}

export function renderMarkers(template, data = {}) {
  return compiledEntry(template, true).render(data);
}

// Stream-oriented render: pushes HTML chunks into `sink` ({ push(chunk) }) as
// the template evaluates, instead of building one big string. Used by the
// worker pool to stream heavy pages.
export function renderToSink(template, data, sink) {
  compiledEntry(template).run(data ?? {}, sink);
}

// Tree patcher path — kept as the correctness oracle and for introspection.
export function renderToTree(template, data = {}) {
  const tree = cloneNode(parsedTemplate(template));
  tree.children = patch(tree.children, createScope(data));
  return tree;
}

export function renderTree(template, data = {}) {
  return serialize(renderToTree(template, data));
}