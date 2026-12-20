// Kite client runtime — hydration + fine-grained reactivity, zero dependencies.
//
// The template is mounted ONCE into DOM "parts", each wrapped in a
// dependency-tracked effect. A state write triggers ONLY the effects that read
// the written property, so only dirty expressions re-evaluate and only their
// DOM spots change.
//
// Dependency tracking is automatic: expressions run through the same evaluator
// against a scope chain that bottoms out at the reactive state Proxy, so reads
// inside an effect register dependencies with no manual annotation.
//
// Structural directives (k-if / k-for) become block effects anchored by comment
// nodes; keyed blocks reconcile with the LIS algorithm. Leaf directives
// (k-text/k-bind/k-show/k-class/k-html/k-model) become direct DOM effects.

import { parse, patch, serialize, evaluate, createScope } from '../src/index.js';
import { registerMagic, listMagics } from '../src/magics.js';
export { registerMagic, listMagics };

// ------------------------------------------------------------ reactive core

const RAW = Symbol('raw');
const ITERATE = Symbol('iterate');
const targetMap = new WeakMap(); // raw target -> Map(key -> Set<effect>)
let activeEffect = null;
const effectStack = [];
const collectorStack = [];

export const fineStats = { evals: 0, moves: 0, creates: 0, removes: 0, effects: 0 };
export function resetFineStats() {
  fineStats.evals = 0; fineStats.moves = 0; fineStats.creates = 0; fineStats.removes = 0; fineStats.effects = 0;
}

function track(target, key) {
  if (!activeEffect) return;
  let depsMap = targetMap.get(target);
  if (!depsMap) targetMap.set(target, depsMap = new Map());
  let dep = depsMap.get(key);
  if (!dep) depsMap.set(key, dep = new Set());
  if (!dep.has(activeEffect)) {
    dep.add(activeEffect);
    activeEffect.deps.push(dep);
  }
}

function trigger(target, key) {
  const depsMap = targetMap.get(target);
  if (!depsMap) return;
  const run = new Set();
  const add = (k) => depsMap.get(k)?.forEach((e) => run.add(e));
  add(key);
  // Array index writes auto-extend length, so a later explicit length set may
  // look unchanged; notify length/iteration dependents on ANY array mutation.
  if (Array.isArray(target)) { add(ITERATE); add('length'); }
  else if (key === 'length') add(ITERATE);
  run.forEach((e) => { if (e !== activeEffect && !e.disposed) schedule(e); });
}

const proxyCache = new WeakMap();
const reactiveSet = new WeakSet(); // true identity of reactive proxies
export function reactive(obj) {
  if (obj === null || typeof obj !== 'object') return obj;
  if (reactiveSet.has(obj)) return obj; // already a reactive proxy
  if (proxyCache.has(obj)) return proxyCache.get(obj); // raw already has a proxy
  const proxy = new Proxy(obj, {
    get(t, key, recv) {
      if (key === RAW) return t;
      track(t, key);
      const value = Reflect.get(t, key, recv);
      if (typeof key === 'string' && key.startsWith('$')) return value; // $parent/$el/$event
      return value !== null && typeof value === 'object' ? reactive(value) : value;
    },
    set(t, key, value, recv) {
      const had = Object.prototype.hasOwnProperty.call(t, key);
      const old = t[key];
      const result = Reflect.set(t, key, value, recv);
      if (!had || old !== value) trigger(t, key);
      return result;
    },
    deleteProperty(t, key) {
      const had = Object.prototype.hasOwnProperty.call(t, key);
      const result = Reflect.deleteProperty(t, key);
      if (had) { trigger(t, key); trigger(t, ITERATE); }
      return result;
    },
    ownKeys(t) {
      track(t, ITERATE);
      return Reflect.ownKeys(t);
    },
  });
  proxyCache.set(obj, proxy);
  reactiveSet.add(proxy);
  return proxy;
}

const store = reactive({}); // shared reactive app store ($store)
export { store };
let componentSeq = 0;

const dirtyEffects = new Set();
let flushing = false;
function schedule(e) {
  dirtyEffects.add(e);
  if (!flushing) { flushing = true; queueMicrotask(flush); }
}
function flush() {
  flushing = false;
  const batch = [...dirtyEffects];
  dirtyEffects.clear();
  for (const e of batch) if (!e.disposed) e.run();
}

function cleanup(e) {
  for (const dep of e.deps) dep.delete(e);
  e.deps.length = 0;
}
export function effect(fn) {
  const e = { deps: [], disposed: false, children: [], fn };
  e.run = () => {
    if (e.disposed) return;
    cleanup(e);
    effectStack.push(e);
    activeEffect = e;
    try { return fn(); }
    finally { effectStack.pop(); activeEffect = effectStack[effectStack.length - 1] ?? null; }
  };
  const collector = collectorStack[collectorStack.length - 1];
  if (collector) collector.push(e);
  fineStats.effects++;
  e.run();
  return e;
}
function dispose(e) {
  if (e.disposed) return;
  e.disposed = true;
  cleanup(e);
  for (const child of e.children) dispose(child);
}
// Run fn without collecting dependencies (for one-time initialization).
function untrack(fn) {
  const prev = activeEffect;
  activeEffect = null;
  try { return fn(); } finally { activeEffect = prev; }
}
// Collect effects created during fn (for block disposal).
function collect(fn) {
  const bucket = [];
  collectorStack.push(bucket);
  try { return { result: fn(), effects: bucket }; }
  finally { collectorStack.pop(); }
}

// Tracked expression evaluation (counts evals to prove fine-grained behavior).
function evalExpr(expr, scope, extra) {
  fineStats.evals++;
  return evaluate(expr, scope, extra);
}

// ------------------------------------------------------------ DOM helpers

const scopeOf = new WeakMap(); // element -> its mount scope (for live handler scopes)
const compOf = new WeakMap();  // component root element -> ctx (for delegated handlers)
let mountCtx = null;           // ctx of the component currently mounting
function withMountCtx(ctx, fn) {
  const prev = mountCtx;
  mountCtx = ctx;
  try { return fn(); } finally { mountCtx = prev; }
}

function setAttr(el, name, value) {
  if (value === null || value === undefined || value === false) { el.removeAttribute(name); return; }
  el.setAttribute(name, value === true ? '' : String(value));
}
function applyFormAttr(el, name, value) {
  const lower = name.toLowerCase();
  const tag = el.tagName;
  if (lower === 'value' && (tag === 'INPUT' || tag === 'TEXTAREA')) {
    if (el !== document.activeElement) el.value = value ?? '';
    setAttr(el, name, value ?? '');
  } else if (lower === 'checked' && tag === 'INPUT') {
    el.checked = !!value;
    setAttr(el, name, value ? true : null);
  } else if (lower === 'selected' && tag === 'OPTION') {
    el.selected = !!value;
    setAttr(el, name, value ? true : null);
  } else {
    setAttr(el, name, value);
  }
}

const anchor = (label) => document.createComment(label);
function regionNodes(start, end) {
  const nodes = [];
  for (let n = start.nextSibling; n && n !== end; n = n.nextSibling) nodes.push(n);
  return nodes;
}
function insertRegion(parent, nodes, ref) {
  for (const n of nodes) parent.insertBefore(n, ref ?? null);
}
function removeRegion(start, end) {
  for (const n of regionNodes(start, end)) n.remove();
}

const FOR_RE = /^\s*(?:\(\s*([\w$]+)\s*,\s*([\w$]+)\s*\)|([\w$]+))\s+in\s+([\s\S]+)$/;
const dir = (el, name) => el.attrs.find((a) => a.name.toLowerCase() === name)?.value;
const has = (el, name) => el.attrs.some((a) => a.name.toLowerCase() === name);
const modelAttr = (el) => el.attrs.find((a) => {
  const l = a.name.toLowerCase();
  return l === 'k-model' || l.startsWith('k-model.');
});
function entries(list) {
  if (Array.isArray(list)) return list.map((value, index) => [value, index]);
  if (list && typeof list === 'object') return Object.entries(list).map(([k, v]) => [v, k]);
  return [];
}
const escapeText = (s) => String(s).replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;');

// ------------------------------------------------------------ mounter

export function mountFine(root, template, initialData, def = {}, options = {}) {
  const tree = parse(template);
  const state = reactive({ ...initialData });
  const methods = def.init ? def.init(state) : {};
  Object.assign(state, methods);
  const scope = createScope(state);

  const comp = {
    root, state, refs: Object.create(null), id: ++componentSeq, store,
    watchEffects: [],
    watch(expr, cb, extra) { return watchExpr(comp, expr, cb, extra); },
  };
  compOf.set(root, comp);

  const hydrateMode = options.hydrate ?? def.hydrate;
  if (hydrateMode === 'markers' && root.firstChild) {
    const bucket = [];
    collectorStack.push(bucket);
    let ok = false;
    try {
      withMountCtx(comp, () => hydrateChildrenCursor(
        { parent: root, next: root.firstChild },
        normalizeHydration(tree.children),
        scope, comp,
      ));
      ok = true;
    } catch (err) {
      console.warn('[kite] marker hydration failed; re-rendering instead:', err);
    } finally {
      collectorStack.pop();
    }
    if (ok) {
      setupDelegation(root, state, comp);
      return {
        state, comp,
        dispose() {
          bucket.forEach(dispose);
          comp.watchEffects.forEach(dispose);
          compOf.delete(root);
          root.textContent = '';
        },
      };
    }
    bucket.forEach(dispose);
    root.textContent = '';
  }

  root.textContent = '';
  const { effects } = withMountCtx(comp, () => collect(() => mountChildren(root, tree.children, scope)));
  setupDelegation(root, state, comp);

  return {
    state,
    comp,
    dispose() {
      effects.forEach(dispose);
      comp.watchEffects.forEach(dispose);
      compOf.delete(root);
      root.textContent = '';
    },
  };
}

function mountChildren(parent, nodes, scope) {
  for (const node of nodes) {
    if (node.type === 'text') parent.appendChild(document.createTextNode(node.value));
    else if (node.type === 'comment') parent.appendChild(document.createComment(node.value));
    else if (node.type === 'element') mountElement(parent, node, scope);
  }
}

function mountElement(parent, el, scope) {
  // k-data: a persistent reactive child scope (write-through local state).
  //
  //   - Keys that are PASS-THROUGHS of existing scope values (same reference,
  //     e.g. `{ user }`) are NOT copied: they resolve live through the prototype
  //     chain, so writes reach the reactive state.
  //   - Literal/transformed values (e.g. `{ count: 0 }`, `{ items: [...items] }`)
  //     become LOCAL reactive state on the holder, initialized once — so
  //     k-model edits stick and update every part that reads them.
  //
  // The holder's prototype is the parent scope, so outer variables still resolve.
  const dataExpr = dir(el, 'k-data');
  if (dataExpr !== undefined) {
    const raw = Object.create(scope);
    Object.defineProperty(raw, '$parent', { value: scope, enumerable: false });
    const holder = reactive(raw);
    const data = untrack(() => evalExpr(dataExpr, scope)) ?? {};
    for (const key of Object.keys(data)) {
      const passthrough = key in scope && data[key] === scope[key];
      if (passthrough) continue; // stay delegated → live + write-through
      holder[key] = data[key]; // local reactive state
    }
    scope = holder;
  }

  if (has(el, 'k-for')) return mountFor(parent, el, scope);
  if (has(el, 'k-if')) return mountIf(parent, el, scope);
  return mountConcrete(parent, el, scope);
}

// A concrete element (no structural directives): static skeleton + leaf parts.
// `ref` inserts before a node (used to place k-if bodies between their anchors).
// Returns true when the element's content is managed by k-text/k-html/textarea.
function buildElementParts(dom, el, scope, ctx) {
  scopeOf.set(dom, scope);
  const refName = dir(el, 'k-ref');
  if (refName && ctx) ctx.refs[refName] = dom;

  const binds = el.attrs.filter((a) => a.name.toLowerCase().startsWith('k-bind:'));
  const onAttrs = el.attrs.filter((a) => a.name.toLowerCase().startsWith('k-on:'));
  const mAttr = modelAttr(el);
  const showExpr = dir(el, 'k-show');
  const classExpr = dir(el, 'k-class');
  const textExpr = dir(el, 'k-text');
  const htmlExpr = dir(el, 'k-html');

  const dynamic = new Set(binds.map((a) => a.name.slice(7).toLowerCase()));
  if (showExpr !== undefined) dynamic.add('style');
  if (classExpr !== undefined) dynamic.add('class');
  if (mAttr && el.tag === 'input') {
    const type = (dir(el, 'type') ?? 'text').toLowerCase();
    dynamic.add(type === 'checkbox' || type === 'radio' ? 'checked' : 'value');
  }

  // Static attributes (incl. preserved data-k-on / data-k-model / data-key).
  for (const a of el.attrs) {
    const l = a.name.toLowerCase();
    if (l.startsWith('k-')) continue;
    if (dynamic.has(l)) continue;
    setAttr(dom, a.name, a.value);
  }
  for (const a of onAttrs) setAttr(dom, `data-k-on-${a.name.slice(5)}`, a.value);
  if (mAttr) {
    setAttr(dom, 'data-k-model', mAttr.value);
    const mods = mAttr.name.toLowerCase().split('.').slice(1).filter(Boolean);
    if (mods.length) setAttr(dom, 'data-k-model-mods', mods.join(' '));
  }

  // Leaf parts (each a tracked effect).
  for (const a of binds) {
    const target = a.name.slice(7);
    effect(() => applyFormAttr(dom, target, evalExpr(a.value, scope, { $el: dom, ctx })));
  }
  if (showExpr !== undefined) {
    const base = (dir(el, 'style') ?? '').replace(/display\s*:[^;]*;?/gi, '').trim().replace(/;$/, '');
    effect(() => {
      const visible = !!evalExpr(showExpr, scope, { $el: dom, ctx });
      const value = visible ? base : (base ? `${base}; display: none` : 'display: none');
      if (value) dom.setAttribute('style', value); else dom.removeAttribute('style');
    });
  }
  if (classExpr !== undefined) {
    const base = dir(el, 'class') ?? '';
    effect(() => {
      const toggles = evalExpr(classExpr, scope, { $el: dom, ctx }) ?? {};
      const classes = new Set(base.split(/\s+/).filter(Boolean));
      for (const [name, on] of Object.entries(toggles)) if (on) name.split(/\s+/).forEach((n) => n && classes.add(n));
      if (classes.size) dom.setAttribute('class', [...classes].join(' ')); else dom.removeAttribute('class');
    });
  }
  if (mAttr) mountModel(dom, el, mAttr.value, scope, ctx);

  if (textExpr !== undefined) {
    effect(() => { dom.textContent = String(evalExpr(textExpr, scope, { $el: dom, ctx }) ?? ''); });
    return true;
  }
  if (htmlExpr !== undefined) {
    effect(() => {
      const frag = parse(String(evalExpr(htmlExpr, scope, { $el: dom, ctx }) ?? ''));
      frag.children = patch(frag.children, scope);
      dom.innerHTML = serialize(frag);
    });
    return true;
  }
  if (el.tag === 'textarea' && mAttr) return true; // model owns the value
  return false;
}

function mountConcrete(parent, el, scope, ref = null) {
  const dom = document.createElement(el.tag);
  const managed = buildElementParts(dom, el, scope, mountCtx);
  if (!managed) mountChildren(dom, el.children, scope);
  if (ref) parent.insertBefore(dom, ref); else parent.appendChild(dom);
  return dom;
}

function mountModel(dom, el, expr, scope, ctx) {
  const tag = el.tag;
  const type = (dir(el, 'type') ?? 'text').toLowerCase();
  effect(() => {
    const value = evalExpr(expr, scope, { $el: dom, ctx });
    if (tag === 'textarea') { if (dom !== document.activeElement) dom.value = String(value ?? ''); }
    else if (tag === 'select') {
      const wanted = el.attrs.some((a) => a.name.toLowerCase() === 'multiple')
        ? (Array.isArray(value) ? value.map(String) : []) : [String(value ?? '')];
      for (const opt of dom.options) opt.selected = wanted.includes(opt.value);
    } else if (type === 'checkbox') dom.checked = !!value;
    else if (type === 'radio') dom.checked = String(value ?? '') === (dir(el, 'value') ?? '');
    else if (dom !== document.activeElement) dom.value = String(value ?? '');
  });
}

// $watch(expr, cb): run cb when a tracked expression changes (component lifetime).
function watchExpr(comp, expr, cb, extra) {
  const el = extra?.$el;
  const base = (el && scopeOf.get(el)) || createScope(comp.state);
  let prev;
  let first = true;
  const e = effect(() => {
    const value = evalExpr(expr, base, { $el: el, ctx: comp });
    if (first) { first = false; prev = value; return; }
    if (value !== prev) { const old = prev; prev = value; cb(value, old); }
  });
  comp.watchEffects.push(e);
  return e;
}

// k-if: a block effect that mounts/unmounts the body between anchors.
function mountIf(parent, el, scope) {
  const ctx = mountCtx;
  const condExpr = dir(el, 'k-if');
  const start = anchor('k-if');
  const end = anchor('/k-if');
  parent.appendChild(start);
  parent.appendChild(end);
  const body = { ...el, attrs: el.attrs.filter((a) => a.name.toLowerCase() !== 'k-if') };
  let mounted = null; // { effects }
  effect(() => {
    const show = !!evalExpr(condExpr, scope, { $el: el, ctx });
    if (show && !mounted) {
      const { effects } = withMountCtx(ctx, () => collect(() => mountConcrete(parent, body, scope, end)));
      mounted = { effects };
    } else if (!show && mounted) {
      mounted.effects.forEach(dispose);
      removeRegion(start, end);
      mounted = null;
    }
  });
  return { start, end };
}

// k-for: a block effect reconciling keyed item blocks between anchors.
function mountFor(parent, el, scope) {
  const ctx = mountCtx;
  const forExpr = dir(el, 'k-for');
  const m = FOR_RE.exec(forExpr);
  if (!m) throw new Error(`Invalid k-for syntax: "${forExpr}"`);
  const itemName = m[1] ?? m[3];
  const indexName = m[2];
  const listExpr = m[4];
  const body = { ...el, attrs: el.attrs.filter((a) => a.name.toLowerCase() !== 'k-for') };
  const keyExpr = dir(el, 'k-bind:data-key');

  const start = anchor('k-for');
  const end = anchor('/k-for');
  parent.appendChild(start);
  parent.appendChild(end);

  let blocks = []; // { key, start, end, effects }

  const mountBlock = (item, index) => {
    const itemScope = createScope(
      indexName ? { [itemName]: item, [indexName]: index } : { [itemName]: item },
      scope,
    );
    const bStart = anchor('item');
    const bEnd = anchor('/item');
    const { effects } = withMountCtx(ctx, () => collect(() => {
      parent.appendChild(bStart); // temporary; positioned by reconcile
      mountElement(parent, body, itemScope);
      parent.appendChild(bEnd);
    }));
    return { item, index, start: bStart, end: bEnd, effects };
  };

  effect(() => {
    const list = evalExpr(listExpr, scope, { $el: el, ctx });
    const items = entries(list);
    const keyOf = (item, index) => {
      if (keyExpr) {
        const s = createScope(indexName ? { [itemName]: item, [indexName]: index } : { [itemName]: item }, scope);
        return `k:${evalExpr(keyExpr, s, { $el: el, ctx })}`;
      }
      return `i:${index}`;
    };
    blocks = reconcileBlocks(parent, end, blocks, items, mountBlock, keyOf);
  });

  return { start, end };
}

// Keyed reconciliation of DOM blocks (ranges between anchors): match by key
// (prefix/suffix sync + key map), then a backwards positioning pass that moves
// only blocks not already immediately before their successor (LIS-equivalent
// minimum moves). Reused blocks keep their live effects; inner parts update
// independently via their own dependencies.
function reconcileBlocks(parent, regionEnd, oldBlocks, items, mountBlock, keyOf) {
  const newKeys = items.map(([item, index]) => keyOf(item, index));
  const oldKeys = oldBlocks.map((b) => b.key);
  const newBlocks = new Array(items.length);
  const used = new Set();

  const adopt = (block, i) => {
    block.item = items[i][0];
    block.index = items[i][1];
    newBlocks[i] = block;
    used.add(block.key);
  };

  let j = 0;
  let oldEnd = oldBlocks.length - 1;
  let newEnd = items.length - 1;

  while (j <= oldEnd && j <= newEnd && oldKeys[j] === newKeys[j]) { adopt(oldBlocks[j], j); j++; }
  while (j <= oldEnd && j <= newEnd && oldKeys[oldEnd] === newKeys[newEnd]) { adopt(oldBlocks[oldEnd], newEnd); oldEnd--; newEnd--; }

  const oldByKey = new Map();
  for (let i = j; i <= oldEnd; i++) oldByKey.set(oldBlocks[i].key, oldBlocks[i]);

  for (let i = j; i <= newEnd; i++) {
    const existing = oldByKey.get(newKeys[i]);
    if (existing && !used.has(newKeys[i])) {
      adopt(existing, i);
    } else {
      const b = mountBlock(items[i][0], items[i][1]);
      b.key = newKeys[i];
      newBlocks[i] = b;
      fineStats.creates++;
    }
  }
  for (let i = j; i <= oldEnd; i++) {
    if (!used.has(oldBlocks[i].key)) disposeBlock(oldBlocks[i]);
  }

  // Backwards positioning: place each block before its (already-placed) successor.
  for (let i = newBlocks.length - 1; i >= 0; i--) {
    const b = newBlocks[i];
    const ref = i + 1 < newBlocks.length ? newBlocks[i + 1].start : regionEnd;
    if (b.end.nextSibling !== ref) {
      const nodes = [b.start, ...regionNodes(b.start, b.end), b.end];
      insertRegion(parent, nodes, ref);
      fineStats.moves++;
    }
  }
  return newBlocks;

  function disposeBlock(b) {
    b.effects.forEach(dispose);
    removeRegion(b.start, b.end);
    b.start.remove(); b.end.remove();
    fineStats.removes++;
  }
}

// ------------------------------------------------------------ marker hydration

// Adopt the SSR DOM in place, guided by comment markers emitted by
// renderWithMarkers(). Leaves/attributes/elements are reused (identity, focus,
// scroll preserved); k-if/k-for regions reuse their markers as block anchors.
// Any structural mismatch throws → mountFine falls back to a full re-render.

const decodeKey = (v) => { try { return decodeURIComponent(v); } catch { return v; } };

function normalizeHydration(nodes) {
  const out = [];
  for (const n of nodes) {
    if (n.children) n.children = normalizeHydration(n.children);
    if (n.type === 'text') {
      if (!n.value) continue;
      if (!n.raw && /^\s+$/.test(n.value)) continue;
      const prev = out[out.length - 1];
      if (prev && prev.type === 'text' && prev.raw === n.raw) prev.value += n.value;
      else out.push({ ...n });
    } else out.push(n);
  }
  return out;
}

function hydrateChildrenCursor(cursor, nodes, scope, ctx) {
  for (const t of nodes) hydrateNode(cursor, t, scope, ctx);
  while (cursor.next) { const n = cursor.next; cursor.next = n.nextSibling; n.remove(); }
}

function hydrateNode(cursor, t, scope, ctx) {
  if (t.type === 'text') {
    const n = cursor.next;
    if (n && n.nodeType === 3) {
      if (n.nodeValue !== t.value) n.nodeValue = t.value;
      cursor.next = n.nextSibling;
    } else {
      cursor.parent.insertBefore(document.createTextNode(t.value), n ?? null);
    }
    return;
  }
  if (t.type === 'comment') {
    const n = cursor.next;
    if (n && n.nodeType === 8) { cursor.next = n.nextSibling; return; }
    cursor.parent.insertBefore(document.createComment(t.value), n ?? null);
    return;
  }
  if (t.type === 'element') {
    if (has(t, 'k-for')) { hydrateFor(cursor, t, scope, ctx); return; }
    if (has(t, 'k-if')) { hydrateIf(cursor, t, scope, ctx); return; }
    hydrateConcrete(cursor, t, scope, ctx);
  }
}

function hydrateElement(cursor, el, scope, ctx) {
  if (has(el, 'k-for')) return hydrateFor(cursor, el, scope, ctx);
  if (has(el, 'k-if')) return hydrateIf(cursor, el, scope, ctx);
  return hydrateConcrete(cursor, el, scope, ctx);
}

function expectComment(cursor, value) {
  const n = cursor.next;
  if (n && n.nodeType === 8 && n.nodeValue === value) { cursor.next = n.nextSibling; return n; }
  return null;
}

function hydrateConcrete(cursor, el, scope, ctx) {
  const n = cursor.next;
  if (n && n.nodeType === 1 && n.tagName.toLowerCase() === el.tag) {
    cursor.next = n.nextSibling;
    const managed = buildElementParts(n, el, scope, ctx);
    if (!managed) hydrateChildrenCursor({ parent: n, next: n.firstChild }, normalizeHydration(el.children), scope, ctx);
    return n;
  }
  return mountConcrete(cursor.parent, el, scope, cursor.next ?? null);
}

function hydrateIf(cursor, el, scope, ctx) {
  const start = expectComment(cursor, 'k-if');
  if (!start) throw new Error('hydration: missing k-if marker');
  const condExpr = dir(el, 'k-if');
  const body = { ...el, attrs: el.attrs.filter((a) => a.name.toLowerCase() !== 'k-if') };
  const cond = !!evalExpr(condExpr, scope, { ctx });
  let mounted = null;
  if (cond) {
    const { effects } = collect(() => hydrateElement(cursor, body, scope, ctx));
    mounted = { effects };
  }
  const end = expectComment(cursor, '/k-if');
  if (!end) throw new Error('hydration: missing /k-if marker');
  effect(() => {
    const show = !!evalExpr(condExpr, scope, { ctx });
    if (show && !mounted) {
      const { effects } = withMountCtx(ctx, () => collect(() => mountConcrete(cursor.parent, body, scope, end)));
      mounted = { effects };
    } else if (!show && mounted) {
      mounted.effects.forEach(dispose);
      removeRegion(start, end);
      mounted = null;
    }
  });
  return start;
}

function hydrateFor(cursor, el, scope, ctx) {
  const forExpr = dir(el, 'k-for');
  const m = FOR_RE.exec(forExpr);
  if (!m) throw new Error(`Invalid k-for syntax: "${forExpr}"`);
  const itemName = m[1] ?? m[3];
  const indexName = m[2];
  const listExpr = m[4];
  const body = { ...el, attrs: el.attrs.filter((a) => a.name.toLowerCase() !== 'k-for') };
  const keyExpr = dir(el, 'k-bind:data-key');
  const start = expectComment(cursor, 'k-for');
  if (!start) throw new Error('hydration: missing k-for marker');

  const bindings = (item, index) => (indexName ? { [itemName]: item, [indexName]: index } : { [itemName]: item });
  const keyOfItem = (item, index) => {
    if (keyExpr) return String(evalExpr(keyExpr, createScope(bindings(item, index), scope), { ctx }));
    return String(index);
  };
  const list = evalExpr(listExpr, scope, { ctx });
  const itemByKey = new Map(entries(list).map(([item, index]) => [keyOfItem(item, index), { item, index }]));

  let end = null;
  const blocks = [];
  for (;;) {
    const node = cursor.next;
    if (node && node.nodeType === 8 && node.nodeValue === '/k-for') { end = node; cursor.next = node.nextSibling; break; }
    const im = node && node.nodeType === 8 && node.nodeValue.startsWith('k-item:') ? node : null;
    if (!im) throw new Error('hydration: missing k-item marker');
    const key = decodeKey(im.nodeValue.slice('k-item:'.length));
    cursor.next = im.nextSibling;
    const found = itemByKey.get(key);
    let effects = [];
    let blockScope = null;
    if (found) {
      blockScope = createScope(bindings(found.item, found.index), scope);
      effects = collect(() => hydrateElement(cursor, body, blockScope, ctx)).effects;
    } else {
      const stale = [];
      while (cursor.next && !(cursor.next.nodeType === 8 && cursor.next.nodeValue === '/k-item')) {
        stale.push(cursor.next); cursor.next = cursor.next.nextSibling;
      }
      stale.forEach((nd) => nd.remove());
    }
    const iend = expectComment(cursor, '/k-item');
    if (!iend) throw new Error('hydration: missing /k-item marker');
    if (found) blocks.push({ key, item: found.item, index: found.index, start: im, end: iend, effects, scope: blockScope });
    else { im.remove(); iend.remove(); }
  }
  if (!end) throw new Error('hydration: missing /k-for marker');

  const mountBlock = (item, index) => {
    const itemScope = createScope(bindings(item, index), scope);
    const bStart = anchor('item');
    const bEnd = anchor('/item');
    const { effects } = withMountCtx(ctx, () => collect(() => {
      cursor.parent.appendChild(bStart);
      mountElement(cursor.parent, body, itemScope);
      cursor.parent.appendChild(bEnd);
    }));
    return { item, index, start: bStart, end: bEnd, effects };
  };

  let current = reconcileBlocks(cursor.parent, end, blocks, entries(list), mountBlock, keyOfItem);
  effect(() => {
    const nextList = evalExpr(listExpr, scope, { ctx });
    current = reconcileBlocks(cursor.parent, end, current, entries(nextList), mountBlock, keyOfItem);
  });
  return start;
}

// ------------------------------------------------------------ boot

const definitions = new Map();
export function defineFine(name, def) {
  definitions.set(name, def);
}
export function bootFine() {
  const payloads = new Map();
  for (const payload of document.querySelectorAll('script[data-kite-state]')) {
    payloads.set(payload.getAttribute('data-kite-state'), payload);
  }
  document.querySelectorAll('[data-kite]').forEach((root) => {
    if (compOf.has(root)) return;
    const name = root.getAttribute('data-kite');
    const payloadEl = payloads.get(root.getAttribute('data-kite-id') ?? name);
    if (!payloadEl) { console.warn(`[kite/fine] no payload for "${name}"`); return; }
    const { template, data, hydrate } = JSON.parse(payloadEl.textContent);
    mountFine(root, template, data, definitions.get(name) ?? {}, hydrate ? { hydrate } : {});
  });
}

if (typeof window !== 'undefined') {
  window.KiteFine = {
    mountFine, bootFine, defineFine, fineStats, resetFineStats,
    store, magic: registerMagic, magics: listMagics,
  };
  // Backward-compatible alias: the coarse runtime was removed, so `Kite.*` now
  // maps to the fine runtime (same API shape: mount/boot/define/stats).
  window.Kite = {
    ...window.KiteFine,
    mount: mountFine, boot: bootFine, define: defineFine,
    stats: fineStats, resetStats: resetFineStats,
  };
}

// ------------------------------------------------------------ events

function controlValue(el) {
  const tag = el.tagName.toLowerCase();
  const type = (el.getAttribute('type') ?? 'text').toLowerCase();
  let value;
  if (tag === 'select') value = el.multiple ? [...el.selectedOptions].map((o) => o.value) : el.value;
  else if (tag === 'input' && type === 'checkbox') value = el.checked;
  else if (tag === 'input' && (type === 'number' || type === 'range')) value = el.value === '' ? null : Number(el.value);
  else value = el.value;
  const mods = (el.getAttribute('data-k-model-mods') ?? '').split(/\s+/).filter(Boolean);
  if (mods.includes('trim') && typeof value === 'string') value = value.trim();
  if (mods.includes('number') && typeof value !== 'boolean') {
    const n = parseFloat(value);
    if (!Number.isNaN(n)) value = n;
  }
  return value;
}
function eventType(el) {
  const tag = el.tagName.toLowerCase();
  const type = (el.getAttribute('type') ?? 'text').toLowerCase();
  const mods = (el.getAttribute('data-k-model-mods') ?? '').split(/\s+/);
  if (tag === 'select' || (tag === 'input' && (type === 'checkbox' || type === 'radio'))) return 'change';
  if (mods.includes('lazy')) return 'change';
  return 'input';
}

function setupDelegation(root, state, comp) {
  const types = new Set();
  root.querySelectorAll('*').forEach((el) => {
    for (const attr of el.attributes) if (attr.name.startsWith('data-k-on-')) types.add(attr.name.slice(10));
    if (el.hasAttribute('data-k-model')) types.add(eventType(el));
  });
  for (const type of types) {
    root.addEventListener(type, (event) => {
      const ctx = compOf.get(root) ?? comp;
      const target = event.target;
      const onEl = target.closest?.(`[data-k-on-${type}]`);
      if (onEl && root.contains(onEl)) {
        try {
          const base = scopeOf.get(onEl) ?? state; // live item scope
          evaluate(onEl.getAttribute(`data-k-on-${type}`), base, { $el: onEl, $event: event, ctx });
        } catch (err) { console.error(`[kite/fine] k-on:${type} failed:`, err); }
      }
      if (type === 'input' || type === 'change') {
        const modelEl = target.closest?.('[data-k-model]');
        if (modelEl && root.contains(modelEl)) {
          try {
            const base = scopeOf.get(modelEl) ?? state;
            evaluate(`${modelEl.getAttribute('data-k-model')} = $value`, createScope({ $value: controlValue(modelEl) }, base), { $el: modelEl, $event: event, ctx });
          } catch (err) { console.error('[kite/fine] k-model failed:', err); }
        }
      }
    });
  }
}