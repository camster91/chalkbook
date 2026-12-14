// Where to send the browser after sign-in. Only the OAuth consent page (/authorize) is ever a
// return target: a signed-out visit there saves its own path and query in a short-lived cookie,
// and the sign-in that follows (magic link or Google) goes back to it. A link opened on another
// device has no cookie and lands on /.
import type { Context } from 'hono';
import { deleteCookie, getCookie, setCookie } from 'hono/cookie';

export const RETURN_COOKIE = 'cb_return';
const RETURN_SECONDS = 600;
const RETURN_PATH = '/authorize';

export function saveReturnTo(c: Context, url: string): void {
  const u = new URL(url);
  setCookie(c, RETURN_COOKIE, `${u.pathname}${u.search}`, {
    httpOnly: true,
    secure: true,
    sameSite: 'Lax',
    path: '/',
    maxAge: RETURN_SECONDS,
  });
}

// A same-origin /authorize path with its query, or null. No backslashes, control characters
// or protocol-relative "//" forms.
export function safeReturnTo(value: string | undefined, origin: string): string | null {
  if (!value || !value.startsWith('/') || value.startsWith('//')) return null;
  if (/[\\\u0000-\u001f\u007f]/.test(value)) return null;
  let u: URL;
  try {
    u = new URL(value, origin);
  } catch {
    return null;
  }
  if (u.origin !== origin || u.pathname !== RETURN_PATH) return null;
  return `${u.pathname}${u.search}`;
}

// Reads and clears the cookie; returns where to redirect after a successful sign-in.
export function takeReturnTo(c: Context): string {
  const value = getCookie(c, RETURN_COOKIE);
  if (value === undefined) return '/';
  deleteCookie(c, RETURN_COOKIE, { path: '/', secure: true });
  return safeReturnTo(value, new URL(c.req.url).origin) ?? '/';
}
