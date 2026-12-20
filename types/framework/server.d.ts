import type { CreateRouterOptions } from './router.js';
export interface WebSocketOptions {
  path?: string;
  identify?: (request: Request) => any | Promise<any>;
  open?(ws: any): void;
  message?(ws: any, message: string | Uint8Array): void;
  close?(ws: any, code: number, reason: string): void;
  drain?(ws: any): void;
}
export interface StartOptions extends CreateRouterOptions {
  port?: number;
  dev?: boolean;
  compression?: boolean;
  /**
   * Bundle requested page `.islands.js` entries on demand (TSX/JSX,
   * app-installed react/react-dom, `kiteframe/react/client`, local imports).
   * Static export always bundles client entries regardless of this flag.
   */
  clientBundle?: boolean;
  websocket?: WebSocketOptions;
}
export function start(options: StartOptions): Promise<{
  port: number;
  stop(force?: boolean): Promise<void>;
  upgrade?: (request: Request, data?: any) => boolean;
}>;
