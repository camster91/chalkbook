import { env } from 'cloudflare:workers';
import { setSetting } from '../src/worker/settings';
import { beforeEach, describe, expect, it } from 'vitest';
import { sha256Hex } from '../src/worker/auth/session';
import { companyDb } from '../src/worker/tenant';
import { APP_NAME } from '../src/shared/brand';
import { api, get, lastEmailToken, post, resetAuthState, sentEmails, signInByLink, signUp, verifyGet, verifyPost } from './helpers';

beforeEach(resetAuthState);

const setup = {
  name: 'Maple Plumbing',
  province: 'ON',
  gstRegistered: true,
  gstRegisteredFrom: '2020-01-01',
  gstNumber: '123456789RT0001',
  yearEndMonth: 12,
};

describe('sign-in link', () => {
  it('opening the link twice does not use it up; one POST signs in; a second POST is 400', async () => {
    await api('/api/auth/link', post({ email: 'a@b.ca' }));
    const token = lastEmailToken();
    for (let i = 0; i < 2; i++) {
      const page = await verifyGet(token);
      expect(page.status).toBe(200);
      expect(page.headers.get('set-cookie')).toBeNull();
      expect(page.headers.get('cache-control')).toBe('no-store');
      expect(page.headers.get('referrer-policy')).toBe('same-origin');
      const html = await page.text();
      expect(html).toContain('Sign in');
      expect(html).toContain(APP_NAME);
      expect(html).toContain(`value="${token}"`);
      expect(html).not.toMatch(/https?:\/\//);
      // Styled like the app, and says who is signing in.
      expect(html).toContain('Press the button to finish signing in as a@b.ca');
      expect(html).toMatch(/<style>/);
    }
    const r1 = await verifyPost(token);
    expect(r1.status).toBe(302);
    expect(r1.headers.get('location')).toBe('/');
    const cookie = r1.headers.get('set-cookie')!;
    expect(cookie).toContain('cb_session=');
    expect(cookie).toMatch(/HttpOnly/i);
    expect(cookie).toMatch(/Secure/i);
    expect(cookie).toMatch(/SameSite=Lax/i);
    expect(cookie).toContain('Path=/');
    expect(cookie).toContain('Max-Age=2592000');
    expect((await verifyPost(token)).status).toBe(400);
    expect((await verifyGet(token)).status).toBe(400);
  });

  it('POST also accepts JSON', async () => {
    await api('/api/auth/link', post({ email: 'a@b.ca' }));
    const res = await api('/api/auth/verify', { ...post({ token: lastEmailToken() }), redirect: 'manual' });
    expect(res.status).toBe(302);
  });

  it('an expired token fails on GET and POST', async () => {
    await api('/api/auth/link', post({ email: 'a@b.ca' }));
    await env.DB.prepare(`UPDATE login_tokens SET expires_at = ?1`).bind(new Date(Date.now() - 1000).toISOString()).run();
    const token = lastEmailToken();
    const g = await verifyGet(token);
    expect(g.status).toBe(400);
    expect(await g.text()).toContain('/signin');
    expect((await verifyPost(token)).status).toBe(400);
  });

  it('unknown email still returns 200 so emails cannot be probed', async () => {
    const res = await api('/api/auth/link', post({ email: 'nobody@nowhere.ca' }));
    expect(res.status).toBe(200);
    expect(await res.json()).toEqual({ ok: true });
  });

  it('stores only hashes and the email uses the product name', async () => {
    await api('/api/auth/link', post({ email: 'a@b.ca' }));
    const token = lastEmailToken();
    const rows = await env.DB.prepare(`SELECT token_hash FROM login_tokens`).all<{ token_hash: string }>();
    expect(rows.results[0].token_hash).toBe(await sha256Hex(token));
    expect(rows.results[0].token_hash).not.toBe(token);
    expect(sentEmails[0].subject).toContain(APP_NAME);
    expect(sentEmails[0].text).toContain(APP_NAME);
    expect(sentEmails[0].from).toBe('noreply@example.test');
    const login = await verifyPost(token);
    const raw = /cb_session=([^;]+)/.exec(login.headers.get('set-cookie')!)![1];
    const s = await env.DB.prepare(`SELECT id FROM sessions`).all<{ id: string }>();
    expect(s.results[0].id).toBe(await sha256Hex(raw));
  });

  it('a failed form POST returns the same HTML page as the GET; JSON keeps the JSON error', async () => {
    const form = await verifyPost('0'.repeat(64));
    expect(form.status).toBe(400);
    expect(form.headers.get('content-type')).toContain('text/html');
    expect(await form.text()).toContain('/signin');
    const json = await api('/api/auth/verify', post({ token: '0'.repeat(64) }));
    expect(json.status).toBe(400);
    expect(await json.json()).toEqual({ error: 'invalid_token' });
  });

  it('a malformed token or missing token is 400', async () => {
    expect((await api('/api/auth/verify?token=nope', { redirect: 'manual' })).status).toBe(400);
    expect((await api('/api/auth/verify', { redirect: 'manual' })).status).toBe(400);
  });

  it('the sixth link request for one email in an hour is 429', async () => {
    for (let i = 0; i < 5; i++) {
      expect((await api('/api/auth/link', post({ email: 'Rate@b.ca' }))).status).toBe(200);
    }
    expect((await api('/api/auth/link', post({ email: 'rate@b.ca' }))).status).toBe(429);
    expect((await api('/api/auth/link', post({ email: 'other@b.ca' }))).status).toBe(200);
  });

  it('ten concurrent link requests for one email send at most five emails', async () => {
    const results = await Promise.all(
      Array.from({ length: 10 }, () => api('/api/auth/link', post({ email: 'burst@b.ca' }))),
    );
    const statuses = results.map((r) => r.status);
    expect(statuses.filter((s) => s === 200).length).toBe(5);
    expect(statuses.filter((s) => s === 429).length).toBe(5);
    expect(sentEmails.length).toBe(5);
  });

  it('the 21st link request from one IP in an hour is 429', async () => {
    for (let i = 0; i < 20; i++) {
      const res = await api('/api/auth/link', { ...post({ email: `u${i}@b.ca` }), ip: '9.9.9.9' });
      expect(res.status).toBe(200);
    }
    const res = await api('/api/auth/link', { ...post({ email: 'u99@b.ca' }), ip: '9.9.9.9' });
    expect(res.status).toBe(429);
  });

  it('a link request deletes old login tokens and rate-limit rows', async () => {
    const old = new Date(Date.now() - 25 * 3_600_000).toISOString();
    const recent = new Date(Date.now() - 3_600_000).toISOString();
    await env.DB.batch([
      env.DB.prepare(`INSERT INTO login_tokens (token_hash, email, expires_at) VALUES ('old', 'x@b.ca', ?1), ('new', 'x@b.ca', ?2)`).bind(old, recent),
      env.DB.prepare(`INSERT INTO rate_limits (key, window_start, count) VALUES ('k', ?1, 1), ('k', ?2, 1)`).bind(
        new Date(Date.now() - 3 * 3_600_000).toISOString(),
        new Date().toISOString(),
      ),
    ]);
    await api('/api/auth/link', post({ email: 'a@b.ca' }));
    const t = await env.DB.prepare(`SELECT token_hash FROM login_tokens WHERE email = 'x@b.ca'`).all<{ token_hash: string }>();
    expect(t.results.map((r) => r.token_hash)).toEqual(['new']);
    const r = await env.DB.prepare(`SELECT key FROM rate_limits WHERE key = 'k'`).all();
    expect(r.results.length).toBe(1);
  });

  it('logout ends the session', async () => {
    const cookie = await signInByLink('a@b.ca');
    expect((await api('/api/me', get(cookie))).status).toBe(200);
    expect((await api('/api/auth/logout', post({}, cookie))).status).toBe(200);
    expect(await (await api('/api/me', get(cookie))).json()).toEqual({ signedIn: false });
  });
});

describe('sessions and users', () => {
  it('no session is 401', async () => {
    expect(await (await api('/api/me')).json()).toEqual({ signedIn: false });
    expect((await api('/api/company')).status).toBe(401);
  });

  it('an expired session is 401', async () => {
    const { cookie } = await signUp();
    await env.DB.prepare(`UPDATE sessions SET expires_at = ?1`).bind(new Date(Date.now() - 1000).toISOString()).run();
    expect(await (await api('/api/me', get(cookie))).json()).toEqual({ signedIn: false });
    const n = await env.DB.prepare(`SELECT COUNT(*) AS n FROM sessions`).first<{ n: number }>();
    expect(n!.n).toBe(0);
  });

  it('api routes need a company', async () => {
    const cookie = await signInByLink('a@b.ca');
    const res = await api('/api/jobs', get(cookie));
    expect(res.status).toBe(409);
    expect(await res.json()).toEqual({ error: 'needs_company' });
    expect((await api('/api/me', get(cookie))).status).toBe(200);
  });

  it('first user is admin, second is not', async () => {
    const c1 = await signInByLink('first@b.ca');
    const c2 = await signInByLink('second@b.ca');
    expect(((await (await api('/api/me', get(c1))).json()) as { isAdmin: boolean }).isAdmin).toBe(true);
    expect(((await (await api('/api/me', get(c2))).json()) as { isAdmin: boolean }).isAdmin).toBe(false);
  });

  it('with admin_email set, only that email becomes admin, even when it is not the first user', async () => {
    await setSetting(env.DB, 'admin_email', 'boss@b.ca');
    const c1 = await signInByLink('first@b.ca');
    const c2 = await signInByLink('Boss@B.ca');
    expect(((await (await api('/api/me', get(c1))).json()) as { isAdmin: boolean }).isAdmin).toBe(false);
    expect(((await (await api('/api/me', get(c2))).json()) as { isAdmin: boolean }).isAdmin).toBe(true);
  });

  it('with admin_email set, an existing user with that email becomes admin on sign-in; other admins stay', async () => {
    const c0 = await signInByLink('first@b.ca'); // the first user, admin by the old rule
    await signInByLink('boss@b.ca');
    await setSetting(env.DB, 'admin_email', 'boss@b.ca');
    const c2 = await signInByLink('boss@b.ca');
    expect(((await (await api('/api/me', get(c2))).json()) as { isAdmin: boolean }).isAdmin).toBe(true);
    expect(((await (await api('/api/me', get(c0))).json()) as { isAdmin: boolean }).isAdmin).toBe(true);
  });

  it('signing in again reuses the same user', async () => {
    await signInByLink('a@b.ca');
    await signInByLink('a@b.ca');
    const n = await env.DB.prepare(`SELECT COUNT(*) AS n FROM users`).first<{ n: number }>();
    expect(n!.n).toBe(1);
  });

  it('a signed-in company user gets a JSON 404 for unknown api paths', async () => {
    const { cookie } = await signUp();
    expect((await api('/api/nope', get(cookie))).status).toBe(404);
  });
});

describe('company setup', () => {
  it('creates a company, links the user, and writes an audit row', async () => {
    const cookie = await signInByLink('a@b.ca');
    const res = await api('/api/company', post(setup, cookie));
    expect(res.status).toBe(201);
    const me = (await (await api('/api/me', get(cookie))).json()) as { companyId: string };
    expect(me.companyId).toBeTruthy();
    const audit = await companyDb(env.DB, me.companyId).all<{ entity: string; action: string; actor: string }>(
      `SELECT entity, action, actor FROM audit_log WHERE company_id = ?1`,
    );
    expect(audit).toEqual([{ entity: 'company', action: 'create', actor: 'user' }]);
    expect((await api('/api/nope', get(cookie))).status).toBe(404);
  });

  it('a second company for the same user is 409', async () => {
    const cookie = await signInByLink('a@b.ca');
    await api('/api/company', post(setup, cookie));
    expect((await api('/api/company', post(setup, cookie))).status).toBe(409);
  });

  it('rejects a bad province', async () => {
    const cookie = await signInByLink('a@b.ca');
    const res = await api('/api/company', post({ ...setup, province: 'XX' }, cookie));
    expect(res.status).toBe(422);
  });

  it('rejects Quebec with quebec_unsupported', async () => {
    const cookie = await signInByLink('a@b.ca');
    const res = await api('/api/company', post({ ...setup, province: 'QC' }, cookie));
    expect(res.status).toBe(422);
    expect(((await res.json()) as { error: string }).error).toBe('quebec_unsupported');
    expect((await api('/api/company', get(cookie))).status).toBe(404);
  });

  it('accepts every other province and territory', async () => {
    for (const p of ['AB', 'BC', 'MB', 'NB', 'NL', 'NS', 'NT', 'NU', 'ON', 'PE', 'SK', 'YT']) {
      await resetAuthState();
      const cookie = await signInByLink('a@b.ca');
      expect((await api('/api/company', post({ ...setup, province: p }, cookie))).status, p).toBe(201);
    }
  });

  it('rejects missing or wrong-typed fields', async () => {
    const cookie = await signInByLink('a@b.ca');
    for (const patch of [{ name: '' }, { gstRegistered: 'yes' }, { yearEndMonth: 13 }, { hstFiling: 'weekly' }, { usesQuickMethod: 1 }]) {
      const res = await api('/api/company', post({ ...setup, ...patch }, cookie));
      expect(res.status, JSON.stringify(patch)).toBe(422);
    }
  });

  it('gstNumber: spaces are removed, a bare 9-digit number and garbage are 422', async () => {
    const cookie = await signInByLink('a@b.ca');
    for (const bad of ['123456789', '123 456 789', 'hello', '123456789RT00', '123456789RT0001X']) {
      const res = await api('/api/company', post({ ...setup, gstNumber: bad }, cookie));
      expect(res.status, bad).toBe(422);
      expect(await res.json()).toMatchObject({ error: 'invalid_input', field: 'gstNumber' });
    }
    expect((await api('/api/company', post({ ...setup, gstNumber: '123 456 789 RT 0001' }, cookie))).status).toBe(201);
    expect(await (await api('/api/company', get(cookie))).json()).toMatchObject({ gstNumber: '123456789RT0001' });
    const bad = await api('/api/company', post({ gstNumber: '987654321' }, cookie, 'PATCH'));
    expect(bad.status).toBe(422);
  });

  it('hstFiling, usesQuickMethod and allSalesTaxable round-trip through GET and PATCH', async () => {
    const cookie = await signInByLink('a@b.ca');
    await api('/api/company', post({ ...setup, hstFiling: 'quarterly', usesQuickMethod: true, allSalesTaxable: false }, cookie));
    const got = (await (await api('/api/company', get(cookie))).json()) as Record<string, unknown>;
    expect(got).toMatchObject({
      name: 'Maple Plumbing',
      province: 'ON',
      gstRegistered: true,
      gstNumber: '123456789RT0001',
      yearEndMonth: 12,
      hstFiling: 'quarterly',
      usesQuickMethod: true,
      allSalesTaxable: false,
      country: 'CA',
      currency: 'CAD',
      distanceUnit: 'km',
    });
    const patched = await api('/api/company', post({ hstFiling: 'monthly', usesQuickMethod: false, allSalesTaxable: true }, cookie, 'PATCH'));
    expect(patched.status).toBe(200);
    expect(await (await api('/api/company', get(cookie))).json()).toMatchObject({
      hstFiling: 'monthly',
      usesQuickMethod: false,
      allSalesTaxable: true,
      name: 'Maple Plumbing',
    });
  });

  it('defaults are annual, no quick method, all sales taxable', async () => {
    const cookie = await signInByLink('a@b.ca');
    await api('/api/company', post(setup, cookie));
    expect(await (await api('/api/company', get(cookie))).json()).toMatchObject({
      hstFiling: 'annual',
      usesQuickMethod: false,
      allSalesTaxable: true,
    });
  });

  it('PATCH refuses QC and writes an audit row on success', async () => {
    const cookie = await signInByLink('a@b.ca');
    await api('/api/company', post(setup, cookie));
    const qc = await api('/api/company', post({ province: 'QC' }, cookie, 'PATCH'));
    expect(qc.status).toBe(422);
    expect(((await qc.json()) as { error: string }).error).toBe('quebec_unsupported');
    expect((await api('/api/company', post({ name: 'New Name' }, cookie, 'PATCH'))).status).toBe(200);
    const me = (await (await api('/api/me', get(cookie))).json()) as { companyId: string };
    const rows = await companyDb(env.DB, me.companyId).all<{ action: string }>(
      `SELECT action FROM audit_log WHERE company_id = ?1 ORDER BY at`,
    );
    expect(rows.map((r) => r.action)).toEqual(['create', 'update']);
  });

  it('GET and PATCH without a company are 404', async () => {
    const cookie = await signInByLink('a@b.ca');
    expect((await api('/api/company', get(cookie))).status).toBe(404);
    expect((await api('/api/company', post({ name: 'x' }, cookie, 'PATCH'))).status).toBe(404);
  });

  it('a company is only visible to its own user', async () => {
    const a = await signUp({ province: 'NS' });
    const b = await signUp({ province: 'AB', gstRegistered: false });
    expect(await (await api('/api/company', get(a.cookie))).json()).toMatchObject({ id: a.companyId, province: 'NS' });
    expect(await (await api('/api/company', get(b.cookie))).json()).toMatchObject({ id: b.companyId, gstRegistered: false });
  });
});

describe('return to the consent page after sign-in', () => {
  const ret = (v: string) => `cb_return=${encodeURIComponent(v)}`;
  let n = 0;
  const verifyWith = async (cookie?: string) => {
    // A new address each time, so the per-address link limit never applies.
    await api('/api/auth/link', post({ email: `ret${++n}@example.test` }));
    return api('/api/auth/verify', {
      method: 'POST',
      redirect: 'manual',
      headers: { 'content-type': 'application/x-www-form-urlencoded', ...(cookie ? { cookie } : {}) },
      body: `token=${lastEmailToken()}`,
    });
  };

  it('a valid cb_return sends the browser back to /authorize and clears the cookie', async () => {
    const res = await verifyWith(ret('/authorize?response_type=code&client_id=abc&state=s'));
    expect(res.status).toBe(302);
    expect(res.headers.get('location')).toBe('/authorize?response_type=code&client_id=abc&state=s');
    const set = res.headers.getSetCookie();
    expect(set.some((c) => /^cb_return=;/.test(c) && /Max-Age=0/i.test(c))).toBe(true);
    expect(set.some((c) => c.startsWith('cb_session='))).toBe(true);
  });

  it('a tampered cb_return falls back to /', async () => {
    for (const bad of ['//evil.com', 'https://evil.com/authorize', '/authorize\\x', '/admin', '/authorize/../admin', '/\\evil.com/authorize', '/authorize\nx']) {
      const res = await verifyWith(ret(bad));
      expect(res.headers.get('location'), bad).toBe('/');
    }
  });

  it('no cookie (a link opened on another device) lands on /', async () => {
    expect((await verifyWith()).headers.get('location')).toBe('/');
  });
});
