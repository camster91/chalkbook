import { env } from 'cloudflare:workers';
import { beforeEach, describe, expect, it } from 'vitest';
import { companyDb } from '../src/worker/tenant';
import { APP_NAME } from '../src/shared/brand';
import { api, get, lastEmailToken, post, resetAuthState, sentEmails, signInByLink, signUp } from './helpers';

beforeEach(resetAuthState);

const setup = {
  name: 'Maple Plumbing',
  province: 'ON',
  gstRegistered: true,
  gstNumber: '123456789RT0001',
  yearEndMonth: 12,
};

describe('sign-in link', () => {
  it('link then verify signs in and a reused token fails', async () => {
    await api('/api/auth/link', post({ email: 'a@b.ca' }));
    const token = lastEmailToken();
    const r1 = await api(`/api/auth/verify?token=${token}`, { redirect: 'manual' });
    expect(r1.status).toBe(302);
    expect(r1.headers.get('location')).toBe('/');
    const cookie = r1.headers.get('set-cookie')!;
    expect(cookie).toContain('cb_session=');
    expect(cookie).toMatch(/HttpOnly/i);
    expect(cookie).toMatch(/Secure/i);
    expect(cookie).toMatch(/SameSite=Lax/i);
    expect(cookie).toContain('Path=/');
    expect(cookie).toContain('Max-Age=2592000');
    const r2 = await api(`/api/auth/verify?token=${token}`, { redirect: 'manual' });
    expect(r2.status).toBe(400);
  });

  it('an expired token fails', async () => {
    await api('/api/auth/link', post({ email: 'a@b.ca' }));
    await env.DB.prepare(`UPDATE login_tokens SET expires_at = ?1`).bind(new Date(Date.now() - 1000).toISOString()).run();
    const res = await api(`/api/auth/verify?token=${lastEmailToken()}`, { redirect: 'manual' });
    expect(res.status).toBe(400);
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
    expect(rows.results[0].token_hash).not.toBe(token);
    expect(sentEmails[0].subject).toContain(APP_NAME);
    expect(sentEmails[0].text).toContain(APP_NAME);
    expect(JSON.stringify(sentEmails[0])).not.toMatch(/chalkbook/i);
    expect(sentEmails[0].from).toBe('noreply@example.test');
    const login = await api(`/api/auth/verify?token=${token}`, { redirect: 'manual' });
    const raw = /cb_session=([^;]+)/.exec(login.headers.get('set-cookie')!)![1];
    const s = await env.DB.prepare(`SELECT id FROM sessions`).all<{ id: string }>();
    expect(s.results[0].id).not.toBe(raw);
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

  it('the 21st link request from one IP in an hour is 429', async () => {
    for (let i = 0; i < 20; i++) {
      const res = await api('/api/auth/link', { ...post({ email: `u${i}@b.ca` }), ip: '9.9.9.9' });
      expect(res.status).toBe(200);
    }
    const res = await api('/api/auth/link', { ...post({ email: 'u99@b.ca' }), ip: '9.9.9.9' });
    expect(res.status).toBe(429);
  });

  it('logout ends the session', async () => {
    const cookie = await signInByLink('a@b.ca');
    expect((await api('/api/me', get(cookie))).status).toBe(200);
    expect((await api('/api/auth/logout', post({}, cookie))).status).toBe(200);
    expect((await api('/api/me', get(cookie))).status).toBe(401);
  });
});

describe('sessions and users', () => {
  it('no session is 401', async () => {
    expect((await api('/api/me')).status).toBe(401);
    expect((await api('/api/company')).status).toBe(401);
  });

  it('an expired session is 401', async () => {
    const { cookie } = await signUp();
    await env.DB.prepare(`UPDATE sessions SET expires_at = ?1`).bind(new Date(Date.now() - 1000).toISOString()).run();
    expect((await api('/api/me', get(cookie))).status).toBe(401);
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
    expect((await api('/api/jobs', get(cookie))).status).toBe(404);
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
