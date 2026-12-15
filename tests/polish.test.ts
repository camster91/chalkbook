// Fixes from the hands-on review: totals a draft would really be sent with (B1), the GST/HST
// number rule (M3), deposits applied while sending (M4), drafts past $30,000 (M6), profit and
// income before tax (M2), and the Year end report.
import { env } from 'cloudflare:workers';
import { beforeEach, describe, expect, it } from 'vitest';
import { loadCompany } from '../src/worker/company';
import { getOverview } from '../src/worker/services/overview';
import { preTaxShare } from '../src/worker/services/income';
import { companyDb } from '../src/worker/tenant';
import { api, get, post, resetAuthState, signInByLink, signUp } from './helpers';
import { act, j, line, newClient, newDoc, newJob, pay, patch, sentInvoice, type Json } from './doc-helpers';

beforeEach(resetAuthState);

const GST = '123456789RT0001';
const send = (cookie: string, id: string, body: Json = {}) => api(`/api/documents/${id}/send`, act(cookie, body));
const read = async (cookie: string, id: string) => j(await api(`/api/documents/${id}`, get(cookie)));
const deposit = (cookie: string, clientId: string, amountCents: number, receivedDate = '2026-06-01') =>
  api('/api/deposits', post({ clientId, method: 'etransfer', receivedDate, amountCents }, cookie)).then(j);

describe('B1: a draft shows the totals it would be sent with now', () => {
  it('a draft saved before registering shows the new tax and total, and is sent with exactly those', async () => {
    const { cookie } = await signUp({ gstRegistered: false });
    const client = await newClient(cookie);
    const { body: draft } = await newDoc(cookie, client.id, { issueDate: '2026-06-01', lines: [line(300_000)] });
    expect(draft).toMatchObject({ taxCents: 0, totalCents: 300_000, sendPreview: { changed: false, problem: null } });

    const reg = await api('/api/company', patch({ gstRegistered: true, gstRegisteredFrom: '2026-01-01', gstNumber: GST }, cookie));
    expect(reg.status).toBe(200);

    const d = await read(cookie, draft.id);
    expect(d.totalCents).toBe(300_000); // what was saved
    expect(d.sendPreview).toEqual({
      totals: { taxLabel: 'HST', taxBp: 1300, subtotalCents: 300_000, taxCents: 39_000, totalCents: 339_000 },
      changed: true,
      problem: null,
    });
    const sent = await j(await send(cookie, draft.id));
    expect(sent).toMatchObject({ status: 'sent', taxCents: 39_000, totalCents: 339_000 });
    expect(sent.sendPreview).toBeUndefined();
  });

  it("the owner's PDF of such a draft uses the new totals", async () => {
    const { cookie, companyId } = await signUp({ gstRegistered: false });
    const client = await newClient(cookie);
    const { body: draft } = await newDoc(cookie, client.id, { lines: [line(300_000)] });
    await api('/api/company', patch({ gstRegistered: true, gstRegisteredFrom: '2026-01-01', gstNumber: GST }, cookie));
    const { documentView } = await import('../src/worker/services/documents');
    const v = await documentView(companyDb(env.DB, companyId), (await loadCompany(env.DB, companyId))!, draft.id);
    expect(v).toMatchObject({ taxCents: 39_000, totalCents: 339_000, balanceCents: 339_000 });
  });
});

describe('M3: a registered company needs its GST/HST number', () => {
  it('setup refuses registered without a number, and takes it with one (no year end needed)', async () => {
    const cookie = await signInByLink('owner@example.test');
    const base = { name: 'Brush Co', province: 'ON', gstRegistered: true, gstRegisteredFrom: '2026-01-01' };
    const res = await api('/api/company', post(base, cookie));
    expect(res.status).toBe(422);
    expect(await j(res)).toMatchObject({ error: 'gst_number_required', field: 'gstNumber' });
    const ok = await api('/api/company', post({ ...base, gstNumber: '123456789 rt 0001' }, cookie));
    expect(ok.status).toBe(201);
    expect(await j(ok)).toMatchObject({ gstNumber: GST, yearEndMonth: null, hstFiling: 'annual', detailsConfirmed: false });
  });

  it('Settings cannot turn registration on, or clear the number, without one', async () => {
    const { cookie } = await signUp({ gstRegistered: false });
    const on = await api('/api/company', patch({ gstRegistered: true, gstRegisteredFrom: '2026-01-01' }, cookie));
    expect(on.status).toBe(422);
    expect((await j(on)).error).toBe('gst_number_required');
    const { cookie: c2 } = await signUp();
    expect((await api('/api/company', patch({ gstNumber: null }, c2))).status).toBe(422);
  });

  it('an older registered company with no number: other details still save, but invoices are not sent', async () => {
    const { cookie } = await signUp({ gstNumber: null });
    const client = await newClient(cookie);
    const { body: draft } = await newDoc(cookie, client.id);
    expect(draft.sendPreview.problem).toEqual({ error: 'gst_number_required', message: expect.stringContaining('Settings') });
    expect((await api('/api/company', patch({ addressLine1: '1 Main St', yearEndMonth: 12 }, cookie))).status).toBe(200);
    const res = await send(cookie, draft.id);
    expect(res.status).toBe(422);
    expect(await j(res)).toMatchObject({ error: 'gst_number_required', message: expect.stringContaining('GST/HST number') });
    expect((await read(cookie, draft.id)).status).toBe('draft');
    // Quotes are not invoices: they can still be sent.
    const { body: q } = await newDoc(cookie, client.id, { kind: 'quote' });
    expect((await send(cookie, q.id)).status).toBe(200);
    expect((await api('/api/company', patch({ gstNumber: GST }, cookie))).status).toBe(200);
    expect((await send(cookie, draft.id)).status).toBe(200);
  });

  it('Settings details are confirmed once an address and a year end are saved', async () => {
    const { cookie, companyId } = await signUp();
    await env.DB.prepare(`UPDATE companies SET year_end_month = NULL WHERE id = ?1`).bind(companyId).run();
    expect((await j(await api('/api/company', get(cookie)))).detailsConfirmed).toBe(false);
    const res = await j(await api('/api/company', patch({ addressLine1: '1 Main St', yearEndMonth: 12, hstFiling: 'quarterly', postalCode: 'm4k1n2' }, cookie)));
    expect(res).toMatchObject({ detailsConfirmed: true, postalCode: 'M4K 1N2' });
  });
});

describe('M4 and M5: held deposits on the invoice, applied while sending', () => {
  it('a draft lists the client\'s held deposits; sending with one applies it in the same step', async () => {
    const { cookie } = await signUp();
    const client = await newClient(cookie);
    const dep = await deposit(cookie, client.id, 50_000);
    const { body: draft } = await newDoc(cookie, client.id, { lines: [line(120_000)] }); // 1,200 + 156 HST
    expect(draft.heldDeposits).toEqual([expect.objectContaining({ id: dep.id, amountCents: 50_000 })]);
    const sent = await j(await send(cookie, draft.id, { depositIds: [dep.id] }));
    expect(sent).toMatchObject({ status: 'partial', totalCents: 135_600, paidCents: 50_000, balanceCents: 85_600, heldDeposits: [] });
    expect(sent.payments).toEqual([expect.objectContaining({ amountCents: 50_000, fromDeposit: true, paidDate: '2026-06-01' })]);
    const deps = await j(await api('/api/deposits', get(cookie)));
    expect(deps[0]).toMatchObject({ appliedDocumentId: draft.id });
  });

  it('refuses deposits over the total, already applied, or of another client, and stays a draft', async () => {
    const { cookie } = await signUp();
    const client = await newClient(cookie);
    const other = await newClient(cookie, { name: 'Bob' });
    const big = await deposit(cookie, client.id, 20_000);
    const theirs = await deposit(cookie, other.id, 100);
    const { body: draft } = await newDoc(cookie, client.id); // $113.00
    const over = await send(cookie, draft.id, { depositIds: [big.id] });
    expect(over.status).toBe(422);
    expect(await j(over)).toMatchObject({ error: 'over_balance', message: expect.stringContaining('more than') });
    const wrong = await send(cookie, draft.id, { depositIds: [theirs.id] });
    expect(wrong.status).toBe(422);
    expect(await j(wrong)).toMatchObject({ error: 'wrong_client', message: 'That deposit is for a different client.' });
    expect((await send(cookie, draft.id, { depositIds: [theirs.id, theirs.id] })).status).toBe(422);
    expect((await send(cookie, draft.id, { depositIds: 'x' })).status).toBe(422);
    expect((await read(cookie, draft.id)).status).toBe('draft');
    // A sent invoice still lists held deposits (the Deposits page applies them).
    const sent = await j(await send(cookie, draft.id));
    expect(sent.heldDeposits.map((d: Json) => d.id)).toEqual([big.id]);
  });

  it("another company's deposit is not found", async () => {
    const a = await signUp();
    const b = await signUp();
    const ca = await newClient(a.cookie);
    const cb = await newClient(b.cookie);
    const dep = await deposit(b.cookie, cb.id, 100);
    const { body: draft } = await newDoc(a.cookie, ca.id);
    expect((await send(a.cookie, draft.id, { depositIds: [dep.id] })).status).toBe(422);
  });
});

describe('M6: past $30,000, drafts still save; sending explains what to do', () => {
  it('saves the draft and converts quotes; send refuses in plain words with human dates', async () => {
    const { cookie } = await signUp({ gstRegistered: false });
    const client = await newClient(cookie);
    await sentInvoice(cookie, client.id, { issueDate: '2026-01-15', lines: [line(2_000_000)] });
    const { res, body: draft } = await newDoc(cookie, client.id, { issueDate: '2026-02-10', lines: [line(1_500_000)] });
    expect(res.status).toBe(201);
    expect(draft.sendPreview.problem.error).toBe('must_register_gst');
    const { body: q } = await newDoc(cookie, client.id, { kind: 'quote', issueDate: '2026-02-10', lines: [line(1_500_000)] });
    expect((await api(`/api/documents/${q.id}/convert`, act(cookie))).status).toBe(201);
    const refused = await send(cookie, draft.id);
    expect(refused.status).toBe(422);
    const body = await j(refused);
    expect(body).toMatchObject({ error: 'must_register_gst', chargeFrom: '2026-02-10', registerBy: '2026-03-11' });
    expect(body.message).toContain('February 10, 2026');
    expect(body.message).toContain('March 11, 2026');
    expect(body.message).toContain('Settings');
    expect(body.message).not.toMatch(/small supplier|Company settings/i);
  });
});

describe('M2: profit and income are before tax', () => {
  it('rounds the pre-tax share half up', () => {
    expect(preTaxShare(50_000, 100_000, 113_000)).toBe(44_248); // 44,247.79
    expect(preTaxShare(63_000, 100_000, 113_000)).toBe(55_752); // 55,752.21
    expect(preTaxShare(1, 1, 2)).toBe(1); // exactly half
    expect(preTaxShare(500, 0, 0)).toBe(0);
  });

  it('job profit: payments allocated before tax, minus expenses before claimable tax', async () => {
    const { cookie } = await signUp({ gstRegisteredFrom: '2026-01-01' });
    const client = await newClient(cookie);
    const job = (await newJob(cookie, client.id));
    const jobId = job.id;
    const inv = await sentInvoice(cookie, client.id, { jobId, lines: [line(100_000)] }); // 1,000 + 130 HST
    await pay(cookie, inv.id, 50_000);
    await pay(cookie, inv.id, 63_000);
    // $113.00 with $13.00 HST: costs $100.00 before tax.
    await api('/api/expenses', post({ jobId, expenseDate: '2026-06-02', category: 'materials', totalCents: 11_300, taxPaidCents: 1_300 }, cookie));
    const got = await j(await api(`/api/jobs/${jobId}`, get(cookie)));
    expect(got).toMatchObject({ incomeCents: 100_000, taxCollectedCents: 13_000, costsCents: 10_000, profitCents: 90_000 });
    expect((await j(await api('/api/jobs', get(cookie))))[0].profitCents).toBe(90_000);
  });

  it('a part payment counts only its pre-tax share; an unregistered company counts tax paid as a cost', async () => {
    const reg = await signUp();
    const c1 = await newClient(reg.cookie);
    const j1 = (await newJob(reg.cookie, c1.id));
    const inv = await sentInvoice(reg.cookie, c1.id, { jobId: j1.id, lines: [line(100_000)] });
    await pay(reg.cookie, inv.id, 50_000);
    expect(await j(await api(`/api/jobs/${j1.id}`, get(reg.cookie)))).toMatchObject({ incomeCents: 44_248, taxCollectedCents: 5_752, profitCents: 44_248 });

    const un = await signUp({ gstRegistered: false });
    const c2 = await newClient(un.cookie);
    const j2 = (await newJob(un.cookie, c2.id));
    await api('/api/expenses', post({ jobId: j2.id, expenseDate: '2026-06-02', category: 'materials', totalCents: 11_300, taxPaidCents: 1_300 }, un.cookie));
    expect(await j(await api(`/api/jobs/${j2.id}`, get(un.cookie)))).toMatchObject({ costsCents: 11_300, profitCents: -11_300 });
  });

  it('Overview income and expenses are before tax', async () => {
    const { cookie, companyId } = await signUp();
    const client = await newClient(cookie);
    const inv = await sentInvoice(cookie, client.id, { issueDate: '2026-12-01', lines: [line(300_000)] }); // 3,390.00
    await pay(cookie, inv.id, 339_000, { paidDate: '2026-12-05' });
    await api('/api/expenses', post({ expenseDate: '2026-12-02', category: 'fuel', totalCents: 5_650, taxPaidCents: 650 }, cookie));
    const r = await getOverview(companyDb(env.DB, companyId), (await loadCompany(env.DB, companyId))!, {}, new Date('2026-12-14T17:00:00Z'));
    if (!r.ok) throw new Error('overview failed');
    expect(r.value.income.cents).toBe(300_000);
    expect(r.value.expenses.cents).toBe(5_000);
  });
});

describe('Year end report', () => {
  it('income, expenses and profit before tax, mileage and subcontractors for one calendar year', async () => {
    const { cookie } = await signUp();
    const client = await newClient(cookie);
    const sub = await newClient(cookie, { name: 'Mike Drywall', type: 'sub' });
    const inv = await sentInvoice(cookie, client.id, { issueDate: '2026-03-01', lines: [line(300_000)] });
    await pay(cookie, inv.id, 339_000, { paidDate: '2026-03-05' });
    await pay(cookie, (await sentInvoice(cookie, client.id, { issueDate: '2025-12-01' })).id, 11_300, { paidDate: '2025-12-20' });
    await api('/api/expenses', post({ expenseDate: '2026-04-01', category: 'subcontractors', totalCents: 80_000, taxPaidCents: 0, paidToContactId: sub.id }, cookie));
    await api('/api/trips', post({ tripDate: '2026-05-01', kmTenths: 605 }, cookie));
    const res = await api('/api/reports/year?year=2026', get(cookie));
    expect(res.status).toBe(200);
    const y = await j(res);
    expect(y).toMatchObject({
      year: 2026, from: '2026-01-01', to: '2026-12-31',
      incomeCents: 300_000, taxInPaymentsCents: 39_000, expensesCents: 80_000, profitCents: 220_000,
      mileage: { kmTenths: 605 },
      subs: [{ name: 'Mike Drywall', totalCents: 80_000, needsSlip: true }],
      unconfirmedCount: 0,
    });
    expect((await api('/api/reports/year?year=26', get(cookie))).status).toBe(422);
  });
});

describe('M7: Overview knows which first steps are done', () => {
  it('client, invoice and expense tick off as they are added', async () => {
    const { cookie } = await signUp();
    const started = async () => (await j(await api('/api/overview', get(cookie)))).started;
    expect(await started()).toEqual({ client: false, invoice: false, expense: false });
    const client = await newClient(cookie);
    await newClient(cookie, { name: 'Sub', type: 'sub' });
    expect(await started()).toEqual({ client: true, invoice: false, expense: false });
    await newDoc(cookie, client.id, { kind: 'quote' });
    expect((await started()).invoice).toBe(false);
    await newDoc(cookie, client.id);
    await api('/api/expenses', post({ expenseDate: '2026-12-02', category: 'fuel', totalCents: 100, taxPaidCents: 0 }, cookie));
    expect(await started()).toEqual({ client: true, invoice: true, expense: true });
  });
});

describe('minor m6: a part-paid invoice says so', () => {
  it('shows Part paid until fully paid; Overdue still wins once past due', async () => {
    const { cookie } = await signUp();
    const client = await newClient(cookie);
    const far = '2099-01-01';
    const inv = await sentInvoice(cookie, client.id, { issueDate: '2026-06-01', dueDate: far });
    await pay(cookie, inv.id, 1000);
    expect((await read(cookie, inv.id)).displayStatus).toBe('Part paid');
    const list = await j(await api(`/api/documents?displayStatus=${encodeURIComponent('Part paid')}`, get(cookie)));
    expect(list.map((d: Json) => d.id)).toEqual([inv.id]);
    const late = await sentInvoice(cookie, client.id, { issueDate: '2026-06-01', dueDate: '2026-06-02' });
    await pay(cookie, late.id, 1000);
    expect((await read(cookie, late.id)).displayStatus).toBe('Overdue');
  });
});

describe('minor m7: an invoice history shows its payments and the quote it came from', () => {
  it('lists Made from Q-0001, Sent and each payment', async () => {
    const { cookie } = await signUp();
    const client = await newClient(cookie);
    const { body: q } = await newDoc(cookie, client.id, { kind: 'quote' });
    const inv = await j(await api(`/api/documents/${q.id}/convert`, act(cookie)));
    await send(cookie, inv.id);
    const { body: p } = await pay(cookie, inv.id, 5_000);
    await api(`/api/payments/${p.id}`, { method: 'DELETE', headers: { cookie, origin: 'https://x' } });
    const rows = await j(await api(`/api/history?entity=document&id=${inv.id}`, get(cookie)));
    const said = rows.map((r: Json) => r.summary ?? r.action);
    expect(said).toEqual(['Payment of $50.00 removed', 'Payment of $50.00 recorded', 'send', 'create', 'Made from quote Q-0001']);
  });
});

describe('minor m8: a quoted job becomes active when its first invoice is sent', () => {
  it('moves quoted to active once, with an audit row; other statuses stay', async () => {
    const { cookie, companyId } = await signUp();
    const client = await newClient(cookie);
    const job = await newJob(cookie, client.id);
    expect(job.status).toBe('quoted');
    await sentInvoice(cookie, client.id, { jobId: job.id });
    expect((await j(await api(`/api/jobs/${job.id}`, get(cookie)))).status).toBe('active');
    const rows = await env.DB.prepare(`SELECT action FROM audit_log WHERE company_id = ?1 AND entity = 'job' AND entity_id = ?2`).bind(companyId, job.id).all();
    expect(rows.results.map((r) => r.action)).toEqual(['create', 'update']);
    await api(`/api/jobs/${job.id}`, patch({ status: 'done' }, cookie));
    await sentInvoice(cookie, client.id, { jobId: job.id });
    expect((await j(await api(`/api/jobs/${job.id}`, get(cookie)))).status).toBe('done');
  });
});

describe('minor m14: the editor can show tax and total before saving', () => {
  it('POST /api/documents/preview works out totals like a save, saves nothing, and is not counted as a write', async () => {
    const { cookie, companyId } = await signUp();
    const client = await newClient(cookie);
    const body = { kind: 'invoice', clientId: client.id, issueDate: '2026-06-01', lines: [line(5_000), line(50, 100, 'Odd')] };
    const writes = async () =>
      (await env.DB.prepare(`SELECT COALESCE(SUM(count), 0) AS n FROM rate_limits WHERE key = ?1`).bind(`writes:${companyId}`).first<{ n: number }>())!.n;
    const before = await writes();
    const res = await api('/api/documents/preview', post(body, cookie));
    expect(res.status).toBe(200);
    expect(await j(res)).toEqual({ taxLabel: 'HST', taxBp: 1300, subtotalCents: 5_050, taxCents: 657, totalCents: 5_707 });
    expect((await j(await api('/api/documents', get(cookie)))).length).toBe(0);
    expect((await api('/api/documents/preview', post({ ...body, clientId: 'nope' }, cookie))).status).toBe(422);
    expect(await writes()).toBe(before);
  });
});
