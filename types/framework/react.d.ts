export type ReactIslandComponent =
  | ((props: Record<string, any>) => unknown)
  | object;

export interface ReactIslandsOptions {
  /** Server components keyed by the name used in `k-react="Name"`. */
  components?: Record<string, ReactIslandComponent>;
  /** Prefix for mount ids and React identifierPrefix values. Default `kite-react`. */
  prefix?: string;
}

export interface ReactIslandsPlugin {
  name: string;
  options: {
    react: {
      components: Record<string, ReactIslandComponent>;
      prefix: string;
    };
  };
}

/**
 * Opt-in adapter plugin. Contributes the router's `react` option so
 * `<div k-react="Name" k-with="{ ... }">` renders on the server and hydrates
 * with app-installed `react` / `react-dom`. React is never a framework
 * dependency and is loaded lazily only when a React island renders.
 *
 * Register it from `plugins/react.js` so the live server and static export
 * both discover it. Add `clientBundle: true` to `start()` for live serving of
 * client entries that import TSX or bare packages.
 */
export function reactIslands(options?: ReactIslandsOptions): ReactIslandsPlugin;
