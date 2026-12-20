export class NotFound extends Error {
  constructor(pathname: string);
  status: 404;
}
export const toRoute: unique symbol;

export interface LoaderArgs {
  params: Record<string, string>;
  query: Record<string, string>;
  request: Request;
  locale: string | null;
  /** Middleware context, including configured auth and server services. */
  ctx: Record<string, any>;
}
export interface ActionArgs extends LoaderArgs {
  form: URLSearchParams;
}

export interface AuthGuardObject {
  permission?: string;
  any?: string[];
  all?: string[];
}
export type AuthGuard =
  | boolean
  | string[]
  | string
  | AuthGuardObject
  | ((args: { session: any; user: any; url: URL }) => boolean);

export interface PageMeta {
  layout?: 'theme' | 'app' | false;
  stream?: boolean;
  cache?: number | { ttl: number };
  auth?: AuthGuard;
  guest?: boolean;
  headers?: Record<string, string>;
}

export interface RouterAuthOptions {
  secret?: string;
  cookieName?: string;
  loginPath?: string;
  homePath?: string;
  sessionKey?: string;
  userKey?: string;
  getUser?: (session: any, request: Request) => any | Promise<any>;
}
export interface RouterPlugin {
  name?: string;
  middleware?: ((request: Request, info: { pathname: string; params: any; query: Record<string, string>; ctx: Record<string, any> }) => Response | Record<string, any> | Promise<Response | Record<string, any> | undefined> | undefined) | { path: string; handler: (...args: any[]) => any };
  options?: Record<string, any>;
  /** Non-enumerable services exposed to loaders and actions outside page cache keys. */
  serverContext?: Record<string, unknown>;
  /** Called once when the router closes. */
  close?: () => void | Promise<void>;
  respond?: (response: Response, info: {
    request: Request;
    method: string;
    pathname: string;
    query: Record<string, string>;
    status: number;
    headers: Record<string, string>;
    requestHeaders: Record<string, string>;
    ctx: Record<string, any>;
  }) => Response | Record<string, string> | undefined | Promise<Response | Record<string, string> | undefined>;
}

export interface CreateRouterOptions {
  root: string;
  theme?: string;
  themeQuery?: boolean;
  /** Reuse template sources, parsed trees, and layout lookups during rendering. */
  cacheTemplates?: boolean;
  middleware?: RouterPlugin['middleware'][];
  plugins?: Array<RouterPlugin | (() => RouterPlugin)>;
  auth?: RouterAuthOptions | Record<string, any> | null;
  csrf?: { secret?: string; field?: string; header?: string; dataKey?: string; sessionKey?: string } | Record<string, any> | null;
  security?: { headers?: Record<string, string> } | null;
  i18n?: {
    locales?: string[];
    defaultLocale?: string;
    messages?: Record<string, Record<string, any>> | ((locale: string) => Record<string, any>);
  } | null;
  cacheStore?: {
    get(key: string): Promise<{ html: string; expires: number } | null> | { html: string; expires: number } | null;
    set(key: string, value: { html: string; expires: number }): Promise<void> | void;
    clear?(): Promise<void> | void;
  } | null;
  /** Opt-in React islands adapter config (normally supplied by reactIslands()). */
  react?: {
    components: Record<string, any>;
    prefix?: string;
  } | null;
}

export interface Router {
  routes: Array<{
    path: string;
    params: string[];
    htmlPath: string;
    loaderFile: string | null;
    actionFile: string | null;
    islandsFile: string | null;
    pageFile: string | null;
    pageMeta?: PageMeta;
  }>;
  handle(request: Request): Promise<Response>;
  render404(pathname: string): Promise<Response>;
  clearCache(): Promise<void>;
  close(): Promise<void>;
}

export function createRouter(options: CreateRouterOptions): Promise<Router>;
