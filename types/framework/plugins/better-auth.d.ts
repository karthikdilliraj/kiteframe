import type { RouterPlugin } from '../router.js';
export function betterAuth(authInstance: {
  handler(request: Request): Promise<Response> | Response;
  api?: { getSession?(args: { headers: Headers }): Promise<{ session: any; user: any } | null> };
}, opts?: { mountPath?: string }): RouterPlugin;
