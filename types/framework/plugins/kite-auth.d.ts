import type { RouterPlugin } from '../router.js';
export function kiteAuth(opts?: {
  secret?: string;
  getUser?: (session: any, request: Request) => any | Promise<any>;
  cookieName?: string;
  loginPath?: string;
  homePath?: string;
  csrf?: boolean | Record<string, any>;
}): RouterPlugin;
export function requireAuth(opts?: { loginPath?: string }): (req: Request, info: any) => Promise<Response | undefined>;
export function requireRole(roles: string[], opts?: { homePath?: string }): (req: Request, info: any) => Promise<Response | undefined>;
