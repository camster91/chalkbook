import { env } from 'cloudflare:workers';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { api, get, post, resetAuthState, signUp } from './helpers';

beforeEach(resetAuthState);
afterEach(() => vi.restoreAllMocks());

async function configure() {
  const { cookie } = await signUp({ isAdmin: true });
  await api('/api/admin/settings', post({ google_client_id: 'cid', google_client_secret: 'csec' }, cookie, 'PUT'));
}

const stateFrom = (res: Response) => {
  const m = /cb_oauth_state=([^;]+)/.exec(res.headers.get('set-cookie') ?? '');
  return m![1];
};

function mockGoogle(profile: Record<string, unknown>, opts: { tokenOk?: boolean } = {}) {
  return vi.spyOn(globalThis, 'fetch').mockImplementation(async (input, init) => {
    const url = String(input);
    if (url === 'https://oauth2.googleapis.com/token') {
      const form = new URLSearchParams(String((init as RequestInit).body));
      expect(form.get('code')).toBe('the-code');
      expect(form.get('client_id')).toBe('cid');
      expect(form.get('client_secret')).toBe('csec');
      expect(form.get('grant_type')).toBe('authorization_code');
      expect(form.get('redirect_uri')).toBe('https://x/api/auth/google/callback');
      return opts.tokenOk === false ? new Response('{}', { status: 400 }) : Response.json({ access_token: 'at' });
    }
    if (url === 'https://openidconnect.googleapis.com/v1/userinfo') {
      expect((init?.headers as Record<string, string>).authorization).toBe('Bearer at');
      return Response.json(profile);
    }
    throw new Error(`unexpected fetch ${url}`);
  });
}

async function startAndCallback(code = 'the-code', stateOverride?: string, extraCookie?: string) {
  const start = await api('/api/auth/google/start');
  const state = stateFrom(start);
  const cb = await api(`/api/auth/google/callback?code=${code}&state=${stateOverride ?? state}`, {
    headers: { cookie: [`cb_oauth_state=${state}`, extraCookie].filter(Boolean).join('; ') },
    redirect: 'manual',
  });
  return { start, cb };
}

describe('google sign-in', () => {
  it('start is 404 until Google is configured', async () => {
    expect((await api('/api/auth/google/start', { redirect: 'manual' })).status).toBe(404);
    expect((await api('/api/auth/google/callback?code=a&state=b')).status).toBe(404);
  });

  it('start redirects to Google with a state that matches a short-lived HttpOnly cookie', async () => {
    await configure();
    const res = await api('/api/auth/google/start', { redirect: 'manual' });
    expect(res.status).toBe(302);
    const loc = new URL(res.headers.get('location')!);
    expect(loc.origin + loc.pathname).toBe('https://accounts.google.com/o/oauth2/v2/auth');
    expect(loc.searchParams.get('client_id')).toBe('cid');
    expect(loc.searchParams.get('redirect_uri')).toBe('https://x/api/auth/google/callback');
    expect(loc.searchParams.get('response_type')).toBe('code');
    expect(loc.searchParams.get('scope')).toBe('openid email');
    const state = loc.searchParams.get('state')!;
    expect(state).toMatch(/^[0-9a-f]{32}$/);
    const cookie = res.headers.get('set-cookie')!;
    expect(cookie).toContain(`cb_oauth_state=${state}`);
    expect(cookie).toMatch(/HttpOnly/i);
    expect(cookie).toMatch(/Secure/i);
    expect(cookie).toMatch(/Max-Age=600/i);
  });

  it('a callback with a wrong or missing state is 400 and never calls Google', async () => {
    await configure();
    const spy = vi.spyOn(globalThis, 'fetch');
    const start = await api('/api/auth/google/start');
    const state = stateFrom(start);
    const wrong = await api('/api/auth/google/callback?code=c&state=other', { headers: { cookie: `cb_oauth_state=${state}` } });
    expect(wrong.status).toBe(400);
    expect((await api('/api/auth/google/callback?code=c&state=' + state)).status).toBe(400);
    expect((await api('/api/auth/google/callback?code=c')).status).toBe(400);
    expect(spy).not.toHaveBeenCalled();
  });

  it('an unverified email is 403 and no session or user is created', async () => {
    await configure();
    mockGoogle({ email: 'new@example.test', email_verified: false });
    const { cb } = await startAndCallback();
    expect(cb.status).toBe(403);
    expect(cb.headers.get('set-cookie') ?? '').not.toContain('cb_session=');
    const u = await env.DB.prepare(`SELECT 1 FROM users WHERE email = 'new@example.test'`).first();
    expect(u).toBeNull();
  });

  it('a verified email creates the user, signs them in, and clears the state cookie', async () => {
    await configure();
    mockGoogle({ email: 'New@Example.test', email_verified: true });
    const { cb } = await startAndCallback();
    expect(cb.status).toBe(302);
    expect(cb.headers.get('location')).toBe('/');
    const set = cb.headers.get('set-cookie')!;
    expect(set).toMatch(/cb_session=[0-9a-f]+/);
    expect(set).toMatch(/cb_oauth_state=;/);
    const cookie = /cb_session=[^;]+/.exec(set)![0];
    const me = await api('/api/me', get(cookie));
    expect(await me.json()).toMatchObject({ email: 'new@example.test', isAdmin: false });
  });

  it('the first user ever created through Google is the admin (same rule as the email link)', async () => {
    // No users exist yet, so configure through the DB instead of the admin page.
    const { setSetting } = await import('../src/worker/settings');
    await setSetting(env.DB, 'google_client_id', 'cid');
    await setSetting(env.DB, 'google_client_secret', 'csec');
    mockGoogle({ email: 'first@example.test', email_verified: true });
    const { cb } = await startAndCallback();
    const cookie = /cb_session=[^;]+/.exec(cb.headers.get('set-cookie')!)![0];
    expect(await (await api('/api/me', get(cookie))).json()).toMatchObject({ isAdmin: true });
  });

  it('signing in again reuses the same user', async () => {
    await configure();
    mockGoogle({ email: 'again@example.test', email_verified: true });
    await startAndCallback();
    await startAndCallback();
    const n = await env.DB.prepare(`SELECT COUNT(*) AS n FROM users WHERE email = 'again@example.test'`).first<{ n: number }>();
    expect(n!.n).toBe(1);
  });

  it('Google refusing the code is 400; the user denying consent is 400', async () => {
    await configure();
    mockGoogle({}, { tokenOk: false });
    expect((await startAndCallback()).cb.status).toBe(400);
    vi.restoreAllMocks();
    const start = await api('/api/auth/google/start');
    const state = stateFrom(start);
    const denied = await api(`/api/auth/google/callback?error=access_denied&state=${state}`, {
      headers: { cookie: `cb_oauth_state=${state}` },
    });
    expect(denied.status).toBe(400);
  });

  it('returns to the consent page saved in cb_return, and clears it', async () => {
    await configure();
    mockGoogle({ email: 'back@example.test', email_verified: true });
    const path = '/authorize?response_type=code&client_id=abc&state=s';
    const { cb } = await startAndCallback('the-code', undefined, `cb_return=${encodeURIComponent(path)}`);
    expect(cb.status).toBe(302);
    expect(cb.headers.get('location')).toBe(path);
    expect(cb.headers.getSetCookie().some((c) => /^cb_return=;/.test(c))).toBe(true);
  });

  it('a tampered cb_return falls back to /', async () => {
    await configure();
    for (const bad of ['//evil.com', 'https://evil.com/authorize', '/authorize\\x', '/admin']) {
      mockGoogle({ email: 'back@example.test', email_verified: true });
      const { cb } = await startAndCallback('the-code', undefined, `cb_return=${encodeURIComponent(bad)}`);
      expect(cb.headers.get('location'), bad).toBe('/');
      vi.restoreAllMocks();
    }
  });
});
