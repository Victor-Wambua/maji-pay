import type { Context } from 'hono';

/**
 * Two ways to carry a cookie. `http` is a normal deployment: `Set-Cookie` with HttpOnly, Secure and SameSite=Strict.
 * `bridge` is the in-page demo: a script cannot read `Set-Cookie` or send `Cookie`, so the page's fetch adapter keeps
 * the jar and passes it in `x-maji-cookie` / `x-maji-set-cookie`. Same names, same lifetimes.
 */
export type CookieMode = 'http' | 'bridge';

export const BRIDGE_REQUEST = 'x-maji-cookie';
export const BRIDGE_RESPONSE = 'x-maji-set-cookie';

export function readCookie(c: Context, mode: CookieMode, name: string): string | undefined {
  const raw = c.req.header(mode === 'bridge' ? BRIDGE_REQUEST : 'cookie') ?? '';
  for (const part of raw.split(';')) {
    const i = part.indexOf('=');
    if (i > 0 && part.slice(0, i).trim() === name) return decodeURIComponent(part.slice(i + 1).trim());
  }
  return undefined;
}

export function writeCookie(
  c: Context,
  mode: CookieMode,
  name: string,
  value: string,
  maxAgeSec: number,
): void {
  if (mode === 'bridge') {
    c.header(BRIDGE_RESPONSE, JSON.stringify({ name, value, maxAge: maxAgeSec }), { append: true });
    return;
  }
  c.header(
    'Set-Cookie',
    `${name}=${encodeURIComponent(value)}; Max-Age=${maxAgeSec}; Path=/; HttpOnly; Secure; SameSite=Strict`,
    { append: true },
  );
}

export const clearCookie = (c: Context, mode: CookieMode, name: string): void =>
  writeCookie(c, mode, name, '', 0);
