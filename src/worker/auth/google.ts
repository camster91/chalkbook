import { Hono } from 'hono';
import { deleteCookie, getCookie, setCookie } from 'hono/cookie';
import type { Env } from '../env';
import { getSetting } from '../settings';
import { findOrCreateUser, normalizeEmail } from './magic';
import { takeReturnTo } from './return-to';
import { createSession, randomHex, setSessionCookie } from './session';

const STATE_COOKIE = 'cb_oauth_state';
const STATE_PATH = '/api/auth/google';
const STATE_SECONDS = 600;
const AUTH_URL = 'https://accounts.google.com/o/oauth2/v2/auth';
const TOKEN_URL = 'https://oauth2.googleapis.com/token';
const USERINFO_URL = 'https://openidconnect.googleapis.com/v1/userinfo';

// Public routes (no session). The client id and secret are admin settings; with either empty
// the whole flow is off and answers 404.
export const googleRoutes = new Hono<{ Bindings: Env }>();

async function credentials(db: D1Database): Promise<{ id: string; secret: string } | null> {
  const [id, secret] = [await getSetting(db, 'google_client_id'), await getSetting(db, 'google_client_secret')];
  return id && secret ? { id, secret } : null;
}

googleRoutes.get('/start', async (c) => {
  const creds = await credentials(c.env.DB);
  if (!creds) return c.json({ error: 'not_found' }, 404);
  const origin = new URL(c.req.url).origin;
  const state = randomHex(16);
  setCookie(c, STATE_COOKIE, state, {
    httpOnly: true,
    secure: true,
    sameSite: 'Lax',
    path: STATE_PATH,
    maxAge: STATE_SECONDS,
  });
  const q = new URLSearchParams({
    client_id: creds.id,
    redirect_uri: `${origin}${STATE_PATH}/callback`,
    response_type: 'code',
    scope: 'openid email',
    state,
    prompt: 'select_account',
  });
  return c.redirect(`${AUTH_URL}?${q}`, 302);
});

googleRoutes.get('/callback', async (c) => {
  const creds = await credentials(c.env.DB);
  if (!creds) return c.json({ error: 'not_found' }, 404);
  const expected = getCookie(c, STATE_COOKIE);
  // The state is single use: whatever happens next, the cookie is gone.
  deleteCookie(c, STATE_COOKIE, { path: STATE_PATH, secure: true });
  const code = c.req.query('code');
  if (!expected || c.req.query('state') !== expected) return c.json({ error: 'bad_state' }, 400);
  if (!code || c.req.query('error')) return c.json({ error: 'google_denied' }, 400);

  const redirectUri = `${new URL(c.req.url).origin}${STATE_PATH}/callback`;
  let profile: { email?: unknown; email_verified?: unknown };
  try {
    const tokenRes = await fetch(TOKEN_URL, {
      method: 'POST',
      body: new URLSearchParams({
        code,
        client_id: creds.id,
        client_secret: creds.secret,
        redirect_uri: redirectUri,
        grant_type: 'authorization_code',
      }),
    });
    const token = (await tokenRes.json()) as { access_token?: unknown };
    if (!tokenRes.ok || typeof token.access_token !== 'string') return c.json({ error: 'google_failed' }, 400);
    const infoRes = await fetch(USERINFO_URL, { headers: { authorization: `Bearer ${token.access_token}` } });
    if (!infoRes.ok) return c.json({ error: 'google_failed' }, 400);
    profile = (await infoRes.json()) as typeof profile;
  } catch (err) {
    console.error('google sign-in failed', err);
    return c.json({ error: 'google_failed' }, 400);
  }

  const email = normalizeEmail(profile.email);
  if (!email) return c.json({ error: 'google_failed' }, 400);
  if (profile.email_verified !== true) return c.json({ error: 'email_not_verified' }, 403);
  const userId = await findOrCreateUser(c.env.DB, email);
  if (!userId) return c.json({ error: 'google_failed' }, 400);
  setSessionCookie(c, await createSession(c.env.DB, userId));
  return c.redirect(takeReturnTo(c), 302);
});
