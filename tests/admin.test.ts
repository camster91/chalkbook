import { env } from 'cloudflare:workers';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { getSetting } from '../src/worker/settings';
import { api, get, post, resetAuthState, signInByLink, signUp } from './helpers';

beforeEach(resetAuthState);
afterEach(() => vi.restoreAllMocks());

const put = (body: unknown, cookie?: string) => post(body, cookie, 'PUT');

describe('admin settings', () => {
  it('a non-admin gets 403 on GET and PUT; no session is 401', async () => {
    const { cookie } = await signUp();
    expect((await api('/api/admin/settings', put({ email_from: 'a@b.ca' }, cookie))).status).toBe(403);
    expect((await api('/api/admin/settings', get(cookie))).status).toBe(403);
    expect((await api('/api/admin/settings', get())).status).toBe(401);
  });

  it('the first user is admin and can use the page before setting up a company', async () => {
    const cookie = await signInByLink('boss@example.test');
    expect((await api('/api/admin/settings', get(cookie))).status).toBe(200);
  });

  it('PUT then GET shows the values, never the secrets', async () => {
    const { cookie } = await signUp({ isAdmin: true });
    const before = (await (await api('/api/admin/settings', get(cookie))).json()) as Record<string, unknown>;
    expect(before).toMatchObject({ google_client_secret_set: false, turnstile_secret_set: false });
    const res = await api(
      '/api/admin/settings',
      put(
        {
          email_from: 'hello@example.test',
          google_client_id: 'cid',
          google_client_secret: 'shh-secret',
          turnstile_site_key: 'site',
          turnstile_secret: 'tsecret',
          support_email: 'help@example.test',
          privacy_contact_email: 'privacy@example.test',
        },
        cookie,
      ),
    );
    expect(res.status).toBe(200);
    const got = await api('/api/admin/settings', get(cookie));
    const text = await got.text();
    expect(text).not.toContain('shh-secret');
    expect(text).not.toContain('tsecret');
    expect(JSON.parse(text)).toMatchObject({
      email_from: 'hello@example.test',
      google_client_id: 'cid',
      google_client_secret_set: true,
      turnstile_site_key: 'site',
      turnstile_secret_set: true,
      support_email: 'help@example.test',
      privacy_contact_email: 'privacy@example.test',
    });
    expect(await getSetting(env.DB, 'google_client_secret')).toBe('shh-secret');
  });

  it('admin_email is shown and saved like the other email settings', async () => {
    const { cookie } = await signUp({ isAdmin: true });
    expect(await (await api('/api/admin/settings', get(cookie))).json()).toMatchObject({ admin_email: null });
    expect((await api('/api/admin/settings', put({ admin_email: ' Boss@Example.test ' }, cookie))).status).toBe(200);
    expect(await (await api('/api/admin/settings', get(cookie))).json()).toMatchObject({ admin_email: 'boss@example.test' });
    expect((await api('/api/admin/settings', put({ admin_email: 'not an email' }, cookie))).status).toBe(422);
  });

  it('a field left out is not changed; an empty string clears it', async () => {
    const { cookie } = await signUp({ isAdmin: true });
    await api('/api/admin/settings', put({ google_client_id: 'cid', google_client_secret: 's' }, cookie));
    await api('/api/admin/settings', put({ support_email: 'help@example.test' }, cookie));
    expect(await (await api('/api/admin/settings', get(cookie))).json()).toMatchObject({
      google_client_id: 'cid',
      google_client_secret_set: true,
    });
    await api('/api/admin/settings', put({ google_client_secret: '' }, cookie));
    expect(await (await api('/api/admin/settings', get(cookie))).json()).toMatchObject({ google_client_secret_set: false });
  });

  it('rejects unknown keys, non-strings and bad emails with 422', async () => {
    const { cookie } = await signUp({ isAdmin: true });
    for (const body of [{ nope: 'x' }, { google_client_id: 5 }, { support_email: 'not-an-email' }, { email_from: 'x' }, []]) {
      expect((await api('/api/admin/settings', put(body, cookie))).status, JSON.stringify(body)).toBe(422);
    }
  });

  it('auth options: google is false until id and secret are both saved', async () => {
    expect(await (await api('/api/auth/options')).json()).toEqual({ google: false });
    const { cookie } = await signUp({ isAdmin: true });
    await api('/api/admin/settings', put({ google_client_id: 'cid' }, cookie));
    expect(await (await api('/api/auth/options')).json()).toEqual({ google: false });
    await api('/api/admin/settings', put({ google_client_secret: 's' }, cookie));
    expect(await (await api('/api/auth/options')).json()).toEqual({ google: true });
  });

  it('auth options gives the Turnstile site key only when both Turnstile settings are saved', async () => {
    const { cookie } = await signUp({ isAdmin: true });
    await api('/api/admin/settings', put({ turnstile_site_key: 'site' }, cookie));
    expect(await (await api('/api/auth/options')).json()).toEqual({ google: false });
    await api('/api/admin/settings', put({ turnstile_secret: 'sec' }, cookie));
    expect(await (await api('/api/auth/options')).json()).toEqual({ google: false, turnstileSiteKey: 'site' });
  });
});

describe('Turnstile on the sign-in link', () => {
  const setKeys = async () => {
    const { cookie } = await signUp({ isAdmin: true });
    await api('/api/admin/settings', put({ turnstile_site_key: 'site', turnstile_secret: 'sec' }, cookie));
  };
  const mockSiteverify = (success: boolean) =>
    vi.spyOn(globalThis, 'fetch').mockImplementation(async (input, init) => {
      expect(String(input)).toBe('https://challenges.cloudflare.com/turnstile/v0/siteverify');
      const form = new URLSearchParams(String((init as RequestInit).body));
      expect(form.get('secret')).toBe('sec');
      expect(form.get('response')).toBe('tok');
      return Response.json({ success });
    });

  it('without keys the link works with no token', async () => {
    expect((await api('/api/auth/link', post({ email: 'a@b.ca' }))).status).toBe(200);
  });

  it('with keys, no token is 403 turnstile_failed and nothing is sent', async () => {
    await setKeys();
    const spy = vi.spyOn(globalThis, 'fetch');
    const res = await api('/api/auth/link', post({ email: 'a@b.ca' }));
    expect(res.status).toBe(403);
    expect(await res.json()).toEqual({ error: 'turnstile_failed' });
    expect(spy).not.toHaveBeenCalled();
  });

  it('with keys, a token Cloudflare rejects is 403', async () => {
    await setKeys();
    mockSiteverify(false);
    const res = await api('/api/auth/link', post({ email: 'a@b.ca', turnstileToken: 'tok' }));
    expect(res.status).toBe(403);
  });

  it('with keys, a token Cloudflare accepts passes', async () => {
    await setKeys();
    mockSiteverify(true);
    const res = await api('/api/auth/link', post({ email: 'a@b.ca', turnstileToken: 'tok' }));
    expect(res.status).toBe(200);
  });

  it('if the verify call itself fails, the request is refused', async () => {
    await setKeys();
    vi.spyOn(globalThis, 'fetch').mockRejectedValue(new Error('network'));
    expect((await api('/api/auth/link', post({ email: 'a@b.ca', turnstileToken: 'tok' }))).status).toBe(403);
  });
});

describe('admin usage', () => {
  it('non-admin is 403, no session is 401', async () => {
    const { cookie } = await signUp();
    expect((await api('/api/admin/usage', get(cookie))).status).toBe(403);
    expect((await api('/api/admin/usage', get())).status).toBe(401);
  });

  it('lists every company with counts and receipt bytes, read-only', async () => {
    const admin = await signUp({ isAdmin: true });
    const other = await signUp();
    const add = (sql: string, ...p: unknown[]) => env.DB.prepare(sql).bind(...p).run();
    await add(`INSERT INTO contacts (id, company_id, name, type, created_at) VALUES ('c1', ?1, 'A', 'client', 'x')`, admin.companyId);
    await add(`INSERT INTO contacts (id, company_id, name, type, created_at) VALUES ('c2', ?1, 'B', 'client', 'x')`, admin.companyId);
    await add(`INSERT INTO expenses (id, company_id, expense_date, category, total_cents, receipt_bytes, created_at) VALUES ('e1', ?1, '2026-01-01', 'fuel', 100, 1500, 'x')`, other.companyId);
    await add(`INSERT INTO expenses (id, company_id, expense_date, category, total_cents, receipt_bytes, created_at) VALUES ('e2', ?1, '2026-01-02', 'fuel', 100, 500, 'x')`, other.companyId);
    const res = await api('/api/admin/usage', get(admin.cookie));
    expect(res.status).toBe(200);
    const body = (await res.json()) as { companyCount: number; companies: any[] };
    expect(body.companyCount).toBe(2);
    const a = body.companies.find((c) => c.id === admin.companyId);
    const o = body.companies.find((c) => c.id === other.companyId);
    expect(a).toMatchObject({ name: 'Test Co', counts: { contacts: 2, expenses: 0, documents: 0 }, receiptBytes: 0 });
    expect(typeof a.createdAt).toBe('string');
    expect(o).toMatchObject({ counts: { contacts: 0, expenses: 2 }, receiptBytes: 2000 });
    expect(Object.keys(o.counts).sort()).toEqual(['contacts', 'deposits', 'documents', 'expenses', 'jobs', 'payments', 'trips']);
  });

  it('is GET only', async () => {
    const { cookie } = await signUp({ isAdmin: true });
    expect((await api('/api/admin/usage', post({}, cookie))).status).toBe(404);
  });
});
