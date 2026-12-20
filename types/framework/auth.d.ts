export const AUTH_DEFAULTS: {
  cookieName: string; loginPath: string; homePath: string;
  sessionKey: string; userKey: string; maxAge: number;
};
export function sign(payload: Record<string, any>, secret: string): string;
export function verify(token: string | undefined, secret: string, nowSec?: number): Record<string, any> | null;
export function parseCookies(header: string | null | undefined): Record<string, string>;
export function getCookie(request: Request, name?: string): string | undefined;
export function beginSession(user: Record<string, any>, opts?: {
  secret: string;
  cookieName?: string;
  maxAge?: number;
  include?: Record<string, any> | null;
  path?: string;
  sameSite?: 'Lax' | 'Strict' | 'None';
  httpOnly?: boolean;
  secure?: boolean;
}): { token: string; header: string };
export function endSession(cookieName?: string, path?: string): string;
