import { env } from 'cloudflare:workers';
import { beforeEach, describe, expect, it } from 'vitest';
import { loadCompany } from '../src/worker/company';
import { createDeposit } from '../src/worker/services/deposits';
import { createDocument, sendDocument } from '../src/worker/services/documents';
import { createExpense } from '../src/worker/services/expenses';
import { addPayment } from '../src/worker/services/payments';
import { listHstPeriods } from '../src/worker/services/reports';
import { createTrip } from '../src/worker/services/trips';
import { hstSummary } from '../src/worker/tax/summary';
import { companyDb } from '../src/worker/tenant';
import { todayIn } from '../src/worker/timezone';
import { api, get, post, resetAuthState, signUp } from './helpers';
import { act, auditRows, del, j, line, newClient, newDoc, pay, sentInvoice, type Json } from './doc-helpers';

beforeEach(resetAuthState);

const expense = (cookie: string, b: Json = {}) =>
  api('/api/expenses', post({ expenseDate: '2026-06-15', category: 'materials', totalCents: 11300, taxPaidCents: 1300, sellerGstNumber: '123456789RT0001', ...b }, cookie)).then(j);
const hst = (cookie: string, from = '2026-06-01', to = '2026-06-30') => api(`/api/reports/hst?from=${from}&to=${to}`, get(cookie));
const setCompany = (companyId: string, sql: string, ...params: unknown[]) =>
  env.DB.prepare(`UPDATE companies SET ${sql} WHERE id = ?1`).bind(companyId, ...params).run();

async function svc(companyId: string) {
  return { cdb: companyDb(env.DB, companyId), company: (await loadCompany(env.DB, companyId))! };
}

describe('HST summary', () => {
  it('an empty company returns zeros, never nulls', async () => {
    const { cookie } = await signUp();
    const res = await hst(cookie);
    expect(res.status).toBe(200);
    expect(await j(res)).toMatchObject({
      from: '2026-06-01', to: '2026-06-30', salesCents: 0, taxCollectedCents: 0, itcCents: 0, netCents: 0,
      unconfirmedCount: 0, supported: true, reason: null, message: null,
    });
  });

  it('counts an unpaid sent invoice; leaves out draft, void, quotes and invoices one day outside the period', async () => {
    const { cookie } = await signUp();
    const client = await newClient(cookie);
    await sentInvoice(cookie, client.id, { issueDate: '2026-06-01' }); // counted: 10000 + 1300
    const paid = await sentInvoice(cookie, client.id, { issueDate: '2026-06-30', lines: [line(20000)] }); // counted: 20000 + 2600
    await pay(cookie, paid.id, 22600, { paidDate: '2026-07-05' });
    await newDoc(cookie, client.id, { issueDate: '2026-06-10' }); // draft
    const v = await sentInvoice(cookie, client.id, { issueDate: '2026-06-11' });
    expect((await api(`/api/documents/${v.id}/void`, act(cookie))).status).toBe(200);
    const q = await newDoc(cookie, client.id, { kind: 'quote', issueDate: '2026-06-12' });
    expect((await api(`/api/documents/${q.body.id}/send`, act(cookie))).status).toBe(200); // a sent quote
    await sentInvoice(cookie, client.id, { issueDate: '2026-05-31' });
    await sentInvoice(cookie, client.id, { issueDate: '2026-07-01' });
    expect(await j(await hst(cookie))).toMatchObject({ salesCents: 30000, taxCollectedCents: 3900, itcCents: 0, netCents: 3900 });
  });

  it('a period that straddles the registration date counts only sales from that date on', async () => {
    const { cookie } = await signUp({ gstRegisteredFrom: '2026-06-15' });
    const client = await newClient(cookie);
    const before = await sentInvoice(cookie, client.id, { issueDate: '2026-06-10' });
    expect(before).toMatchObject({ subtotalCents: 10000, taxCents: 0 });
    await sentInvoice(cookie, client.id, { issueDate: '2026-06-14', lines: [line(5000)] });
    await sentInvoice(cookie, client.id, { issueDate: '2026-06-15' }); // the registration day counts
    await sentInvoice(cookie, client.id, { issueDate: '2026-06-20' });
    expect(await j(await hst(cookie))).toMatchObject({ salesCents: 20000, taxCollectedCents: 2600, netCents: 2600 });
    // A period wholly before the registration date has no sales.
    expect(await j(await hst(cookie, '2026-06-01', '2026-06-14'))).toMatchObject({ salesCents: 0, taxCollectedCents: 0 });
  });

  it('a partial invoice counts in sales and tax collected', async () => {
    const { cookie } = await signUp();
    const client = await newClient(cookie);
    const inv = await sentInvoice(cookie, client.id, { issueDate: '2026-06-05' });
    await pay(cookie, inv.id, 5000, { paidDate: '2026-06-06' });
    expect((await j(await api(`/api/documents/${inv.id}`, get(cookie)))).status).toBe('partial');
    expect(await j(await hst(cookie))).toMatchObject({ salesCents: 10000, taxCollectedCents: 1300 });
  });

  it('uses the tax stored on each invoice, never the rate table', async () => {
    const { cookie } = await signUp();
    const client = await newClient(cookie);
    const inv = await sentInvoice(cookie, client.id, { issueDate: '2026-06-05' });
    await env.DB.prepare(`UPDATE documents SET tax_cents = 1234 WHERE id = ?1`).bind(inv.id).run();
    expect(await j(await hst(cookie))).toMatchObject({ taxCollectedCents: 1234 });
  });

  it('claims tax back on expenses in the period with the meals half rule; nets the two', async () => {
    const { cookie } = await signUp();
    const client = await newClient(cookie);
    await sentInvoice(cookie, client.id, { issueDate: '2026-06-05' }); // 1300 collected
    await expense(cookie); // 1300 back
    await expense(cookie, { category: 'meals', totalCents: 1101, taxPaidCents: 101, sellerGstNumber: null }); // 51 back
    await expense(cookie, { expenseDate: '2026-07-01' }); // outside
    expect(await j(await hst(cookie))).toMatchObject({ taxCollectedCents: 1300, itcCents: 1351, netCents: -51 });
  });

  it('claims nothing on expenses dated before the registration date', async () => {
    const { cookie } = await signUp({ gstRegisteredFrom: '2026-06-15' });
    await expense(cookie, { expenseDate: '2026-06-14' });
    await expense(cookie, { expenseDate: '2026-06-15', taxPaidCents: 500 });
    expect(await j(await hst(cookie))).toMatchObject({ itcCents: 500 });
  });

  it('leaves out removed expenses, and counts them again once restored', async () => {
    const { cookie } = await signUp();
    const e = await expense(cookie);
    await expense(cookie, { taxPaidCents: 200 });
    expect((await api(`/api/expenses/${e.id}`, del(cookie))).status).toBe(200);
    expect(await j(await hst(cookie))).toMatchObject({ itcCents: 200 });
    await api(`/api/expenses/${e.id}/restore`, act(cookie));
    expect(await j(await hst(cookie))).toMatchObject({ itcCents: 1500 });
  });

  it('a company that is not registered sees its sales, but no tax and nothing claimed back', async () => {
    const { cookie } = await signUp({ gstRegistered: false });
    const client = await newClient(cookie);
    await sentInvoice(cookie, client.id, { issueDate: '2026-06-05' });
    await expense(cookie);
    expect(await j(await hst(cookie))).toMatchObject({
      salesCents: 10000, taxCollectedCents: 0, itcCents: 0, netCents: 0, unconfirmedCount: 0, supported: true, reason: null,
    });
  });

  it('the Quick Method is not supported: zeros, the reason and the message', async () => {
    const { cookie, companyId } = await signUp();
    const client = await newClient(cookie);
    await sentInvoice(cookie, client.id, { issueDate: '2026-06-05' });
    await setCompany(companyId, 'uses_quick_method = 1');
    expect(await j(await hst(cookie))).toMatchObject({
      salesCents: 0, taxCollectedCents: 0, itcCents: 0, netCents: 0, supported: false, reason: 'quick_method',
      message: 'Chalkbook does not support the Quick Method yet.',
    });
  });

  it('sales with no GST/HST are not supported: zeros, the reason and the message', async () => {
    const { cookie, companyId } = await signUp();
    await expense(cookie);
    await setCompany(companyId, 'all_sales_taxable = 0');
    expect(await j(await hst(cookie))).toMatchObject({
      itcCents: 0, netCents: 0, supported: false, reason: 'exempt_sales',
      message: 'Chalkbook does not support sales with no GST/HST yet.',
    });
  });

  it('an AI expense counts and is unconfirmed; once confirmed the count drops and the numbers stay', async () => {
    const { cookie, companyId } = await signUp();
    const { cdb, company } = await svc(companyId);
    const res = await createExpense(cdb, company, { expenseDate: '2026-06-15', category: 'tools', totalCents: 5650, taxPaidCents: 650 }, { actor: 'ai' });
    if (!res.ok) throw new Error('create failed');
    const before = await j(await hst(cookie));
    expect(before).toMatchObject({ itcCents: 650, netCents: -650, unconfirmedCount: 1 });
    const ok = await api('/api/confirm', post({ items: [{ kind: 'expense', id: res.value.id }] }, cookie));
    expect(ok.status).toBe(200);
    const after = await j(await hst(cookie));
    expect(after).toEqual({ ...before, unconfirmedCount: 0 });
  });

  it('counts unconfirmed counted invoices in the period, not drafts or rows outside it', async () => {
    const { cookie, companyId } = await signUp();
    const client = await newClient(cookie);
    const { cdb, company } = await svc(companyId);
    const mk = async (issueDate: string, send: boolean) => {
      const d = await createDocument(cdb, company, { kind: 'invoice', clientId: client.id, issueDate, lines: [line()] }, { actor: 'ai' });
      if (!d.ok) throw new Error('create failed');
      if (send) await sendDocument(cdb, company, d.value.id, { actor: 'ai' });
    };
    await mk('2026-06-02', true);
    await mk('2026-06-03', false);
    await mk('2026-07-03', true);
    expect(await j(await hst(cookie))).toMatchObject({ unconfirmedCount: 1, taxCollectedCents: 1300 });
  });

  it('says when the period starts before the books began', async () => {
    const { cookie, companyId } = await signUp();
    await setCompany(companyId, `books_start = '2026-06-02'`);
    expect(await j(await hst(cookie, '2026-06-01'))).toMatchObject({ beforeBooksStart: true });
    expect(await j(await hst(cookie, '2026-06-02'))).toMatchObject({ beforeBooksStart: false });
  });

  it('refuses missing, impossible or reversed dates with 422', async () => {
    const { cookie } = await signUp();
    for (const qs of ['', '?from=2026-06-01', '?to=2026-06-01', '?from=2026-02-30&to=2026-03-01', '?from=2026-06-02&to=2026-06-01', '?from=x&to=y', '?from=1999-12-31&to=2026-01-01']) {
      const res = await api(`/api/reports/hst${qs}`, get(cookie));
      expect(res.status, qs).toBe(422);
    }
  });

  it("never counts another company's rows", async () => {
    const a = await signUp();
    const b = await signUp();
    const client = await newClient(a.cookie);
    await sentInvoice(a.cookie, client.id, { issueDate: '2026-06-05' });
    await expense(a.cookie);
    expect(await j(await hst(b.cookie))).toMatchObject({ salesCents: 0, taxCollectedCents: 0, itcCents: 0, unconfirmedCount: 0 });
  });

  it('needs a session', async () => {
    expect((await hst('')).status).toBe(401);
  });
});

describe('hstSummary service', () => {
  it('takes the company row and returns every field', async () => {
    const { companyId } = await signUp();
    const { cdb, company } = await svc(companyId);
    expect(await hstSummary(cdb, company, '2026-06-01', '2026-06-30')).toEqual({
      salesCents: 0, taxCollectedCents: 0, itcCents: 0, netCents: 0, unconfirmedCount: 0, supported: true, reason: null,
      beforeBooksStart: company.books_start! > '2026-06-01',
    });
  });
});

describe('HST filing periods', () => {
  it('a company that is not registered has none', async () => {
    const { cookie } = await signUp({ gstRegistered: false });
    const res = await api('/api/reports/hst/periods', get(cookie));
    expect(res.status).toBe(200);
    expect(await res.json()).toEqual([]);
  });

  it('lists periods newest first, the first holding today', async () => {
    const { cookie, companyId } = await signUp();
    await setCompany(companyId, `hst_filing = 'monthly', books_start = '2026-01-15'`);
    const list = (await (await api('/api/reports/hst/periods', get(cookie))).json()) as Json[];
    const today = new Intl.DateTimeFormat('en-CA', { timeZone: 'America/Toronto' }).format(new Date());
    expect(list[0].from <= today && today <= list[0].to).toBe(true);
    expect(list.at(-1)).toEqual({ from: '2026-01-01', to: '2026-01-31', dueDate: '2026-02-28' });
  });

  it('uses the company time zone for today: Vancouver at 01:00 UTC is still the day before', async () => {
    const { companyId } = await signUp();
    await setCompany(companyId, `hst_filing = 'monthly', books_start = '2026-10-01', time_zone = 'America/Vancouver'`);
    const { cdb, company } = await svc(companyId);
    const p = await listHstPeriods(cdb, company, new Date('2026-12-01T01:00:00Z'));
    expect(p[0]).toEqual({ from: '2026-11-01', to: '2026-11-30', dueDate: '2026-12-31' });
    expect(p).toHaveLength(2);
  });
});

describe('subcontractor totals', () => {
  const sub = async (cookie: string, name: string) => (await j(await api('/api/contacts', post({ name, type: 'sub' }, cookie)))).id as string;

  it('totals each sub for the calendar year, before and after tax; a slip above $500 before tax', async () => {
    const { cookie } = await signUp();
    const zed = await sub(cookie, 'Zed Drywall');
    const abe = await sub(cookie, 'abe electric');
    const cat = await sub(cookie, 'Cat Plumbing');
    await expense(cookie, { paidToContactId: zed, category: 'subcontractors', expenseDate: '2026-03-01', totalCents: 56500, taxPaidCents: 6500 }); // 50000 ex tax
    await expense(cookie, { paidToContactId: abe, category: 'subcontractors', expenseDate: '2026-12-31', totalCents: 56501, taxPaidCents: 6500 }); // 50001
    await expense(cookie, { paidToContactId: cat, category: 'subcontractors', expenseDate: '2026-01-01', totalCents: 30000, taxPaidCents: 0, sellerGstNumber: null });
    await expense(cookie, { paidToContactId: cat, category: 'subcontractors', expenseDate: '2026-02-01', totalCents: 30000, taxPaidCents: 0, sellerGstNumber: null });
    await expense(cookie, { paidToContactId: cat, expenseDate: '2025-12-31', totalCents: 99999, taxPaidCents: 0, sellerGstNumber: null }); // other year
    await expense(cookie, { expenseDate: '2026-05-01' }); // no sub
    const removed = await expense(cookie, { paidToContactId: zed, expenseDate: '2026-05-01', totalCents: 90000, taxPaidCents: 0, sellerGstNumber: null });
    await api(`/api/expenses/${removed.id}`, del(cookie));

    const res = await api('/api/reports/subs?year=2026', get(cookie));
    expect(res.status).toBe(200);
    expect(await res.json()).toEqual([
      { contactId: abe, name: 'abe electric', totalCents: 56501, totalExTaxCents: 50001, needsSlip: true },
      { contactId: cat, name: 'Cat Plumbing', totalCents: 60000, totalExTaxCents: 60000, needsSlip: true },
      { contactId: zed, name: 'Zed Drywall', totalCents: 56500, totalExTaxCents: 50000, needsSlip: false },
    ]);
  });

  it('refuses a bad year', async () => {
    const { cookie } = await signUp();
    for (const y of ['', 'abc', '1999', '2100', '2026.5', '02026']) {
      expect((await api(`/api/reports/subs?year=${y}`, get(cookie))).status, y).toBe(422);
    }
    expect((await api('/api/reports/subs', get(cookie))).status).toBe(422);
  });

  it("never shows another company's subs", async () => {
    const a = await signUp();
    const b = await signUp();
    const s = await sub(a.cookie, 'A Sub');
    await expense(a.cookie, { paidToContactId: s, totalCents: 90000, taxPaidCents: 0, sellerGstNumber: null });
    expect(await (await api('/api/reports/subs?year=2026', get(b.cookie))).json()).toEqual([]);
  });
});

describe('entries to confirm', () => {
  async function seedAi(companyId: string, cookie: string) {
    const { cdb, company } = await svc(companyId);
    const ai = { actor: 'ai' as const };
    const client = await newClient(cookie);
    const doc = await createDocument(cdb, company, { kind: 'invoice', clientId: client.id, issueDate: '2026-06-01', lines: [line()] }, ai);
    if (!doc.ok) throw new Error('doc');
    await sendDocument(cdb, company, doc.value.id, ai);
    const payment = await addPayment(cdb, company, doc.value.id, { amountCents: 1000, paidDate: '2026-06-02', method: 'cash' }, ai);
    const exp = await createExpense(cdb, company, { expenseDate: '2026-06-03', category: 'fuel', totalCents: 5000 }, ai);
    const trip = await createTrip(cdb, company, { tripDate: '2026-06-04', kmTenths: 100 }, ai);
    const dep = await createDeposit(cdb, company, { clientId: client.id, amountCents: 500, receivedDate: '2026-06-05', method: 'cash' }, ai);
    if (!payment.ok || !exp.ok || !trip.ok || !dep.ok) throw new Error('seed');
    return { document: doc.value.id, payment: payment.value.id, expense: exp.value.id, trip: trip.value.id, deposit: dep.value.id };
  }

  it('lists AI documents, payments, expenses, trips and deposits, newest first', async () => {
    const { cookie, companyId } = await signUp();
    const ids = await seedAi(companyId, cookie);
    // A person's own entries are confirmed already.
    await expense(cookie);
    const list = (await (await api('/api/unconfirmed', get(cookie))).json()) as Json[];
    expect(list.map((x) => [x.kind, x.id])).toEqual([
      ['deposit', ids.deposit], ['trip', ids.trip], ['expense', ids.expense], ['payment', ids.payment], ['document', ids.document],
    ]);
    expect(list[0]).toMatchObject({ date: '2026-06-05', amountCents: 500, enteredBy: 'ai' });
  });

  it('leaves out removed rows', async () => {
    const { cookie, companyId } = await signUp();
    const ids = await seedAi(companyId, cookie);
    await api(`/api/expenses/${ids.expense}`, del(cookie));
    await api(`/api/trips/${ids.trip}`, del(cookie));
    await api(`/api/deposits/${ids.deposit}`, del(cookie));
    await api(`/api/payments/${ids.payment}`, del(cookie));
    const list = (await (await api('/api/unconfirmed', get(cookie))).json()) as Json[];
    expect(list.map((x) => x.kind)).toEqual(['document']);
  });

  it('confirms every kind in one request, with one audit row each', async () => {
    const { cookie, companyId, userId } = await signUp();
    const ids = await seedAi(companyId, cookie);
    const items = Object.entries(ids).map(([kind, id]) => ({ kind, id }));
    const res = await api('/api/confirm', post({ items }, cookie));
    expect(res.status).toBe(200);
    expect(await res.json()).toEqual({ confirmed: 5 });
    expect(await (await api('/api/unconfirmed', get(cookie))).json()).toEqual([]);
    for (const [kind, id] of Object.entries(ids)) {
      const rows = (await auditRows(companyId, kind)).filter((r) => r.action === 'confirm');
      expect(rows, kind).toHaveLength(1);
      expect(rows[0]).toMatchObject({ entity_id: id, actor: 'user', user_id: userId });
    }
    // Confirming again changes nothing and writes nothing.
    expect(await (await api('/api/confirm', post({ items }, cookie))).json()).toEqual({ confirmed: 0 });
    expect((await auditRows(companyId, 'expense')).filter((r) => r.action === 'confirm')).toHaveLength(1);
  });

  it('refuses bad bodies with 422 and confirms nothing', async () => {
    const { cookie, companyId } = await signUp();
    const ids = await seedAi(companyId, cookie);
    const good = { kind: 'expense', id: ids.expense };
    const cases: unknown[] = [
      null, [], {}, { items: [] }, { items: 'x' }, { items: [good, { kind: 'invoice', id: ids.document }] },
      { items: [good, { kind: 'expense' }] }, { items: [good, { kind: 'expense', id: 5 }] },
      { items: [good, { kind: 'expense', id: 'nope' }] }, { items: [good, { kind: 'trip', id: ids.expense }] },
      { items: Array.from({ length: 201 }, () => good) }, { items: [good, 'x'] },
    ];
    for (const b of cases) {
      const res = await api('/api/confirm', post(b, cookie));
      expect(res.status, JSON.stringify(b).slice(0, 80)).toBe(422);
    }
    expect(((await (await api('/api/unconfirmed', get(cookie))).json()) as Json[]).length).toBe(5);
  });

  it("cannot confirm another company's entry, and nothing in the request is confirmed", async () => {
    const a = await signUp();
    const b = await signUp();
    const aIds = await seedAi(a.companyId, a.cookie);
    const bIds = await seedAi(b.companyId, b.cookie);
    const res = await api('/api/confirm', post({ items: [{ kind: 'expense', id: bIds.expense }, { kind: 'expense', id: aIds.expense }] }, b.cookie));
    expect(res.status).toBe(422);
    expect(((await (await api('/api/unconfirmed', get(a.cookie))).json()) as Json[]).length).toBe(5);
    expect(((await (await api('/api/unconfirmed', get(b.cookie))).json()) as Json[]).length).toBe(5);
    // B's list never shows A's rows.
    const bList = (await (await api('/api/unconfirmed', get(b.cookie))).json()) as Json[];
    expect(bList.map((x) => x.id).sort()).toEqual(Object.values(bIds).sort());
  });

  it('only a signed-in person can confirm', async () => {
    const { companyId, cookie } = await signUp();
    const ids = await seedAi(companyId, cookie);
    const { confirmItemsByPerson } = await import('../src/worker/services/confirm');
    const { cdb, company } = await svc(companyId);
    const r = await confirmItemsByPerson(cdb, company, { items: [{ kind: 'expense', id: ids.expense }] }, { actor: 'ai' });
    expect(r.ok).toBe(false);
    if (!r.ok) expect(r.fail.status).toBe(403);
    expect((await api('/api/confirm', post({ items: [] }))).status).toBe(401);
  });
});

describe('tax already charged stays counted when the registration changes', () => {
  const patchCompany = (cookie: string, body: Json) => api('/api/company', post(body, cookie, 'PATCH'));

  it('a later registration date keeps the stored tax in the summary, the periods and the set-aside', async () => {
    const { cookie, companyId } = await signUp({ gstRegisteredFrom: '2026-01-01' });
    await setCompany(companyId, `hst_filing = 'monthly', books_start = '2026-01-01'`);
    const client = await newClient(cookie);
    await sentInvoice(cookie, client.id, { issueDate: '2026-01-10' }); // 10000 + 1300
    expect((await patchCompany(cookie, { gstRegisteredFrom: '2026-02-01' })).status).toBe(200);
    expect(await j(await hst(cookie, '2026-01-01', '2026-03-31'))).toMatchObject({ salesCents: 10000, taxCollectedCents: 1300, netCents: 1300 });
    const periods = (await (await api('/api/reports/hst/periods', get(cookie))).json()) as Json[];
    expect(periods.at(-1)).toEqual({ from: '2026-01-01', to: '2026-01-31', dueDate: '2026-02-28' });
  });

  it('turning registration off keeps the stored tax; nothing is claimed back', async () => {
    const { cookie, companyId } = await signUp({ gstRegisteredFrom: '2026-01-01' });
    await setCompany(companyId, `hst_filing = 'monthly', books_start = '2026-01-01'`);
    const client = await newClient(cookie);
    await sentInvoice(cookie, client.id, { issueDate: '2026-01-10' });
    await expense(cookie, { expenseDate: '2026-01-12' });
    expect((await patchCompany(cookie, { gstRegistered: false })).status).toBe(200);
    expect(await j(await hst(cookie, '2026-01-01', '2026-01-31'))).toMatchObject({
      salesCents: 10000, taxCollectedCents: 1300, itcCents: 0, netCents: 1300, supported: true,
    });
    const periods = (await (await api('/api/reports/hst/periods', get(cookie))).json()) as Json[];
    expect(periods.at(-1)).toEqual({ from: '2026-01-01', to: '2026-01-31', dueDate: '2026-02-28' });
  });

  it('the set-aside counts tax on this period\'s invoices after registration is turned off', async () => {
    const { cookie, companyId } = await signUp();
    await setCompany(companyId, `hst_filing = 'annual', books_start = '2026-01-01'`);
    const client = await newClient(cookie);
    await sentInvoice(cookie, client.id, { issueDate: todayIn('America/Toronto') }); // always in this year's period
    expect((await patchCompany(cookie, { gstRegistered: false })).status).toBe(200);
    const o = await j(await api('/api/overview', get(cookie)));
    expect(o.hstSetAsideCents).toBe(1300);
  });

  it('GET /api/company gives the first date of a sent invoice with tax, for the Settings warning', async () => {
    const { cookie } = await signUp();
    expect(await j(await api('/api/company', get(cookie)))).toMatchObject({ firstTaxedInvoiceDate: null });
    const client = await newClient(cookie);
    await newDoc(cookie, client.id, { issueDate: '2026-01-05' }); // a draft does not count
    await sentInvoice(cookie, client.id, { issueDate: '2026-03-10' });
    await sentInvoice(cookie, client.id, { issueDate: '2026-02-10' });
    expect(await j(await api('/api/company', get(cookie)))).toMatchObject({ firstTaxedInvoiceDate: '2026-02-10' });
  });
});
