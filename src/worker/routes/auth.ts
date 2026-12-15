import { Hono } from 'hono';
import type { Env } from '../env';
import { APP_NAME } from '../../shared/brand';
import { googleRoutes } from '../auth/google';
import { takeReturnTo } from '../auth/return-to';
import { turnstileKeys, turnstilePasses } from '../auth/turnstile';
import { getSetting } from '../settings';
import { isLinkValid, normalizeEmail, requestLink, verifyLink } from '../auth/magic';
import {
  clearSessionCookie,
  createSession,
  destroySession,
  sessionCookieValue,
  setSessionCookie,
  type AppEnv,
} from '../auth/session';

// Public: no session needed.
export const authRoutes = new Hono<{ Bindings: Env }>();

authRoutes.route('/google', googleRoutes);

authRoutes.post('/link', async (c) => {
  const body = (await c.req.json().catch(() => null)) as { email?: unknown; turnstileToken?: unknown } | null;
  const email = normalizeEmail(body?.email);
  if (!email) return c.json({ error: 'invalid_email' }, 400);
  const ip = c.req.header('cf-connecting-ip') ?? 'unknown';
  if (!(await turnstilePasses(c.env, body?.turnstileToken, ip))) return c.json({ error: 'turnstile_failed' }, 403);
  const result = await requestLink(c.env, email, ip, new URL(c.req.url).origin);
  if (result === 'limited') return c.json({ error: 'rate_limited' }, 429);
  if (result === 'failed') return c.json({ error: 'email_failed' }, 503);
  return c.json({ ok: true });
});

// What the sign-in screen needs to know before it draws: which options are switched on.
authRoutes.get('/options', async (c) => {
  const google = Boolean((await getSetting(c.env.DB, 'google_client_id')) && (await getSetting(c.env.DB, 'google_client_secret')));
  const turnstile = await turnstileKeys(c.env.DB);
  return c.json(turnstile ? { google, turnstileSiteKey: turnstile.siteKey } : { google });
});

const esc = (v: string) =>
  v.replace(/[&<>"']/g, (ch) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' })[ch]!);

function page(title: string, body: string): string {
  return `<!doctype html><html lang="en"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1">` +
    `<title>${esc(title)}</title></head><body style="font-family:system-ui,sans-serif;max-width:28rem;margin:4rem auto;padding:0 1rem">` +
    `<h1>${esc(APP_NAME)}</h1>${body}</body></html>`;
}

const BAD_LINK = page(
  'Link not valid',
  `<p>This sign-in link is not valid. It may have expired or already been used.</p><p><a href="/signin">Get a new link</a></p>`,
);

const PAGE_HEADERS = {
  'content-type': 'text/html; charset=utf-8',
  'cache-control': 'no-store',
  'referrer-policy': 'same-origin',
};

// Step 1: opening the link only shows a button. It does not use up the token, so a mail
// scanner that fetches the link cannot burn it.
authRoutes.get('/verify', async (c) => {
  const token = c.req.query('token') ?? '';
  if (!(await isLinkValid(c.env.DB, token))) {
    return c.html(BAD_LINK, 400, PAGE_HEADERS);
  }
  return c.html(
    page(
      'Sign in',
      `<form method="post" action="/api/auth/verify"><input type="hidden" name="token" value="${esc(token)}">` +
        `<button type="submit" style="min-height:44px;padding:0 1.5rem;font-size:1rem">Sign in</button></form>`,
    ),
    200,
    PAGE_HEADERS,
  );
});

// Step 2: the button posts the token. This uses it up and starts the session.
authRoutes.post('/verify', async (c) => {
  let token = '';
  const isJson = (c.req.header('content-type') ?? '').includes('application/json');
  if (isJson) {
    const body = (await c.req.json().catch(() => null)) as { token?: unknown } | null;
    token = typeof body?.token === 'string' ? body.token : '';
  } else {
    const form = await c.req.parseBody().catch(() => ({}) as Record<string, unknown>);
    token = typeof form.token === 'string' ? form.token : '';
  }
  const userId = await verifyLink(c.env.DB, token);
  if (!userId) return isJson ? c.json({ error: 'invalid_token' }, 400) : c.html(BAD_LINK, 400, PAGE_HEADERS);
  setSessionCookie(c, await createSession(c.env.DB, userId));
  return c.redirect(takeReturnTo(c), 302);
});

authRoutes.post('/logout', async (c) => {
  const raw = sessionCookieValue(c);
  if (raw) await destroySession(c.env.DB, raw);
  clearSessionCookie(c);
  return c.json({ ok: true });
});

// Behind requireUser.
export const meRoutes = new Hono<AppEnv>();

meRoutes.get('/me', (c) => {
  const { id, email, companyId, isAdmin } = c.var.user;
  return c.json({ id, email, companyId, isAdmin });
});
