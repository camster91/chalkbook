import { env } from 'cloudflare:workers';
import { beforeEach, describe, expect, it } from 'vitest';
import { loadCompany } from '../src/worker/company';
import { createExpense } from '../src/worker/services/expenses';
import { getOverview } from '../src/worker/services/overview';
import { cashflow } from '../src/worker/services/reports';
import { companyDb } from '../src/worker/tenant';
import { api, get, post, resetAuthState, signUp } from './helpers';
import { act, del, j, line, newClient, newDoc, newJob, pay, sentInvoice, type Json } from './doc-helpers';

beforeEach(resetAuthState);

const NOW = new Date('2026-12-14T17:00:00Z'); // 2026-12-14 in Toronto
const expense = (cookie: string, b: Json = {}) =>
  api('/api/expenses', post({ expenseDate: '2026-12-01', category: 'materials', totalCents: 5000, taxPaidCents: 0, ...b }, cookie)).then(j);
const setCompany = (companyId: string, sql: string, ...params: unknown[]) =>
  env.DB.prepare(`UPDATE companies SET ${sql} WHERE id = ?1`).bind(companyId, ...params).run();
const torontoToday = () => new Intl.DateTimeFormat('en-CA', { timeZone: 'America/Toronto' }).format(new Date());
const addDays = (d: string, n: number) => new Date(Date.parse(`${d}T00:00:00Z`) + n * 86_400_000).toISOString().slice(0, 10);

async function svc(companyId: string) {
  return { cdb: companyDb(env.DB, companyId), company: (await loadCompany(env.DB, companyId))! };
}
async function overview(companyId: string, query: Record<string, string> = {}, now = NOW) {
  const { cdb, company } = await svc(companyId);
  const r = await getOverview(cdb, company, query, now);
  if (!r.ok) throw new Error(`overview failed ${JSON.stringify(r.fail)}`);
  return r.value as Json;
}

describe('overview', () => {
  it('an empty company gets zeros, never nulls, and no small supplier figure when registered', async () => {
    const { cookie } = await signUp();
    const res = await api('/api/overview', get(cookie));
    expect(res.status).toBe(200);
    expect(await res.json()).toEqual({
      owedToYouCents: 0, overdueCents: 0, depositsHeldCents: 0,
      income: { cents: 0, prevCents: 0 }, expenses: { cents: 0, prevCents: 0 },
      hstSetAsideCents: 0, unconfirmedCount: 0, started: { client: false, invoice: false, expense: false },
    });
  });

  it('a company that is not registered also gets the small supplier figure', async () => {
    const { cookie } = await signUp({ gstRegistered: false });
    expect(await j(await api('/api/overview', get(cookie)))).toMatchObject({
      hstSetAsideCents: 0,
      smallSupplier: { status: 'under', thisQuarterCents: 0, lastFourQuartersCents: 0, chargeFrom: null, registerBy: null },
    });
  });

  it('works out every number for a seeded company', async () => {
    const { cookie, companyId } = await signUp();
    await setCompany(companyId, `hst_filing = 'quarterly', books_start = '2026-01-01'`);
    const client = await newClient(cookie);
    // A: sent 2026-11-01, due 2026-12-01 (overdue on 2026-12-14). $113.00.
    const a = await sentInvoice(cookie, client.id, { issueDate: '2026-11-01', dueDate: '2026-12-01' });
    await pay(cookie, a.id, 3000, { paidDate: '2026-12-01' });
    // B: sent 2026-12-10, not yet due. A removed payment on it counts nowhere.
    const b = await sentInvoice(cookie, client.id, { issueDate: '2026-12-10' });
    const gone = await pay(cookie, b.id, 1000, { paidDate: '2026-12-05' });
    await api(`/api/payments/${gone.body.id}`, del(cookie));
    // C: paid in full on 2026-11-30.
    const c = await sentInvoice(cookie, client.id, { issueDate: '2026-11-02' });
    await pay(cookie, c.id, 11300, { paidDate: '2026-11-30' });
    // Draft and void owe nothing.
    await newDoc(cookie, client.id, { issueDate: '2026-12-01' });
    const v = await sentInvoice(cookie, client.id, { issueDate: '2026-12-02' });
    await api(`/api/documents/${v.id}/void`, act(cookie));
    // Deposits: 700 held, 400 removed, 900 applied to A (paid 2026-11-01, the issue date).
    const dep = (b: Json) => api('/api/deposits', post({ clientId: client.id, method: 'cash', receivedDate: '2026-10-01', ...b }, cookie)).then(j);
    await dep({ amountCents: 700 });
    const removed = await dep({ amountCents: 400 });
    await api(`/api/deposits/${removed.id}`, del(cookie));
    const applied = await dep({ amountCents: 900 });
    expect((await api(`/api/deposits/${applied.id}/apply`, post({ documentId: a.id }, cookie))).status).toBe(200);
    // Expenses: 5000 (575 tax) today, 2000 in November, a removed one and a future one.
    await expense(cookie, { expenseDate: '2026-12-14', totalCents: 5000, taxPaidCents: 575 });
    await expense(cookie, { expenseDate: '2026-11-15', totalCents: 2000 });
    const rx = await expense(cookie, { expenseDate: '2026-12-02', totalCents: 9999 });
    await api(`/api/expenses/${rx.id}`, del(cookie));
    await expense(cookie, { expenseDate: '2026-12-20', totalCents: 4444 });

    const o = await overview(companyId);
    expect(o).toEqual({
      owedToYouCents: 7400 + 11300,
      overdueCents: 7400,
      depositsHeldCents: 700,
      // Before tax: $30.00 of a $113.00 invoice is $26.55 before HST; $113.00 is $100.00; $9.00 is $7.96.
      income: { cents: 2655, prevCents: 10000 + 796 },
      // $50.00 with $5.75 tax claimable is $44.25 before tax.
      expenses: { cents: 4425, prevCents: 2000 },
      // Q4 2026: 3 x 1300 collected (A, B, C) less 575 claimed back.
      hstSetAsideCents: 3900 - 575,
      unconfirmedCount: 0,
      started: { client: true, invoice: true, expense: true },
    });

    // Three months: 2026-10-01..2026-12-14, before it 2026-07-01..2026-09-30.
    const o3 = await overview(companyId, { range: '3' });
    expect(o3.income).toEqual({ cents: 2655 + 10000 + 796, prevCents: 0 });
    expect(o3.expenses).toEqual({ cents: 4425 + 2000, prevCents: 0 });
  });

  it('the set-aside figure never goes below zero, and is zero when the method is not supported', async () => {
    const { cookie, companyId } = await signUp();
    await setCompany(companyId, `hst_filing = 'monthly', books_start = '2026-01-01'`);
    await expense(cookie, { expenseDate: '2026-12-03', totalCents: 11300, taxPaidCents: 1300, sellerGstNumber: '123456789RT0001' });
    expect((await overview(companyId)).hstSetAsideCents).toBe(0);
    const client = await newClient(cookie);
    await sentInvoice(cookie, client.id, { issueDate: '2026-12-04', lines: [line(20000)] }); // 2600
    expect((await overview(companyId)).hstSetAsideCents).toBe(1300);
    await setCompany(companyId, 'uses_quick_method = 1');
    expect((await overview(companyId)).hstSetAsideCents).toBe(0);
  });

  it('uses the current filing period, not the calendar quarter', async () => {
    const { cookie, companyId } = await signUp();
    await setCompany(companyId, `hst_filing = 'annual', books_start = '2026-01-01'`);
    const client = await newClient(cookie);
    await sentInvoice(cookie, client.id, { issueDate: '2026-02-01' });
    expect((await overview(companyId)).hstSetAsideCents).toBe(1300);
  });

  it('uses the company time zone: Vancouver at 01:00 UTC on Dec 1 is still November', async () => {
    const { cookie, companyId } = await signUp();
    await setCompany(companyId, `time_zone = 'America/Vancouver'`);
    const client = await newClient(cookie);
    const inv = await sentInvoice(cookie, client.id, { issueDate: '2026-11-01', lines: [line(50000)] });
    await pay(cookie, inv.id, 100, { paidDate: '2026-11-30' });
    await pay(cookie, inv.id, 200, { paidDate: '2026-12-01' });
    await pay(cookie, inv.id, 400, { paidDate: '2026-10-31' });
    const o = await overview(companyId, {}, new Date('2026-12-01T01:00:00Z'));
    // Before tax ($500 + 13%): 100 -> 88, 200 -> 177, 400 -> 354.
    expect(o.income).toEqual({ cents: 88, prevCents: 354 });
    // At 06:00 UTC Vancouver is still on Nov 30 while Toronto is on Dec 1.
    expect((await overview(companyId, {}, new Date('2026-12-01T06:00:00Z'))).income).toEqual({ cents: 88, prevCents: 354 });
    await setCompany(companyId, `time_zone = 'America/Toronto'`);
    expect((await overview(companyId, {}, new Date('2026-12-01T06:00:00Z'))).income).toEqual({ cents: 177, prevCents: 88 });
  });

  it('counts a payment on the first day of the range and leaves out the day before (today, by HTTP)', async () => {
    const { cookie } = await signUp();
    const client = await newClient(cookie);
    const first = `${torontoToday().slice(0, 7)}-01`;
    const inv = await sentInvoice(cookie, client.id, { issueDate: '2026-01-01', lines: [line(50000)] });
    await pay(cookie, inv.id, 1234, { paidDate: first });
    await pay(cookie, inv.id, 4321, { paidDate: addDays(first, -1) });
    const o = await j(await api('/api/overview?range=1', get(cookie)));
    expect(o.income).toEqual({ cents: 1092, prevCents: 3824 }); // before 13% HST
  });

  it('unconfirmedCount matches the list to confirm', async () => {
    const { cookie, companyId } = await signUp();
    const { cdb, company } = await svc(companyId);
    await createExpense(cdb, company, { expenseDate: '2026-12-01', category: 'fuel', totalCents: 5000 }, { actor: 'ai' });
    await createExpense(cdb, company, { expenseDate: '2020-01-01', category: 'fuel', totalCents: 5000 }, { actor: 'ai' });
    const list = (await (await api('/api/unconfirmed', get(cookie))).json()) as Json[];
    expect(list).toHaveLength(2);
    expect((await j(await api('/api/overview', get(cookie)))).unconfirmedCount).toBe(2);
  });

  it('a company that is not registered sees how close it is to the small supplier limit', async () => {
    const { cookie, companyId } = await signUp({ gstRegistered: false });
    const client = await newClient(cookie);
    await sentInvoice(cookie, client.id, { issueDate: '2026-03-01', lines: [line(1_000_000)] });
    await sentInvoice(cookie, client.id, { issueDate: '2026-11-01', lines: [line(1_600_000)] });
    await newDoc(cookie, client.id, { issueDate: '2026-11-02', lines: [line(1_000_000)] }); // draft: not a sale
    expect((await overview(companyId)).smallSupplier).toEqual({
      thisQuarterCents: 1_600_000, lastFourQuartersCents: 2_600_000, status: 'near', chargeFrom: null, registerBy: null,
    });
  });

  it('refuses a range other than 1, 3 or 6', async () => {
    const { cookie } = await signUp();
    for (const r of ['0', '2', '12', 'x', '', '1.0']) {
      expect((await api(`/api/overview?range=${r}`, get(cookie))).status, r).toBe(422);
    }
    expect((await api('/api/overview?range=6', get(cookie))).status).toBe(200);
  });

  it("never includes another company's rows", async () => {
    const a = await signUp();
    const b = await signUp();
    const client = await newClient(a.cookie);
    const inv = await sentInvoice(a.cookie, client.id, { issueDate: '2026-11-01', dueDate: '2026-11-15' });
    await pay(a.cookie, inv.id, 100, { paidDate: '2026-12-01' });
    await expense(a.cookie);
    await api('/api/deposits', post({ clientId: client.id, method: 'cash', receivedDate: '2026-10-01', amountCents: 500 }, a.cookie));
    const { cdb, company } = await svc(a.companyId);
    await createExpense(cdb, company, { expenseDate: '2026-12-01', category: 'fuel', totalCents: 5000 }, { actor: 'ai' });
    expect(await overview(b.companyId)).toEqual({
      owedToYouCents: 0, overdueCents: 0, depositsHeldCents: 0,
      income: { cents: 0, prevCents: 0 }, expenses: { cents: 0, prevCents: 0 },
      hstSetAsideCents: 0, unconfirmedCount: 0, started: { client: false, invoice: false, expense: false },
    });
    expect((await overview(a.companyId)).owedToYouCents).toBeGreaterThan(0);
  });
});

describe('cash flow', () => {
  it('returns exactly six months, oldest first, ending this month, zeros when empty', async () => {
    const { cookie } = await signUp();
    const res = await api('/api/cashflow?months=6', get(cookie));
    expect(res.status).toBe(200);
    const rows = (await res.json()) as Json[];
    expect(rows).toHaveLength(6);
    expect(rows.at(-1)!.month).toBe(torontoToday().slice(0, 7));
    expect(rows.every((r) => r.inCents === 0 && r.outCents === 0)).toBe(true);
    expect(rows.map((r) => r.month)).toEqual([...rows.map((r) => r.month)].sort());
  });

  it('puts payments in and expenses out by month, leaving out removed rows and other months', async () => {
    const { cookie, companyId } = await signUp();
    const client = await newClient(cookie);
    const inv = await sentInvoice(cookie, client.id, { issueDate: '2026-09-01', lines: [line(100000)] });
    await pay(cookie, inv.id, 100, { paidDate: '2026-09-30' }); // before the window
    await pay(cookie, inv.id, 200, { paidDate: '2026-10-01' });
    await pay(cookie, inv.id, 300, { paidDate: '2026-12-31' });
    const gone = await pay(cookie, inv.id, 400, { paidDate: '2026-11-11' });
    await api(`/api/payments/${gone.body.id}`, del(cookie));
    await expense(cookie, { expenseDate: '2026-11-05', totalCents: 1000 });
    const rx = await expense(cookie, { expenseDate: '2026-11-06', totalCents: 2000 });
    await api(`/api/expenses/${rx.id}`, del(cookie));
    await expense(cookie, { expenseDate: '2027-01-01', totalCents: 3000 }); // after the window
    const { cdb, company } = await svc(companyId);
    const r = await cashflow(cdb, company, { months: '3' }, NOW);
    expect(r).toEqual({
      ok: true,
      value: [
        { month: '2026-10', inCents: 200, outCents: 0 },
        { month: '2026-11', inCents: 0, outCents: 1000 },
        { month: '2026-12', inCents: 300, outCents: 0 },
      ],
    });
    const twelve = await cashflow(cdb, company, { months: '12' }, NOW);
    expect(twelve.ok && twelve.value.map((x) => x.month)[0]).toBe('2026-01');
    const def = await cashflow(cdb, company, {}, NOW);
    expect(def.ok && def.value).toHaveLength(6);
  });

  it('refuses other month counts', async () => {
    const { cookie } = await signUp();
    for (const m of ['1', '4', '24', 'x', '']) expect((await api(`/api/cashflow?months=${m}`, get(cookie))).status, m).toBe(422);
  });

  it("never includes another company's rows", async () => {
    const a = await signUp();
    const b = await signUp();
    await expense(a.cookie, { expenseDate: torontoToday() });
    const rows = (await (await api('/api/cashflow?months=3', get(b.cookie))).json()) as Json[];
    expect(rows.every((r) => r.outCents === 0)).toBe(true);
  });
});

describe('search', () => {
  const search = async (cookie: string, q: string) => {
    const res = await api(`/api/search?q=${encodeURIComponent(q)}`, get(cookie));
    return { status: res.status, body: (await res.json()) as Json[] };
  };

  it('finds an invoice by number, a client by part of the name, a job and an expense seller', async () => {
    const { cookie } = await signUp();
    const client = await newClient(cookie, { name: 'Annabel Smith', email: 'ann@example.test' });
    const inv = await newDoc(cookie, client.id);
    const quote = await newDoc(cookie, client.id, { kind: 'quote' });
    const job = await newJob(cookie, client.id, { name: 'Kitchen reno' });
    const exp = await expense(cookie, { sellerName: 'Home Depot', totalCents: 4200 });

    const byNumber = await search(cookie, 'inv-0001');
    expect(byNumber.status).toBe(200);
    expect(byNumber.body).toEqual([
      { kind: 'invoice', id: inv.body.id, title: 'INV-0001', subtitle: 'Annabel Smith', amountCents: 11300 },
    ]);
    expect((await search(cookie, 'Q-0001')).body).toMatchObject([{ kind: 'quote', id: quote.body.id }]);
    expect((await search(cookie, 'nabel')).body).toMatchObject([{ kind: 'client', id: client.id, title: 'Annabel Smith' }]);
    expect((await search(cookie, 'KITCHEN')).body).toMatchObject([{ kind: 'job', id: job.id, title: 'Kitchen reno', subtitle: 'Annabel Smith' }]);
    expect((await search(cookie, 'depot')).body).toMatchObject([{ kind: 'expense', id: exp.id, title: 'Home Depot', amountCents: 4200 }]);
  });

  it('leaves out removed expenses', async () => {
    const { cookie } = await signUp();
    const exp = await expense(cookie, { sellerName: 'Home Depot' });
    await api(`/api/expenses/${exp.id}`, del(cookie));
    expect((await search(cookie, 'depot')).body).toEqual([]);
  });

  it('takes % and _ literally', async () => {
    const { cookie } = await signUp();
    await newClient(cookie, { name: '100% Pure' });
    await newClient(cookie, { name: 'Bob Builder' });
    await newClient(cookie, { name: 'a_b Ltd' });
    expect((await search(cookie, '0%')).body.map((x) => x.title)).toEqual(['100% Pure']);
    expect((await search(cookie, '%%')).body).toEqual([]);
    expect((await search(cookie, 'b%')).body).toEqual([]);
    expect((await search(cookie, 'a_b')).body.map((x) => x.title)).toEqual(['a_b Ltd']);
    expect((await search(cookie, '__')).body).toEqual([]);
    expect((await search(cookie, '\\%')).body).toEqual([]);
  });

  it('returns at most 20 results', async () => {
    const { cookie } = await signUp();
    for (let i = 0; i < 25; i++) await newClient(cookie, { name: `Bob ${i}` });
    expect((await search(cookie, 'bob')).body).toHaveLength(20);
  });

  it('refuses a query shorter than 2 or longer than 60 characters', async () => {
    const { cookie } = await signUp();
    for (const q of ['', 'a', '  ', ' a ', 'x'.repeat(61)]) expect((await search(cookie, q)).status, q).toBe(422);
    expect((await api('/api/search', get(cookie))).status).toBe(422);
    expect((await search(cookie, 'x'.repeat(60))).status).toBe(200);
  });

  it("never returns another company's rows", async () => {
    const a = await signUp();
    const b = await signUp();
    const client = await newClient(a.cookie, { name: 'Secret Client' });
    await newDoc(a.cookie, client.id);
    await newJob(a.cookie, client.id, { name: 'Secret job' });
    await expense(a.cookie, { sellerName: 'Secret seller' });
    expect((await search(b.cookie, 'secret')).body).toEqual([]);
    expect((await search(b.cookie, 'INV')).body).toEqual([]);
    expect((await search(a.cookie, 'secret')).body).toHaveLength(3);
  });
});

describe('notifications', () => {
  const list = async (cookie: string) => j(await api('/api/notifications', get(cookie)));

  it('lists an overdue invoice and turns unseen off once seen', async () => {
    const { cookie } = await signUp();
    const client = await newClient(cookie, { name: 'Late Payer' });
    const inv = await sentInvoice(cookie, client.id, { issueDate: '2026-06-01', dueDate: '2026-07-01' });
    await sentInvoice(cookie, client.id, { issueDate: '2026-06-01', dueDate: '2099-01-01' }); // not due
    const before = await list(cookie);
    expect(before.unseen).toBe(true);
    expect(before.items).toEqual([
      expect.objectContaining({ kind: 'overdue_invoice', link: `/invoices/${inv.id}`, at: '2026-07-02' }),
    ]);
    expect(before.items[0].title).toContain('INV-0001');
    expect(before.items[0].body).toContain('Late Payer');
    const seen = await api('/api/notifications/seen', post({}, cookie));
    expect(seen.status).toBe(200);
    const after = await list(cookie);
    expect(after.unseen).toBe(false);
    expect(after.items).toHaveLength(1);
  });

  it('an empty list is not unseen', async () => {
    const { cookie } = await signUp();
    expect(await list(cookie)).toEqual({ items: [], unseen: false });
  });

  it('lists AI entries waiting, and expenses that need the seller GST number, newest first', async () => {
    const { cookie, companyId, userId } = await signUp();
    const { cdb, company } = await svc(companyId);
    const flagged = await expense(cookie, { totalCents: 11300, taxPaidCents: 1300 });
    await env.DB.prepare(`UPDATE expenses SET created_at = '2026-12-01T00:00:00.000Z' WHERE id = ?1`).bind(flagged.id).run();
    const ai = await createExpense(cdb, company, { expenseDate: '2026-12-01', category: 'fuel', totalCents: 5000 }, { actor: 'ai' }, new Date('2026-12-10T00:00:00Z'));
    if (!ai.ok) throw new Error('ai');
    const res = await list(cookie);
    expect(res.items.map((x: Json) => [x.kind, x.link, x.at])).toEqual([
      ['ai_entries', '/to-confirm', '2026-12-10T00:00:00.000Z'],
      ['needs_gst_number', `/expenses/${flagged.id}`, '2026-12-01T00:00:00.000Z'],
    ]);
    for (const x of res.items) for (const k of ['kind', 'title', 'body', 'link', 'at']) expect(typeof x[k], k).toBe('string');
    // Seen after the newest item: not unseen. Seen before it: unseen.
    await env.DB.prepare(`UPDATE users SET notifications_seen_at = '2026-12-10T00:00:01.000Z' WHERE id = ?1`).bind(userId).run();
    expect((await list(cookie)).unseen).toBe(false);
    await env.DB.prepare(`UPDATE users SET notifications_seen_at = '2026-12-09T23:59:59.000Z' WHERE id = ?1`).bind(userId).run();
    expect((await list(cookie)).unseen).toBe(true);
  });

  it('a company that is not registered and near the limit gets one small supplier item', async () => {
    const { cookie } = await signUp({ gstRegistered: false });
    const client = await newClient(cookie);
    await sentInvoice(cookie, client.id, { issueDate: torontoToday(), lines: [line(2_600_000)] });
    const res = await list(cookie);
    expect(res.items).toEqual([expect.objectContaining({ kind: 'small_supplier', at: torontoToday() })]);
    expect(res.items[0].link.startsWith('/')).toBe(true);
  });

  it("never shows another company's items, and seen is per user", async () => {
    const a = await signUp();
    const b = await signUp();
    const client = await newClient(a.cookie);
    await sentInvoice(a.cookie, client.id, { issueDate: '2026-06-01', dueDate: '2026-07-01' });
    expect(await list(b.cookie)).toEqual({ items: [], unseen: false });
    await api('/api/notifications/seen', post({}, b.cookie));
    expect((await list(a.cookie)).unseen).toBe(true);
  });
});

describe('must register for GST/HST', () => {
  const create = (cookie: string, clientId: string, b: Json) =>
    api('/api/documents', post({ kind: 'invoice', clientId, lines: [line()], ...b }, cookie));

  it('refuses sending an invoice that takes sales in one quarter past $30,000, from that sale on (drafts save)', async () => {
    const { cookie } = await signUp({ gstRegistered: false });
    const client = await newClient(cookie);
    await sentInvoice(cookie, client.id, { issueDate: '2026-01-15', lines: [line(2_000_000)] });
    const res = await create(cookie, client.id, { issueDate: '2026-02-10', lines: [line(1_500_000)] });
    expect(res.status).toBe(201);
    const send = await api(`/api/documents/${(await j(res)).id}/send`, act(cookie));
    expect(send.status).toBe(422);
    const body = await j(send);
    expect(body).toMatchObject({ error: 'must_register_gst', chargeFrom: '2026-02-10', registerBy: '2026-03-11' });
    expect(body.message).toContain('February 10, 2026');
    expect(body.message).toContain('March 11, 2026');
    // A smaller one is fine (near), and quotes are never refused.
    const small = await j(await create(cookie, client.id, { issueDate: '2026-02-10', lines: [line(900_000)] }));
    expect((await api(`/api/documents/${small.id}/send`, act(cookie))).status).toBe(200);
    const q = await j(await create(cookie, client.id, { kind: 'quote', issueDate: '2026-02-10', lines: [line(5_000_000)] }));
    expect((await api(`/api/documents/${q.id}/send`, act(cookie))).status).toBe(200);
  });

  it('allows sending an invoice dated before the charge date', async () => {
    const { cookie, companyId } = await signUp({ gstRegistered: false });
    const client = await newClient(cookie);
    // Seeded directly: sending a $35,000 invoice is itself refused.
    const big = await newDoc(cookie, client.id, { issueDate: '2026-01-15' });
    await env.DB.prepare(`UPDATE documents SET status = 'sent', subtotal_cents = 3500000 WHERE id = ?1 AND company_id = ?2`).bind(big.body.id, companyId).run();
    const sendOn = async (issueDate: string) => {
      const d = await j(await create(cookie, client.id, { issueDate }));
      return (await api(`/api/documents/${d.id}/send`, act(cookie))).status;
    };
    expect(await sendOn('2026-01-10')).toBe(200);
    expect(await sendOn('2026-01-15')).toBe(422);
    expect(await sendOn('2026-03-01')).toBe(422);
  });

  it('refuses sending the draft that crosses the limit; it stays a draft', async () => {
    const { cookie } = await signUp({ gstRegistered: false });
    const client = await newClient(cookie);
    await sentInvoice(cookie, client.id, { issueDate: '2026-02-01', lines: [line(2_000_000)] });
    const x = await newDoc(cookie, client.id, { issueDate: '2026-02-10', lines: [line(900_000)] });
    const y = await newDoc(cookie, client.id, { issueDate: '2026-02-11', lines: [line(900_000)] });
    expect((await api(`/api/documents/${x.body.id}/send`, act(cookie))).status).toBe(200);
    const res = await api(`/api/documents/${y.body.id}/send`, act(cookie));
    expect(res.status).toBe(422);
    expect(await j(res)).toMatchObject({ error: 'must_register_gst', chargeFrom: '2026-02-11', registerBy: '2026-03-12' });
    expect((await j(await api(`/api/documents/${y.body.id}`, get(cookie)))).status).toBe('draft');
  });

  it('a registered company is never refused', async () => {
    const { cookie } = await signUp();
    const client = await newClient(cookie);
    await sentInvoice(cookie, client.id, { issueDate: '2026-01-15', lines: [line(5_000_000)] });
    expect((await create(cookie, client.id, { issueDate: '2026-02-10', lines: [line(5_000_000)] })).status).toBe(201);
  });

  it("another company's sales never count", async () => {
    const a = await signUp({ gstRegistered: false });
    const b = await signUp({ gstRegistered: false });
    const ca = await newClient(a.cookie);
    const big = await newDoc(a.cookie, ca.id, { issueDate: '2026-01-15' });
    await env.DB.prepare(`UPDATE documents SET status = 'sent', subtotal_cents = 3500000 WHERE id = ?1`).bind(big.body.id).run();
    const cb = await newClient(b.cookie);
    const d = await j(await create(b.cookie, cb.id, { issueDate: '2026-02-01' }));
    expect((await api(`/api/documents/${d.id}/send`, act(b.cookie))).status).toBe(200);
  });
});
