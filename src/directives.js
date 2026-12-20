// The directive patcher. Walks the parsed tree and mutates it in place:
//
//   k-data   → evaluate an object expression, open a child scope
//   k-for    → clone the element once per item ("item in list",
//              "(item, index) in list", arrays and objects)
//   k-if     → drop the element entirely when the expression is falsy
//   k-react  → framework hook: an opt-in React island (adapter in framework/react.js)
//   k-text   → replace children with the escaped expression result
//   k-html   → replace children with parsed raw HTML (trusted content only)
//   k-slot   → splice parsed raw HTML in as siblings (the element itself is
//              dropped; trusted content only — used for table sections/slots)
//   k-bind:x → set attribute x from an expression (false/null/undefined removes
//              it, true renders a boolean attribute)
//   k-show   → merge `display: none` into style when falsy
//   k-class  → merge truthy keys of an object expression into class
//
// Processing order per element: k-data → k-for → k-if → k-slot or k-text/k-html →
// k-bind:* → k-show → k-class → recurse into children. Each directive
// attribute is consumed (removed) as it is processed.

import { serialize } from './serializer.js';
import { parse, cloneNode } from './parser.js';
import { createScope, evaluate } from './evaluator.js';

const FOR_RE = /^\s*(?:\(\s*([\w$]+)\s*,\s*([\w$]+)\s*\)|([\w$]+))\s+in\s+([\s\S]+)$/;
const BIND_PREFIX = 'k-bind:';

export function patch(children, scope, locals = {}, options = {}) {
  const out = [];
  for (const child of children) {
    if (child.type !== 'element') { out.push(child); continue; }
    out.push(...patchElement(child, scope, locals, options));
  }
  return out;
}

const encodeMarkerKey = (k) => encodeURIComponent(String(k)).replace(/-/g, '%2D');

function itemKey(el, itemScope, index, extra) {
  const keyAttr = el.attrs.find((a) => a.name.toLowerCase() === 'k-bind:data-key');
  return keyAttr ? String(evaluate(keyAttr.value, itemScope, extra)) : String(index);
}

function findAttr(el, name) {
  const lower = name.toLowerCase();
  return el.attrs.find((attr) => attr.name.toLowerCase() === lower);
}

function takeAttr(el, name) {
  const attr = findAttr(el, name);
  if (!attr) return undefined;
  el.attrs = el.attrs.filter((a) => a !== attr);
  return attr.value;
}

function setAttr(el, name, value) {
  const lower = name.toLowerCase();
  el.attrs = el.attrs.filter((attr) => attr.name.toLowerCase() !== lower);
  if (value === null || value === undefined || value === false) return;
  el.attrs.push({ name, value: value === true ? '' : String(value) });
}

// Render a k-model value into the appropriate part of a form control.
function applyModel(el, value) {
  if (el.tag === 'textarea') {
    el.children = [{ type: 'text', value: String(value ?? '') }];
    return;
  }
  if (el.tag === 'select') {
    const multiple = findAttr(el, 'multiple') !== undefined;
    const wanted = multiple ? (Array.isArray(value) ? value.map(String) : []) : [String(value ?? '')];
    for (const opt of el.children) {
      if (opt.type !== 'element' || opt.tag !== 'option') continue;
      const optVal = findAttr(opt, 'value')?.value
        ?? opt.children.map((c) => (c.type === 'text' ? c.value : '')).join('');
      setAttr(opt, 'selected', wanted.includes(optVal) ? true : null);
    }
    return;
  }
  if (el.tag !== 'input') {
    throw new Error(`k-model supports <input>, <textarea> and <select> only (got <${el.tag}>)`);
  }
  const type = (findAttr(el, 'type')?.value ?? 'text').toLowerCase();
  if (type === 'checkbox') {
    setAttr(el, 'checked', value ? true : null);
  } else if (type === 'radio') {
    const own = findAttr(el, 'value')?.value ?? '';
    setAttr(el, 'checked', String(value ?? '') === own ? true : null);
  } else {
    setAttr(el, 'value', String(value ?? ''));
  }
}

function patchElement(el, scope, locals = {}, options = {}) {
  const extra = options.ctx ? { ctx: options.ctx } : undefined;

  // k-defer sections (framework hook): replaced by worker-rendered HTML.
  if (options.defer) {
    const df = el.attrs.find((a) => a.name.toLowerCase() === 'k-defer');
    if (df) {
      el.attrs = el.attrs.filter((a) => a !== df);
      const injected = options.defer[df.value];
      if (injected !== undefined) return parse(injected).children;
    }
  }

  // k-include partials (framework hook): <k-include name="nav" k-with="expr">
  // is replaced with the rendered partial. k-with evaluates to a child scope;
  // the hook also receives the raw evaluated value (third arg) so frameworks
  // can type-check component props.
  if (options.include) {
    if (el.tag === 'k-include') {
      const name = el.attrs.find((a) => a.name.toLowerCase() === 'name')?.value;
      const withAttr = el.attrs.find((a) => a.name.toLowerCase() === 'k-with');
      let partialScope = scope;
      let withValue;
      if (withAttr) {
        el.attrs = el.attrs.filter((a) => a !== withAttr);
        withValue = evaluate(withAttr.value, scope, extra) ?? {};
        partialScope = createScope(withValue, scope);
      }
      const html = name ? options.include(name, partialScope, withValue, options) : '';
      if (html !== undefined) return parse(html).children;
    }
  }

  // Custom component elements (framework hook): tags like <k-card label="x">
  // resolve through options.component(tag, attrs, scope, children, extra).
  // Returned HTML replaces the element; children are handed over un-rendered
  // so the host can provide them as a slot.
  if (options.component) {
    const html = options.component(el.tag, el.attrs, scope, el.children ?? [], extra, options);
    if (html !== undefined) return parse(html).children;
  }
  // 1. k-data — open a new scope for this element and its descendants.
  const dataExpr = takeAttr(el, 'k-data');
  if (dataExpr !== undefined) {
    const data = evaluate(dataExpr, scope, extra);
    if (data === null || typeof data !== 'object') {
      throw new Error(`k-data expects an object expression, got: ${dataExpr}`);
    }
    scope = createScope(data, scope);
  }

  // 2. k-for — expand into one cloned element per item.
  const forExpr = takeAttr(el, 'k-for');
  if (forExpr !== undefined) {
    const match = FOR_RE.exec(forExpr);
    if (!match) throw new Error(`Invalid k-for syntax: "${forExpr}" (expected "item in list")`);
    const itemName = match[1] ?? match[3];
    const indexName = match[2];
    const listValue = evaluate(match[4], scope, extra);

    let entries;
    if (Array.isArray(listValue)) entries = listValue.map((value, index) => [value, index]);
    else if (listValue && typeof listValue === 'object') entries = Object.entries(listValue).map(([key, value]) => [value, key]);
    else if (listValue === null || listValue === undefined) entries = [];
    else throw new Error(`k-for expects an array or object: "${forExpr}"`);

    const out = [];
    if (options.markers) out.push({ type: 'comment', value: 'k-for' });
    for (const [value, key] of entries) {
      const clone = cloneNode(el);
      const itemScope = createScope(
        indexName ? { [itemName]: value, [indexName]: key } : { [itemName]: value },
        scope,
      );
      const itemLocals = { ...locals, [itemName]: value, ...(indexName ? { [indexName]: key } : {}) };
      if (options.markers) {
        out.push({ type: 'comment', value: `k-item:${encodeMarkerKey(itemKey(el, itemScope, key, extra))}` });
      }
      out.push(...patchElement(clone, itemScope, itemLocals, options));
      if (options.markers) out.push({ type: 'comment', value: '/k-item' });
    }
    if (options.markers) out.push({ type: 'comment', value: '/k-for' });
    return out;
  }

  // 3. k-if — falsy removes the element (and its subtree) from the output.
  const ifExpr = takeAttr(el, 'k-if');
  if (ifExpr !== undefined) {
    const shown = !!evaluate(ifExpr, scope, extra);
    if (!shown) {
      return options.markers
        ? [{ type: 'comment', value: 'k-if' }, { type: 'comment', value: '/k-if' }]
        : [];
    }
    if (options.markers) {
      const body = patchElement(el, scope, locals, options);
      return [{ type: 'comment', value: 'k-if' }, ...body, { type: 'comment', value: '/k-if' }];
    }
  }

  // React islands (framework hook): the adapter owns SSR rendering, markup,
  // payload serialization, and the mount node. We only hand it the explicit
  // k-with props and the element's static attributes, and emit its markup as a
  // raw node so Kiteframe never reparses or reserializes React's SSR HTML.
  const reactName = takeAttr(el, 'k-react');
  if (reactName !== undefined) {
    if (options.insideHydrate) {
      throw new Error('k-react islands cannot be nested inside k-hydrate');
    }
    if (typeof options.react !== 'function') {
      throw new Error('k-react requires the reactIslands() adapter plugin (import { reactIslands } from "kiteframe/react")');
    }
    const name = reactName.trim();
    if (!name) throw new Error('k-react requires a component name');
    const clientOnly = takeAttr(el, 'k-react-client') !== undefined;
    const propsExpr = takeAttr(el, 'k-with');
    const props = propsExpr === undefined ? {} : evaluate(propsExpr, scope, extra);
    if (props === null || typeof props !== 'object' || Array.isArray(props)) {
      throw new Error('k-with on a React island expects an object of JSON props');
    }
    const attrs = el.attrs
      .filter((attr) => !attr.name.toLowerCase().startsWith('k-'))
      .map((attr) => ({ name: attr.name, value: attr.value }));
    const html = options.react({ name, props, clientOnly, attrs });
    return [{ type: 'text', value: html, raw: true }];
  }

  if (options.hydrate) {
    const name = takeAttr(el, 'k-hydrate');
    if (name !== undefined) {
      const stateExpr = takeAttr(el, 'k-with');
      const state = stateExpr === undefined ? {} : evaluate(stateExpr, scope, extra);
      if (state === null || typeof state !== 'object' || Array.isArray(state)) {
        throw new Error('k-with on a hydration island expects an object expression');
      }
      const root = { type: 'root', children: [el] };
      const template = serialize(root, { keepDirectives: true });
      const islandScope = createScope(state, scope);
      const children = patchElement(el, islandScope, {}, {
        ...options, hydrate: undefined, serializeLocals: false, insideHydrate: true,
      });
      const html = serialize({ type: 'root', children });
      return parse(options.hydrate(name, template, state, html)).children;
    }
  }

  // k-slot emits the parsed fragment in place of the element, as siblings. That
  // lets a partial put caller-rendered content next to component markup without
  // an invalid wrapper (e.g. <thead>/<tbody>/<tfoot> beside a <caption>).
  const slotExpr = takeAttr(el, 'k-slot');
  if (slotExpr !== undefined) {
    const nodes = parse(String(evaluate(slotExpr, scope, extra) ?? '')).children;
    return patch(nodes, scope, locals, options);
  }

  // 4. k-text / k-html — replace children.
  const textExpr = takeAttr(el, 'k-text');
  if (textExpr !== undefined) {
    el.children = [{ type: 'text', value: String(evaluate(textExpr, scope, extra) ?? '') }];
  }
  const htmlExpr = takeAttr(el, 'k-html');
  if (htmlExpr !== undefined) {
    el.children = parse(String(evaluate(htmlExpr, scope, extra) ?? '')).children;
  }

  // 5. k-bind:attr — dynamic attributes.
  for (const attr of [...el.attrs]) {
    if (!attr.name.toLowerCase().startsWith(BIND_PREFIX)) continue;
    el.attrs = el.attrs.filter((a) => a !== attr);
    const target = attr.name.slice(BIND_PREFIX.length);
    setAttr(el, target, evaluate(attr.value, scope, extra));
  }

  // 6. k-show — visibility via inline style.
  const showExpr = takeAttr(el, 'k-show');
  if (showExpr !== undefined && !evaluate(showExpr, scope, extra)) {
    const styleAttr = findAttr(el, 'style');
    const base = styleAttr
      ? styleAttr.value.replace(/display\s*:[^;]*;?/gi, '').trim().replace(/;$/, '')
      : '';
    setAttr(el, 'style', base ? `${base}; display: none` : 'display: none');
  }

  // 7. k-class — merge truthy keys into the class list.
  const classExpr = takeAttr(el, 'k-class');
  if (classExpr !== undefined) {
    const toggles = evaluate(classExpr, scope, extra) ?? {};
    const existing = findAttr(el, 'class');
    const classes = new Set(existing ? existing.value.split(/\s+/).filter(Boolean) : []);
    for (const [name, on] of Object.entries(toggles)) {
      if (on) name.split(/\s+/).forEach((n) => n && classes.add(n));
    }
    setAttr(el, 'class', classes.size ? [...classes].join(' ') : null);
  }

  // 8. k-model[.modifiers] — two-way binding: render the current value into the
  //    control and preserve data-k-model (+ modifiers) for the client runtime.
  const modelAttr = el.attrs.find((a) => {
    const l = a.name.toLowerCase();
    return l === 'k-model' || l.startsWith('k-model.');
  });
  if (modelAttr) {
    el.attrs = el.attrs.filter((a) => a !== modelAttr);
    const mods = modelAttr.name.toLowerCase().split('.').slice(1).filter(Boolean);
    applyModel(el, evaluate(modelAttr.value, scope, extra));
    el.attrs.push({ name: 'data-k-model', value: modelAttr.value });
    if (mods.length) el.attrs.push({ name: 'data-k-model-mods', value: mods.join(' ') });
  }

  // 9. k-on:event — preserve as data-k-on-event for the client runtime.
  //    The expression is NOT evaluated on the server; it becomes a delegated
  //    listener after hydration. Without client JS the attribute is inert.
  //    Inside k-for, attach the loop bindings as data-k-scope so handlers can
  //    reference loop variables (e.g. k-on:click="remove(item.id)").
  let hasKOn = false;
  for (const attr of [...el.attrs]) {
    if (attr.name.toLowerCase().startsWith('k-on:')) {
      attr.name = `data-k-on-${attr.name.slice('k-on:'.length)}`;
      hasKOn = true;
    }
  }
  if (hasKOn && options.serializeLocals !== false && Object.keys(locals).length) {
    try {
      el.attrs.push({ name: 'data-k-scope', value: JSON.stringify(locals) });
    } catch { /* non-serializable locals: handler falls back to root scope */ }
  }

  // 10. Recurse.
  el.children = patch(el.children, scope, locals, options);
  return [el];
}