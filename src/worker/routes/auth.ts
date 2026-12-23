import { Hono } from 'hono';
import type { Env } from '../env';
import { APP_NAME } from '../../shared/brand';
import { googleRoutes } from '../auth/google';
import { takeReturnTo } from '../auth/return-to';
import { turnstileKeys, turnstilePasses } from '../auth/turnstile';
import { getSetting } from '../settings';
import { linkEmail, normalizeEmail, requestLink, verifyLink } from '../auth/magic';
import { reviewTokenWorks, reviewUserId } from '../auth/review';
import {
  clearSessionCookie,
  createSession,
  destroySession,
  readSession,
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

// The app's look in a few lines (the page is served before the app loads): its green, a card,
// a large button. Fixed CSS, no user text.
const STYLE =
  `<style>body{font-family:system-ui,sans-serif;background:#f7f8f4;color:#132e29;margin:0;padding:4rem 1rem}` +
  `.card{max-width:26rem;margin:0 auto;background:#fff;border-radius:22px;padding:2rem;box-shadow:0 8px 30px rgba(0,0,0,.06)}` +
  `.logo{font-weight:700;font-size:1.25rem;color:#006b53;margin:0 0 1rem}h1{font-size:1.4rem;margin:0 0 .5rem}p{line-height:1.6}` +
  `button,.btn{display:inline-block;min-height:44px;padding:0 1.5rem;font-size:1rem;border:0;border-radius:12px;background:#006b53;` +
  `color:#fff;font-weight:600;cursor:pointer;text-decoration:none;line-height:44px}` +
  `@media (prefers-color-scheme:dark){body{background:#132e29;color:#f7f8f4}.card{background:#1e352e}.logo{color:#8fd3b9}}</style>`;

function page(title: string, body: string): string {
  return `<!doctype html><html lang="en"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1">` +
    `<title>${esc(title)} · ${esc(APP_NAME)}</title>${STYLE}</head><body><div class="card">` +
    `<p class="logo">${esc(APP_NAME.toLowerCase())}</p><h1>${esc(title)}</h1>${body}</div></body></html>`;
}

const BAD_LINK = page(
  'Link not valid',
  `<p>This sign-in link is not valid. It may have expired or already been used.</p><p><a class="btn" href="/signin">Get a new link</a></p>`,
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
  const email = await linkEmail(c.env.DB, token);
  if (!email) {
    return c.html(BAD_LINK, 400, PAGE_HEADERS);
  }
  return c.html(
    page(
      'Sign in',
      `<p>Press the button to finish signing in as ${esc(email)}.</p>` +
        `<form method="post" action="/api/auth/verify"><input type="hidden" name="token" value="${esc(token)}">` +
        `<button type="submit">Sign in</button></form>`,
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

// The reviewers' link (auth/review.ts). Like the email link: opening it shows a button, and the
// button signs in, so a link checker that fetches it does nothing.
authRoutes.get('/review', async (c) => {
  const token = c.req.query('token') ?? '';
  if (!(await reviewTokenWorks(c.env, token))) return c.html(BAD_LINK, 400, PAGE_HEADERS);
  return c.html(
    page(
      'Sign in to the sample account',
      `<p>This signs in to a sample business made for app reviewers.</p>` +
        `<form method="post" action="/api/auth/review"><input type="hidden" name="token" value="${esc(token)}">` +
        `<button type="submit">Sign in</button></form>`,
    ),
    200,
    PAGE_HEADERS,
  );
});

authRoutes.post('/review', async (c) => {
  const form = await c.req.parseBody().catch(() => ({}) as Record<string, unknown>);
  const token = typeof form.token === 'string' ? form.token : '';
  if (!(await reviewTokenWorks(c.env, token))) return c.html(BAD_LINK, 400, PAGE_HEADERS);
  const userId = await reviewUserId(c.env);
  if (!userId) return c.html(BAD_LINK, 400, PAGE_HEADERS);
  setSessionCookie(c, await createSession(c.env.DB, userId));
  return c.redirect(takeReturnTo(c), 302);
});

authRoutes.post('/logout', async (c) => {
  const raw = sessionCookieValue(c);
  if (raw) await destroySession(c.env.DB, raw);
  clearSessionCookie(c);
  return c.json({ ok: true });
});

// GET /api/me, mounted before requireUser: signed out is a plain answer, not a 401, so the
// browser logs no error on every signed-out visit. Every other /api path still needs a session.
export const meRoutes = new Hono<AppEnv>();

meRoutes.get('/me', async (c) => {
  const raw = sessionCookieValue(c);
  const user = raw ? await readSession(c.env.DB, raw) : null;
  if (!user) return c.json({ signedIn: false });
  const { id, email, companyId, isAdmin } = user;
  return c.json({ signedIn: true, id, email, companyId, isAdmin });
});
