import { env } from 'cloudflare:workers';
import { beforeEach, describe, expect, it } from 'vitest';
import { REVIEW_EMAIL } from '../src/worker/auth/review';
import { SAMPLE_NAME, SAMPLE_VERSION } from '../src/worker/auth/review-sample';
import { getSetting, setSetting } from '../src/worker/settings';
import { api, get, post, resetAuthState, signUp } from './helpers';

beforeEach(resetAuthState);

const form = (path: string, token: string) =>
  api(path, { method: 'POST', redirect: 'manual', headers: { 'content-type': 'application/x-www-form-urlencoded' }, body: `token=${token}` });

async function makeLink(cookie: string) {
  const res = await api('/api/admin/review-link', post({}, cookie));
  expect(res.status).toBe(200);
  const { link } = (await res.json()) as { link: { url: string; expiresAt: string } };
  return { link, token: new URL(link.url).searchParams.get('token')! };
}

describe('reviewer link', () => {
  it('only an admin can see, make or turn off the link', async () => {
    const { cookie } = await signUp();
    expect((await api('/api/admin/review-link', get(cookie))).status).toBe(403);
    expect((await api('/api/admin/review-link', post({}, cookie))).status).toBe(403);
    expect((await api('/api/admin/review-link', { method: 'DELETE', headers: { cookie } })).status).toBe(403);
  });

  it('signs in to the sample account, never as an admin, and stops when turned off', async () => {
    const admin = await signUp({ isAdmin: true });
    expect(await (await api('/api/admin/review-link', get(admin.cookie))).json()).toEqual({ link: null });
    const { link, token } = await makeLink(admin.cookie);
    expect(link.url).toMatch(/\/api\/auth\/review\?token=[0-9a-f]{64}$/);
    expect(Date.parse(link.expiresAt) - Date.now()).toBeGreaterThan(89 * 86_400_000);

    const page = await api(`/api/auth/review?token=${token}`);
    expect(page.status).toBe(200);
    expect(await page.text()).toContain('sample business');

    const res = await form('/api/auth/review', token);
    expect(res.status).toBe(302);
    const cookie = /cb_session=[^;]+/.exec(res.headers.get('set-cookie') ?? '')![0];
    const me = await api('/api/admin/settings', get(cookie));
    expect(me.status).toBe(403);
    const user = await env.DB.prepare(`SELECT is_admin FROM users WHERE email = ?1`).bind(REVIEW_EMAIL).first<{ is_admin: number }>();
    expect(user?.is_admin).toBe(0);

    // The link works more than once (several reviewers).
    expect((await form('/api/auth/review', token)).status).toBe(302);

    await api('/api/admin/review-link', { method: 'DELETE', headers: { cookie: admin.cookie, origin: 'https://x' } });
    expect((await api(`/api/auth/review?token=${token}`)).status).toBe(400);
    expect((await form('/api/auth/review', token)).status).toBe(400);
  });

  it('a new link stops the old one, and a wrong token does nothing', async () => {
    const admin = await signUp({ isAdmin: true });
    const first = await makeLink(admin.cookie);
    const second = await makeLink(admin.cookie);
    expect(second.token).not.toBe(first.token);
    expect((await form('/api/auth/review', first.token)).status).toBe(400);
    expect((await form('/api/auth/review', 'a'.repeat(64))).status).toBe(400);
    expect((await form('/api/auth/review', 'short')).status).toBe(400);
    expect((await form('/api/auth/review', second.token)).status).toBe(302);
  });

  const count = async (table: string, companyId: string) =>
    (await env.DB.prepare(`SELECT COUNT(*) AS n FROM ${table} WHERE company_id = ?1`).bind(companyId).first<{ n: number }>())!.n;
  const TABLES = ['contacts', 'jobs', 'documents', 'payments', 'expenses', 'trips', 'audit_log'];
  const snapshot = async (companyId: string) => Object.fromEntries(await Promise.all(TABLES.map(async (t) => [t, await count(t, companyId)])));

  it('making the link fills a sample business once, and leaves real companies alone', async () => {
    const admin = await signUp({ isAdmin: true });
    const real = await signUp();
    await api('/api/contacts', post({ name: 'Real Client' }, real.cookie));
    const realBefore = await snapshot(real.companyId);
    const adminBefore = await snapshot(admin.companyId);

    await makeLink(admin.cookie);
    const reviewer = await env.DB.prepare(`SELECT company_id FROM users WHERE email = ?1`).bind(REVIEW_EMAIL).first<{ company_id: string }>();
    expect(reviewer?.company_id).toBeTruthy();
    const sample = reviewer!.company_id;
    expect(sample).not.toBe(real.companyId);
    expect(sample).not.toBe(admin.companyId);
    const name = await env.DB.prepare(`SELECT name FROM companies WHERE id = ?1`).bind(sample).first<{ name: string }>();
    expect(name?.name).toBe(SAMPLE_NAME);
    const filled = await snapshot(sample);
    expect(filled).toMatchObject({ contacts: 4, jobs: 2, documents: 6, payments: 1, expenses: 4, trips: 2 });

    // A new link, and signing in with it, add nothing.
    const { token } = await makeLink(admin.cookie);
    expect((await form('/api/auth/review', token)).status).toBe(302);
    expect(await snapshot(sample)).toEqual(filled);
    expect(await env.DB.prepare(`SELECT COUNT(*) AS n FROM companies WHERE name = ?1`).bind(SAMPLE_NAME).first<{ n: number }>()).toEqual({ n: 1 });

    expect(await snapshot(real.companyId)).toEqual(realBefore);
    expect(await snapshot(admin.companyId)).toEqual(adminBefore);
  });

  it('the reviewer sees the sample business and an amount still owed', async () => {
    const admin = await signUp({ isAdmin: true });
    const { token } = await makeLink(admin.cookie);
    const res = await form('/api/auth/review', token);
    const cookie = /cb_session=[^;]+/.exec(res.headers.get('set-cookie') ?? '')![0];
    const company = (await (await api('/api/company', get(cookie))).json()) as { name: string };
    expect(company.name).toBe(SAMPLE_NAME);
    const overview = (await (await api('/api/overview', get(cookie))).json()) as Record<string, unknown>;
    expect(JSON.stringify(overview)).toMatch(/[1-9]/);
  });

  const reviewerCookie = async (adminCookie: string) => {
    const { token } = await makeLink(adminCookie);
    const res = await form('/api/auth/review', token);
    return /cb_session=[^;]+/.exec(res.headers.get('set-cookie') ?? '')![0];
  };
  const day = (n: number) => new Date(Date.now() - n * 86_400_000).toISOString().slice(0, 10);

  it('the sample is GST/HST registered, so the HST and subcontractor reports have figures', async () => {
    const admin = await signUp({ isAdmin: true });
    const cookie = await reviewerCookie(admin.cookie);
    const company = (await (await api('/api/company', get(cookie))).json()) as { gstRegistered: boolean };
    expect(company.gstRegistered).toBe(true);
    const periods = (await (await api('/api/reports/hst/periods', get(cookie))).json()) as unknown[];
    expect(periods.length).toBeGreaterThan(0);
    const hst = (await (await api(`/api/reports/hst?from=${day(120)}&to=${day(0)}`, get(cookie))).json()) as {
      taxCollectedCents: number;
      itcCents: number;
    };
    expect(hst.taxCollectedCents).toBeGreaterThan(0);
    expect(hst.itcCents).toBeGreaterThan(0);
    const years = new Set([day(25).slice(0, 4), day(0).slice(0, 4)]);
    let subTotal = 0;
    for (const y of years) {
      const subs = (await (await api(`/api/reports/subs?year=${y}`, get(cookie))).json()) as { name: string; totalCents: number }[];
      subTotal += subs.filter((x) => x.name === 'Rivera Electric').reduce((a, x) => a + x.totalCents, 0);
    }
    expect(subTotal).toBe(113000);
  });

  it('an older sample is rebuilt once with the new contents, and real companies stay the same', async () => {
    const admin = await signUp({ isAdmin: true });
    const real = await signUp();
    await api('/api/contacts', post({ name: 'Real Client' }, real.cookie));
    await makeLink(admin.cookie);
    // Pretend the sample was made by an older version.
    await setSetting(env.DB, 'review_sample_version', '1');
    await env.DB.prepare(`UPDATE companies SET gst_registered = 0 WHERE name = ?1`).bind(SAMPLE_NAME).run();
    const realBefore = await snapshot(real.companyId);
    const adminBefore = await snapshot(admin.companyId);

    await makeLink(admin.cookie);
    expect(await getSetting(env.DB, 'review_sample_version')).toBe(SAMPLE_VERSION);
    const rows = await env.DB.prepare(`SELECT id, gst_registered FROM companies WHERE name = ?1`).bind(SAMPLE_NAME).all<{ id: string; gst_registered: number }>();
    expect(rows.results).toHaveLength(1);
    expect(rows.results[0].gst_registered).toBe(1);
    const once = await snapshot(rows.results[0].id);
    expect(once).toMatchObject({ contacts: 4, documents: 6, expenses: 4 });

    // Signing in again keeps it as it is.
    await reviewerCookie(admin.cookie);
    const again = await env.DB.prepare(`SELECT id FROM companies WHERE name = ?1`).bind(SAMPLE_NAME).first<{ id: string }>();
    expect(again?.id).toBe(rows.results[0].id);
    expect(await snapshot(again!.id)).toEqual(once);

    expect(await snapshot(real.companyId)).toEqual(realBefore);
    expect(await snapshot(admin.companyId)).toEqual(adminBefore);
  });

  it('never erases a company that is not the reviewer sample', async () => {
    const admin = await signUp({ isAdmin: true });
    // A real company that happens to have the sample's name, with a second person in it.
    const other = await signUp();
    await env.DB.prepare(`UPDATE companies SET name = ?1 WHERE id = ?2`).bind(SAMPLE_NAME, other.companyId).run();
    await makeLink(admin.cookie);
    await setSetting(env.DB, 'review_sample_version', '1');
    // The reviewer joins that company somehow: it now has two users, so it must be left alone.
    await env.DB.prepare(`UPDATE users SET company_id = ?1 WHERE email = ?2`).bind(other.companyId, REVIEW_EMAIL).run();
    await makeLink(admin.cookie);
    expect(await env.DB.prepare(`SELECT id FROM companies WHERE id = ?1`).bind(other.companyId).first()).toBeTruthy();
    expect(await env.DB.prepare(`SELECT id FROM users WHERE id = ?1`).bind(other.userId).first()).toBeTruthy();
  });
});
