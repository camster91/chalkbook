// Backend review minors (2026-12-15 review of phase-1-tracker).
import { env } from 'cloudflare:workers';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import { app } from '../src/worker/app';
import { loadCompany, updateCompany } from '../src/worker/company';
import { deleteContact } from '../src/worker/services/contacts';
import { attachReceipt, updateExpense } from '../src/worker/services/expenses';
import { deleteJob } from '../src/worker/services/jobs';
import { claimableFrom, costsBetween } from '../src/worker/services/income';
import { listNotifications } from '../src/worker/services/notifications';
import { setSetting } from '../src/worker/settings';
import { companyDb } from '../src/worker/tenant';
import { api, get, post, resetAuthState, signUp } from './helpers';
import { j, line, newClient, newDoc, newJob, pay, sentInvoice } from './doc-helpers';

beforeEach(resetAuthState);

describe('M1: one rule for a registered company with no registration date', () => {
  it('tax on expenses is claimable throughout, as taxable() says', () => {
    expect(claimableFrom({ gst_registered: 1, gst_registered_from: null })).toBe('0000-01-01');
    expect(claimableFrom({ gst_registered: 0, gst_registered_from: null })).toBe('9999-12-31');
    expect(claimableFrom({ gst_registered: 1, gst_registered_from: '2026-02-01' })).toBe('2026-02-01');
  });
});

describe('M2: meals cost before tax keeps the half of the tax that cannot be claimed', () => {
  it('a $113 meal with $13 tax costs $106.50 before tax; materials cost $100', async () => {
    const { cookie, companyId } = await signUp();
    for (const category of ['meals', 'materials']) {
      const r = await api('/api/expenses', post({ expenseDate: '2026-06-15', category, totalCents: 11300, taxPaidCents: 1300, sellerGstNumber: '123456789RT0001' }, cookie));
      expect(r.status).toBe(201);
    }
    const company = (await loadCompany(env.DB, companyId))!;
    expect(await costsBetween(companyDb(env.DB, companyId), company, '2026-06-01', '2026-06-30')).toBe(10650 + 10000);
  });
});

describe('M3: amounts are capped at $10 million', () => {
  it('a document over $10M is too large; a payment, deposit or expense over $10M too', async () => {
    const { cookie } = await signUp();
    const client = await newClient(cookie);
    const big = await newDoc(cookie, client.id, { lines: [line(100_000_000_000)] }); // $1 billion
    expect(big.res.status).toBe(422);
    expect(big.body).toMatchObject({ error: 'too_large', field: 'lines' });
    const ok = await sentInvoice(cookie, client.id, { lines: [line(500_000_000)] }); // $5M + tax
    const p = await pay(cookie, ok.id, 1_000_000_001);
    expect(p.res.status).toBe(422);
    expect(p.body).toMatchObject({ error: 'too_large', field: 'amountCents' });
    const d = await api('/api/deposits', post({ clientId: client.id, amountCents: 1_000_000_001, receivedDate: '2026-06-01', method: 'cash' }, cookie));
    expect(d.status).toBe(422);
    const e = await api('/api/expenses', post({ expenseDate: '2026-06-15', category: 'materials', totalCents: 1_000_000_001 }, cookie));
    expect(e.status).toBe(422);
  });
});

describe('M6: an expense removed while it is being edited', () => {
  const PNG = new Uint8Array([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a, 1, 2, 3, 4]);
  async function setup() {
    const s = await signUp();
    const ex = await j(await api('/api/expenses', post({ expenseDate: '2026-06-15', category: 'materials', totalCents: 1000 }, s.cookie)));
    const company = (await loadCompany(env.DB, s.companyId))!;
    const removeNow = async () => {
      expect((await api(`/api/expenses/${ex.id}`, { method: 'DELETE', headers: { cookie: s.cookie } })).status).toBe(200);
    };
    const updates = async () =>
      (await env.DB.prepare(`SELECT COUNT(*) AS n FROM audit_log WHERE company_id = ?1 AND entity = 'expense' AND action = 'update'`).bind(s.companyId).first<{ n: number }>())!.n;
    return { ...s, ex, company, cdb: companyDb(env.DB, s.companyId), removeNow, updates };
  }

  it('an edit says removed and writes no update audit row', async () => {
    const t = await setup();
    const res = await updateExpense(t.cdb, t.company, t.ex.id, { totalCents: 2000 }, { actor: 'user' }, { beforeWrite: t.removeNow });
    expect(res.ok).toBe(false);
    if (!res.ok) expect(res.fail).toMatchObject({ status: 409, error: 'removed' });
    expect(await t.updates()).toBe(0);
    expect((await env.DB.prepare(`SELECT total_cents FROM expenses WHERE id = ?1`).bind(t.ex.id).first<{ total_cents: number }>())!.total_cents).toBe(1000);
  });

  it('a receipt says removed, leaves no object behind and writes no audit row', async () => {
    const t = await setup();
    const res = await attachReceipt(t.cdb, t.company, t.ex.id, { read: async () => PNG }, { actor: 'user' }, {
      bucket: env.RECEIPTS, beforeWrite: t.removeNow,
    });
    expect(res.ok).toBe(false);
    if (!res.ok) expect(res.fail).toMatchObject({ status: 409, error: 'removed' });
    expect(await t.updates()).toBe(0);
    expect((await env.RECEIPTS.list({ prefix: `receipts/${t.companyId}/` })).objects).toHaveLength(0);
  });
});

describe('M7: deleting a contact or job that gets used in between', () => {
  it('a document made for the client after the check stops the delete (in_use)', async () => {
    const { cookie, companyId } = await signUp();
    const client = await newClient(cookie);
    const company = (await loadCompany(env.DB, companyId))!;
    const res = await deleteContact(companyDb(env.DB, companyId), company, client.id, { actor: 'user' }, {
      beforeWrite: async () => void (await newDoc(cookie, client.id)),
    });
    expect(res.ok).toBe(false);
    if (!res.ok) expect(res.fail).toMatchObject({ status: 409, error: 'in_use' });
    expect((await api(`/api/contacts/${client.id}`, get(cookie))).status).toBe(200);
  });

  it('a trip on the job made after the check stops the delete (in_use)', async () => {
    const { cookie, companyId } = await signUp();
    const client = await newClient(cookie);
    const job = await newJob(cookie, client.id);
    const company = (await loadCompany(env.DB, companyId))!;
    const res = await deleteJob(companyDb(env.DB, companyId), company, job.id, { actor: 'user' }, {
      beforeWrite: async () => void (await api('/api/trips', post({ tripDate: '2026-06-01', kmTenths: 10, jobId: job.id }, cookie))),
    });
    expect(res.ok).toBe(false);
    expect((await api(`/api/jobs/${job.id}`, get(cookie))).status).toBe(200);
  });

  it('with nothing in the way, the delete still works', async () => {
    const { cookie, companyId } = await signUp();
    const client = await newClient(cookie);
    const company = (await loadCompany(env.DB, companyId))!;
    expect((await deleteContact(companyDb(env.DB, companyId), company, client.id, { actor: 'user' })).ok).toBe(true);
  });
});

describe('M8: a client with invoices or deposits cannot become a subcontractor', () => {
  it('refuses with in_use for a document, and for a deposit', async () => {
    const { cookie } = await signUp();
    const a = await newClient(cookie);
    await newDoc(cookie, a.id);
    expect((await api(`/api/contacts/${a.id}`, post({ type: 'sub' }, cookie, 'PATCH'))).status).toBe(409);
    const b = await newClient(cookie, { name: 'Bea' });
    expect((await api('/api/deposits', post({ clientId: b.id, amountCents: 1000, receivedDate: '2026-06-01', method: 'cash' }, cookie))).status).toBe(201);
    expect((await api(`/api/contacts/${b.id}`, post({ type: 'sub' }, cookie, 'PATCH'))).status).toBe(409);
    const c = await newClient(cookie, { name: 'Cy' });
    expect((await api(`/api/contacts/${c.id}`, post({ type: 'sub' }, cookie, 'PATCH'))).status).toBe(200);
  });
});

describe('M5: saving company settings never moves the invoice or quote counter back', () => {
  it('an invoice numbered between the read and the write keeps its place', async () => {
    const { cookie, companyId, userId } = await signUp();
    const before = (await loadCompany(env.DB, companyId))!;
    const client = await newClient(cookie);
    await newDoc(cookie, client.id); // takes INV number 1, the counter moves to 2
    await newDoc(cookie, client.id, { kind: 'quote' });
    const res = await updateCompany(env.DB, { id: userId }, before, { name: 'New Name' });
    expect(res).toMatchObject({ name: 'New Name', next_invoice_number: 2, next_quote_number: 2 });
  });
});

describe('M13: errors are JSON with the same shape on every route', () => {
  it('an unexpected error on /api is a JSON 500 server_error', async () => {
    const { cookie } = await signUp();
    // defineProperty, not assignment: a setter on env would change env.DB for every later test.
    const broken = Object.create(env, {
      DB: { value: new Proxy(env.DB, {
        get(t, k) {
          if (k === 'prepare') return (sql: string) => { if (/FROM jobs/.test(sql)) throw new Error('boom'); return t.prepare(sql); };
          const v = (t as any)[k];
          return typeof v === 'function' ? v.bind(t) : v;
        },
      }) },
    });
    const err = vi.spyOn(console, 'error').mockImplementation(() => {});
    const res = await app.request('https://x/api/jobs', { headers: { cookie } }, broken);
    expect(res.status).toBe(500);
    expect(await res.json()).toEqual({ error: 'server_error' });
    expect(err).toHaveBeenCalled();
    err.mockRestore();
  });

  it('contacts and jobs use invalid_input like every other route, and import too', async () => {
    const { cookie } = await signUp();
    expect(await j(await api('/api/contacts', post({ name: '' }, cookie)))).toMatchObject({ error: 'invalid_input', field: 'name' });
    expect(await j(await api('/api/jobs', post({ name: '' }, cookie)))).toMatchObject({ error: 'invalid_input', field: 'name' });
    const imp = await api('/api/contacts/import', { method: 'POST', headers: { cookie, 'content-type': 'application/json' }, body: '{"csv": 5}' });
    expect(await j(imp)).toMatchObject({ error: 'invalid_input', field: 'csv' });
  });
});

describe('M16: the notifications bell', () => {
  it('marking notifications seen does not use up the write limit', async () => {
    const { cookie } = await signUp();
    await setSetting(env.DB, 'write_limit_per_hour', '1');
    for (let i = 0; i < 3; i++) expect((await api('/api/notifications/seen', post({}, cookie))).status).toBe(200);
    expect((await api('/api/contacts', post({ name: 'Ann' }, cookie))).status).toBe(201);
  });

  it('a dated item is compared with the local date of the last look, not the UTC timestamp', async () => {
    const { cookie, companyId } = await signUp();
    const client = await newClient(cookie);
    await sentInvoice(cookie, client.id, { issueDate: '2026-11-14', dueDate: '2026-12-14' });
    const company = (await loadCompany(env.DB, companyId))!;
    // Toronto: looked at 22:00 on Dec 14 (03:00 UTC on Dec 15). Now it is 01:00 on Dec 15 and the
    // invoice has just become overdue (dated Dec 15): that is new since the look.
    const r = await listNotifications(companyDb(env.DB, companyId), company, '2026-12-15T03:00:00.000Z', new Date('2026-12-15T06:00:00Z'));
    expect(r.items.map((i) => i.kind)).toContain('overdue_invoice');
    expect(r.unseen).toBe(true);
    // Looked again at 02:00 local on Dec 15: seen.
    const again = await listNotifications(companyDb(env.DB, companyId), company, '2026-12-15T07:00:00.000Z', new Date('2026-12-15T08:00:00Z'));
    expect(again.unseen).toBe(false);
  });
});

describe('F-M5 support: a HEAD check before a download', () => {
  it('answers HEAD on the download routes: 200 signed in, 401 signed out', async () => {
    const { cookie } = await signUp();
    const client = await newClient(cookie);
    const inv = await sentInvoice(cookie, client.id);
    for (const path of ['/api/export/all', '/api/export/pack?from=2026-01-01&to=2026-12-31', `/api/documents/${inv.id}/pdf`]) {
      expect((await api(path, { method: 'HEAD', headers: { cookie } })).status, path).toBe(200);
      expect((await api(path, { method: 'HEAD' })).status, path).toBe(401);
    }
  });
});

describe('F-M13 support: list filters so screens load only what they show', () => {
  it('documents: clientId and limit', async () => {
    const { cookie } = await signUp();
    const a = await newClient(cookie);
    const b = await newClient(cookie, { name: 'Bea' });
    for (let i = 0; i < 3; i++) await newDoc(cookie, a.id);
    await newDoc(cookie, b.id);
    expect(((await j(await api(`/api/documents?clientId=${b.id}`, get(cookie)))) as unknown as unknown[]).length).toBe(1);
    expect(((await j(await api('/api/documents?limit=2', get(cookie)))) as unknown as unknown[]).length).toBe(2);
    expect((await api('/api/documents?limit=0', get(cookie))).status).toBe(422);
    expect((await api('/api/documents?clientId=', get(cookie))).status).toBe(422);
  });

  it('expenses: paidToContactId', async () => {
    const { cookie } = await signUp();
    const sub = await j(await api('/api/contacts', post({ name: 'Mike Drywall', type: 'sub' }, cookie)));
    await api('/api/expenses', post({ expenseDate: '2026-06-15', category: 'subcontractors', totalCents: 1000, paidToContactId: sub.id }, cookie));
    await api('/api/expenses', post({ expenseDate: '2026-06-15', category: 'materials', totalCents: 1000 }, cookie));
    const got = (await j(await api(`/api/expenses?paidToContactId=${sub.id}`, get(cookie)))) as unknown as { paidToContactId: string }[];
    expect(got.map((e) => e.paidToContactId)).toEqual([sub.id]);
  });

  it('payments: every payment on one job, with the invoice number', async () => {
    const { cookie } = await signUp();
    const client = await newClient(cookie);
    const job = await newJob(cookie, client.id);
    const inv = await sentInvoice(cookie, client.id, { jobId: job.id });
    const other = await sentInvoice(cookie, client.id);
    await pay(cookie, inv.id, 1000);
    await pay(cookie, other.id, 1000);
    const got = (await j(await api(`/api/payments?jobId=${job.id}`, get(cookie)))) as unknown as { documentId: string; documentNumber: string }[];
    expect(got).toEqual([expect.objectContaining({ documentId: inv.id, documentNumber: inv.number })]);
  });
});
