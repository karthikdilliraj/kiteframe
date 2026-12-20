export const CSRF_DEFAULTS: { field: string; header: string; dataKey: string; sessionKey: string };
export function csrfToken(rawSessionToken: string | null | undefined, secret: string): string;
export function csrfMatches(rawSessionToken: string | null | undefined, secret: string, provided: string | null | undefined): boolean;
