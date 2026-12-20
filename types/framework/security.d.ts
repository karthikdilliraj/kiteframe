export const SECURITY_DEFAULTS: Record<string, string>;
export function safeRedirect(to: unknown, fallback?: string): string;
export function rateLimit(opts?: {
  windowMs?: number;
  max?: number;
  key?: (req: Request) => string | string;
  now?: () => number;
  message?: string;
  store?: {
    get(key: string): Promise<{ count: number; resetAt: number } | null> | { count: number; resetAt: number } | null;
    set(key: string, value: { count: number; resetAt: number }): Promise<void> | void;
  } | null;
}): (req: Request, info?: any) => Promise<Response | undefined>;
