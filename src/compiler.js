// The template compiler — lit-html's "compile once, evaluate the holes" idea
// taken to its conclusion for SSR.
//
// compile(template) parses the template ONCE and emits a JavaScript function
// (data) => html. Static markup is baked into string literals; each k-*
// directive becomes inline code:
//
//   k-data  → a new scope (one sandbox Proxy per scope, shared by all its
//             expressions — no per-expression Proxy allocation)
//   k-for   → a for..of loop with an item scope
//   k-if    → an if guard around the element's output
//   k-text  → $h.text(expr)        k-html → $h.html(expr, scope)
//   k-slot  → $h.html(expr, scope) with no wrapper element (sibling splice)
//   k-bind  → $h.attr(name, expr)  k-show → $h.style(base, expr)
//   k-class → $h.cls(base, expr)
//
// Expressions are interned into a table ($e) of precompiled, sandboxed
// functions, so render time is just: call holes, push strings, join. No tree
// walk, no cloning, no serialization pass.
//
// Directive semantics and processing order match directives.js (the tree
// patcher); test/compiled.test.js differentially verifies the two paths.

import { parse } from './parser.js';
import { createScope, createItemScope, makeSandbox, compileExpression } from './evaluator.js';
import { patch } from './directives.js';
import { serialize, escapeText, escapeAttr } from './serializer.js';

const FOR_RE = /^\s*(?:\(\s*([\w$]+)\s*,\s*([\w$]+)\s*\)|([\w$]+))\s+in\s+([\s\S]+)$/;
const BIND_PREFIX = 'k-bind:';

const attrString = (attr) =>
  attr.value === '' ? ` ${attr.name}` : ` ${attr.name}="${escapeAttr(attr.value)}"`;

// Runtime helpers shared by every compiled template.
const helpers = {
  scope: createScope,
  itemScope: createItemScope,
  proxy: makeSandbox,
  data(value, parent, expr) {
    if (value === null || typeof value !== 'object') {
      throw new Error(`k-data expects an object expression, got: ${expr}`);
    }
    return createScope(value, parent);
  },
  entries(list, expr) {
    if (Array.isArray(list)) return list.map((value, index) => [value, index]);
    if (list && typeof list === 'object') return Object.entries(list).map(([key, value]) => [value, key]);
    if (list === null || list === undefined) return [];
    throw new Error(`k-for expects an array or object: "${expr}"`);
  },
  text(value) {
    return escapeText(String(value ?? ''));
  },
  modelValue(value) {
    const s = String(value ?? '');
    return s === '' ? ' value' : ` value="${escapeAttr(s)}"`;
  },
  modelChecked(value) {
    return value ? ' checked' : '';
  },
  modelRadio(value, own) {
    return String(value ?? '') === own ? ' checked' : '';
  },
  modelOption(optValue, modelValue, multiple) {
    const selected = multiple
      ? (Array.isArray(modelValue) ? modelValue.map(String) : []).includes(optValue)
      : String(modelValue ?? '') === optValue;
    return selected ? ' selected' : '';
  },
  itemMarker(key) {
    return `<!--k-item:${encodeURIComponent(String(key)).replace(/-/g, '%2D')}-->`;
  },
  scopeData(data) {
    if (!data || Object.keys(data).length === 0) return '';
    try {
      return ` data-k-scope="${escapeAttr(JSON.stringify(data))}"`;
    } catch {
      return '';
    }
  },
  attr(name, value) {
    if (value === null || value === undefined || value === false) return '';
    if (value === true) return ` ${name}`;
    return ` ${name}="${escapeAttr(String(value))}"`;
  },
  style(base, visible) {
    if (visible) return base ? ` style="${escapeAttr(base)}"` : '';
    const cleaned = base.replace(/display\s*:[^;]*;?/gi, '').trim().replace(/;$/, '');
    const value = cleaned ? `${cleaned}; display: none` : 'display: none';
    return ` style="${escapeAttr(value)}"`;
  },
  cls(base, toggles) {
    const classes = new Set(base ? base.split(/\s+/).filter(Boolean) : []);
    for (const [name, on] of Object.entries(toggles ?? {})) {
      if (on) name.split(/\s+/).forEach((n) => n && classes.add(n));
    }
    return classes.size ? ` class="${escapeAttr([...classes].join(' '))}"` : '';
  },
  // k-html fragments are data-dependent, so they go through the tree path.
  html(value, scope) {
    const tree = parse(String(value ?? ''));
    tree.children = patch(tree.children, scope);
    return serialize(tree);
  },
};

export function compile(template, options = {}) {
  const markers = !!options.markers;
  // Only event bindings read the separate snapshot of loop locals. A text
  // match is enough here since false positives merely keep the snapshot.
  const needsEventLocals = /k-on:/i.test(template);
  const tree = parse(template);
  const exprTable = [];
  const exprIndex = new Map();
  let varCounter = 0;
  let body = '';

  // Intern an expression into the table; return its reference code ($e[i]).
  const expr = (source) => {
    let i = exprIndex.get(source);
    if (i === undefined) {
      i = exprTable.length;
      exprIndex.set(source, i);
      let raw;
      try {
        raw = compileExpression(source);
      } catch (err) {
        throw new Error(`Expression failed: ${source.trim()} → ${err.message}`);
      }
      exprTable.push((sandbox) => {
        try {
          return raw(sandbox);
        } catch (err) {
          throw new Error(`Expression failed: ${source.trim()} → ${err.message}`);
        }
      });
    }
    return `$e[${i}]`;
  };

  const push = (code) => { body += `$o.push(${code});\n`; };
  const lit = (value) => push(JSON.stringify(value));

  const newScope = (initCode) => {
    const n = ++varCounter;
    body += `const s${n} = ${initCode};\nconst p${n} = $h.proxy(s${n});\n`;
    return { s: `s${n}`, p: `p${n}` };
  };

  function compileChildren(children, cur, modelCtx = null, localsCode = null) {
    for (const node of children) {
      if (node.type === 'text') {
        // Marker mode normalizes formatting whitespace (matches the client walk).
        if (markers && !node.raw && /^\s+$/.test(node.value)) continue;
        lit(node.raw ? node.value : escapeText(node.value));
      }
      else if (node.type === 'comment') lit(`<!--${node.value}-->`);
      else if (node.type === 'doctype') lit(node.value);
      else if (node.type === 'element') compileElement(node, cur, modelCtx, localsCode);
    }
  }

  function compileElement(el, cur, modelCtx = null, localsCode = null) {
    let localScope = localsCode;
    const hasKOn = el.attrs.some((a) => a.name.toLowerCase().startsWith('k-on:'));
    const find = (name) => el.attrs.find((a) => a.name.toLowerCase() === name);
    const val = (name) => find(name)?.value;

    if (find('k-react') !== undefined) {
      throw new Error('k-react islands render through the tree path with the Kiteframe router and reactIslands() adapter');
    }

    const dataExpr = val('k-data');
    const forExpr = val('k-for');
    const ifExpr = val('k-if');
    const textExpr = val('k-text');
    const htmlExpr = val('k-html');
    const slotExpr = val('k-slot');
    const showExpr = val('k-show');
    const classExpr = val('k-class');
    const modelAttr = el.attrs.find((a) => {
      const l = a.name.toLowerCase();
      return l === 'k-model' || l.startsWith('k-model.');
    });
    const modelExpr = modelAttr?.value;

    // k-model control kind (input/textarea/select only).
    let modelKind = null;
    if (modelExpr !== undefined && slotExpr === undefined) {
      if (el.tag === 'textarea') modelKind = 'textarea';
      else if (el.tag === 'select') modelKind = find('multiple') !== undefined ? 'select-multiple' : 'select';
      else if (el.tag === 'input') {
        const type = (find('type')?.value ?? 'text').toLowerCase();
        modelKind = type === 'checkbox' ? 'checked' : type === 'radio' ? 'radio' : 'value';
      } else {
        throw new Error(`k-model supports <input>, <textarea> and <select> only (got <${el.tag}>)`);
      }
    }

    // An <option> inside a k-model <select> gets a dynamic `selected` attribute.
    const optionValue = modelCtx && el.tag === 'option'
      ? (find('value')?.value ?? el.children.map((c) => (c.type === 'text' ? c.value : '')).join(''))
      : null;

    // Dynamic attribute targets (last k-bind per target wins).
    const bindByTarget = new Map();
    for (const a of el.attrs) {
      if (a.name.toLowerCase().startsWith(BIND_PREFIX)) {
        bindByTarget.set(a.name.slice(BIND_PREFIX.length).toLowerCase(), a);
      }
    }
    const binds = [...bindByTarget.values()];
    const dynamicTargets = new Set(binds.map((a) => a.name.slice(BIND_PREFIX.length).toLowerCase()));
    if (showExpr !== undefined) dynamicTargets.add('style');
    if (classExpr !== undefined) dynamicTargets.add('class');
    if (modelKind === 'value') dynamicTargets.add('value');
    if (modelKind === 'checked' || modelKind === 'radio') dynamicTargets.add('checked');
    if (modelCtx && el.tag === 'option') dynamicTargets.add('selected');

    const staticAttrs = [];
    for (const a of el.attrs) {
      const lower = a.name.toLowerCase();
      if (lower === 'k-model' || lower.startsWith('k-model.')) {
        staticAttrs.push({ name: 'data-k-model', value: a.value });
        const mods = lower.split('.').slice(1).filter(Boolean);
        if (mods.length) staticAttrs.push({ name: 'data-k-model-mods', value: mods.join(' ') });
      } else if (lower.startsWith('k-on:')) {
        // k-on:event → data-k-on-event (expression kept verbatim for the client).
        staticAttrs.push({ name: `data-k-on-${a.name.slice('k-on:'.length)}`, value: a.value });
      } else if (!lower.startsWith('k-') && !dynamicTargets.has(lower)) {
        staticAttrs.push(a);
      }
    }
    const prefix = `<${el.tag}${staticAttrs.map(attrString).join('')}`;
    const closing = el.void ? '' : `</${el.tag}>`;
    const baseStyle = find('style')?.value ?? '';
    const baseClass = find('class')?.value ?? '';

    const emitDynamicAttrs = () => {
      for (const a of binds) {
        const target = a.name.slice(BIND_PREFIX.length);
        push(`$h.attr(${JSON.stringify(target)}, ${expr(a.value)}(${cur.p}))`);
      }
      if (showExpr !== undefined) push(`$h.style(${JSON.stringify(baseStyle)}, ${expr(showExpr)}(${cur.p}))`);
      if (classExpr !== undefined) push(`$h.cls(${JSON.stringify(baseClass)}, ${expr(classExpr)}(${cur.p}))`);
      if (modelKind === 'value') push(`$h.modelValue(${expr(modelExpr)}(${cur.p}))`);
      else if (modelKind === 'checked') push(`$h.modelChecked(${expr(modelExpr)}(${cur.p}))`);
      else if (modelKind === 'radio') push(`$h.modelRadio(${expr(modelExpr)}(${cur.p}), ${JSON.stringify(find('value')?.value ?? '')})`);
      if (modelCtx && el.tag === 'option') push(`$h.modelOption(${JSON.stringify(optionValue)}, ${modelCtx.code}, ${modelCtx.multiple})`);
      if (hasKOn && localScope) push(`$h.scopeData(${localScope})`);
    };

    // 1. k-data — new scope for this element and its descendants.
    if (dataExpr !== undefined) {
      cur = newScope(`$h.data(${expr(dataExpr)}(${cur.p}), ${cur.s}, ${JSON.stringify(dataExpr)})`);
    }

    // 2. k-for — wrap everything below in a loop with an item scope.
    if (forExpr !== undefined) {
      const m = FOR_RE.exec(forExpr);
      if (!m) throw new Error(`Invalid k-for syntax: "${forExpr}" (expected "item in list")`);
      const itemName = m[1] ?? m[3];
      const indexName = m[2];
      const id = ++varCounter;
      if (markers) lit('<!--k-for-->');
      body += `for (const [v${id}, k${id}] of $h.entries(${expr(m[4])}(${cur.p}), ${JSON.stringify(forExpr)})) {\n`;
      const itemKey = JSON.stringify(itemName);
      const indexKey = indexName ? JSON.stringify(indexName) : 'null';
      cur = newScope(`$h.itemScope(${cur.s}, ${itemKey}, v${id}, ${indexKey}, k${id})`);
      if (needsEventLocals) {
        const bindings = indexName ? `{ ${itemKey}: v${id}, ${indexKey}: k${id} }` : `{ ${itemKey}: v${id} }`;
        const lid = ++varCounter;
        body += `const l${lid} = Object.assign({}, ${localScope ?? '{}'}, ${bindings});\n`;
        localScope = `l${lid}`;
      }
      if (markers) {
        const keyAttr = el.attrs.find((a) => a.name.toLowerCase() === 'k-bind:data-key');
        push(`$h.itemMarker(${keyAttr ? `${expr(keyAttr.value)}(${cur.p})` : `k${id}`})`);
      }
    }

    // 3. k-if — guard the element's output.
    if (ifExpr !== undefined) {
      if (markers) lit('<!--k-if-->');
      body += `if (${expr(ifExpr)}(${cur.p})) {\n`;
    }

    // 4. Tag + content.
    if (slotExpr !== undefined) {
      // k-slot emits a fragment in place of the element.
      push(`$h.html(${expr(slotExpr)}(${cur.p}), ${cur.s})`);
    } else if (el.void) {
      lit(prefix);
      emitDynamicAttrs();
      lit('>');
    } else if (textExpr !== undefined) {
      lit(prefix);
      emitDynamicAttrs();
      lit('>');
      push(`$h.text(${expr(textExpr)}(${cur.p}))`);
      lit(closing);
    } else if (htmlExpr !== undefined) {
      lit(prefix);
      emitDynamicAttrs();
      lit('>');
      push(`$h.html(${expr(htmlExpr)}(${cur.p}), ${cur.s})`);
      lit(closing);
    } else if (modelKind === 'textarea') {
      lit(prefix);
      emitDynamicAttrs();
      lit('>');
      push(`$h.text(${expr(modelExpr)}(${cur.p}))`);
      lit(closing);
    } else if (modelKind === 'select' || modelKind === 'select-multiple') {
      const mid = ++varCounter;
      body += `const m${mid} = ${expr(modelExpr)}(${cur.p});\n`;
      lit(prefix);
      emitDynamicAttrs();
      lit('>');
      compileChildren(el.children, cur, { code: `m${mid}`, multiple: modelKind === 'select-multiple' }, localScope);
      lit(closing);
    } else {
      lit(prefix);
      emitDynamicAttrs();
      lit('>');
      compileChildren(el.children, cur, null, localScope);
      lit(closing);
    }

    if (ifExpr !== undefined) {
      body += '}\n';
      if (markers) lit('<!--/k-if-->');
    }
    if (forExpr !== undefined) {
      if (markers) lit('<!--/k-item-->');
      body += '}\n';
      if (markers) lit('<!--/k-for-->');
    }
  }

  body = '';
  const root = newScope('$h.scope(data ?? {})');
  compileChildren(tree.children, root);

  // The emitted function pushes chunks into an injected sink ($o): an array for
  // normal render (joined afterwards), or a streaming sink for chunked output.
  const fn = new Function('$h', '$e', '$o', 'data', body);
  return { run: (data, sink) => fn(helpers, exprTable, sink, data) };
}