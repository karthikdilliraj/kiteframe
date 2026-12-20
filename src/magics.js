// $ magics — built-in and user-registered values injected into every expression
// evaluated inside a component (the fine runtime). A magic is just an extra
// scope variable resolved lazily via a getter, so registering one is a one-liner:
//
//   registerMagic('now', () => Date.now());        // then use  $now
//   registerMagic('format', (ctx, extra) => (n) => n.toLocaleString());
//
// Factories receive (ctx, extra):
//   ctx   — the component: { root, state, refs, id, store, watch }
//   extra — the current evaluation: { $el, $event }
//
// Built-ins: $el $event $root $data $refs $id $store $nextTick $dispatch $watch
// ($parent is provided by the scope chain, not here.)

const registry = new Map();

export function registerMagic(name, factory) {
  if (typeof factory !== 'function') throw new Error('magic factory must be a function');
  const key = name.startsWith('$') ? name : `$${name}`;
  registry.set(key, factory);
  return key;
}

export function unregisterMagic(name) {
  registry.delete(name.startsWith('$') ? name : `$${name}`);
}

export function listMagics() {
  return [...registry.keys()];
}

export function hasMagic(name) {
  const key = name.startsWith('$') ? name : `$${name}`;
  return registry.has(key);
}

// Compose the magic values as a non-enumerable layer over `scope`. Returns the
// scope unchanged when no component context is supplied (SSR, unit tests).
export function withMagics(scope, extra) {
  const ctx = extra && extra.ctx;
  if (!ctx) return scope;
  const layer = Object.create(scope);
  for (const [key, factory] of registry) {
    Object.defineProperty(layer, key, {
      configurable: true,
      enumerable: false,
      get() { return factory(ctx, extra); },
    });
  }
  return layer;
}

registerMagic('el', (ctx, extra) => extra?.$el ?? null);
registerMagic('event', (ctx, extra) => extra?.$event);
registerMagic('root', (ctx) => ctx.root ?? null);
registerMagic('data', (ctx) => ctx.state);
registerMagic('refs', (ctx) => ctx.refs ?? {});
registerMagic('id', (ctx) => ctx.id);
registerMagic('store', (ctx) => ctx.store);
registerMagic('nextTick', () => () => Promise.resolve());
registerMagic('dispatch', (ctx, extra) => (name, detail) => {
  const target = extra?.$el ?? ctx.root;
  target?.dispatchEvent(new CustomEvent(name, { detail, bubbles: true }));
  return true;
});
registerMagic('watch', (ctx, extra) => (expr, cb) => ctx.watch?.(expr, cb, extra));