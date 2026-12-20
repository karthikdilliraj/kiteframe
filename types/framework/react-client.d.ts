export type ReactIslandComponent =
  | ((props: Record<string, any>) => unknown)
  | object;

/**
 * Register a client React component for roots emitted by the server adapter
 * (`k-react="Name"` server-rendered + hydrated, or `k-react-client` for a
 * client-only createRoot mount). Call before `bootReact()`.
 */
export function defineReactIsland(name: string, component: ReactIslandComponent): void;

/**
 * Scan `[data-kite-react]` mount nodes, read their JSON payload, and mount each
 * once: `hydrateRoot` for server-rendered islands, `createRoot` for
 * client-only ones. Repeated calls are idempotent and never remount a root.
 */
export function bootReact(): void;
