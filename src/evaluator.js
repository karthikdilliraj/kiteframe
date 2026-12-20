// Expression evaluation with lexical scope chains.
// Scopes are objects linked via the prototype chain, so a nested k-data scope
// can read its own keys and fall through to parent scopes. `$parent` is exposed
// for explicit disambiguation.
//
// Expressions run inside `with (sandbox)` where the sandbox Proxy claims every
// identifier exists, so lookups resolve against the scope chain first and a
// small whitelist of safe globals second. `process`, `require`, `globalThis`,
// etc. resolve to `undefined`. This is a convenience sandbox for developer-
// authored templates, NOT a security boundary for untrusted template authors.

import { withMagics, hasMagic } from './magics.js';

const SAFE_GLOBALS = {
  Math, JSON, Date, Number, String, Boolean, Array, Object, RegExp,
  parseInt, parseFloat, isNaN, encodeURIComponent, decodeURIComponent,
};

const compiled = new Map();

// Shared expression-evaluation counter (used by benchmarks to compare runtimes).
export const evalStats = { count: 0 };

function compile(expression) {
  let fn = compiled.get(expression);
  if (!fn) {
    fn = new Function('$scope', `with ($scope) { return (${expression}); }`);
    compiled.set(expression, fn);
  }
  return fn;
}

function defineLocal(scope, key, value) {
  Object.defineProperty(scope, key, { value, writable: true, enumerable: true, configurable: true });
}

export function createScope(data = {}, parent = null) {
  if (parent === null) {
    // Root scope delegates to `data` without copying its keys, so reads AND
    // writes reach the underlying object — required for client reactivity
    // (k-model write-back). Nested scopes below still copy their own data.
    return Object.create(data);
  }
  const scope = Object.create(parent);
  // Define OWN properties explicitly rather than Object.assign: when `parent`
  // is a reactive Proxy (client runtime), Object.assign would delegate [[Set]]
  // to the proxy's set trap and write into the parent instead of the scope.
  for (const [key, value] of Object.entries(data)) defineLocal(scope, key, value);
  Object.defineProperty(scope, '$parent', { value: parent, enumerable: false });
  return scope;
}

// The compiled loop already has its bindings, so it can skip allocating a
// temporary data object and enumerating its entries for each row.
export function createItemScope(parent, itemName, value, indexName, index) {
  const scope = Object.create(parent);
  defineLocal(scope, itemName, value);
  if (indexName !== null) defineLocal(scope, indexName, index);
  Object.defineProperty(scope, '$parent', { value: parent, enumerable: false });
  return scope;
}

export function makeSandbox(scope) {
  return new Proxy(scope, {
    has: () => true,
    get(target, key) {
      if (key === Symbol.unscopables) return undefined;
      if (key in target) return target[key];
      if (typeof key === 'string' && key.startsWith('$')) {
        if (!hasMagic(key)) warnUnknownMagic(key);
        return undefined;
      }
      return SAFE_GLOBALS[key];
    },
    // Forward assignments down the scope chain to whichever object owns the
    // key, so writes reach the reactive state (client k-model) instead of
    // creating a shadow property on the scope. Stops before Object.prototype.
    set(target, key, value) {
      let obj = target;
      while (obj && obj !== Object.prototype) {
        if (Object.prototype.hasOwnProperty.call(obj, key)) {
          obj[key] = value;
          return true;
        }
        obj = Object.getPrototypeOf(obj);
      }
      target[key] = value; // brand-new key: scope-local
      return true;
    },
  });
}

// Raw compiled expression: (sandbox) => value. Throws SyntaxError on bad source.
export function compileExpression(expression) {
  return compile(expression);
}

const warnedMagics = new Set();
function warnUnknownMagic(name) {
  if (warnedMagics.has(name)) return;
  warnedMagics.add(name);
  console.warn(`[kite] unknown magic ${name} — register it with registerMagic('${name.slice(1)}', fn)`);
}

export function evaluate(expression, scope, extra) {
  evalStats.count++;
  try {
    return compile(expression)(makeSandbox(withMagics(scope, extra)));
  } catch (err) {
    throw new Error(`Expression failed: ${expression.trim()} → ${err.message}`);
  }
}