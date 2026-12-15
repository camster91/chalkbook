import { env } from 'cloudflare:workers';
import { beforeEach, describe, expect, it } from 'vitest';
import { api, get, post, resetAuthState, signUp } from './helpers';
import { act, auditRows, del, j, line, newClient, newDoc, newJob, pay, sentInvoice, type Json } from './doc-helpers';

beforeEach(resetAuthState);

const docOf = async (cookie: string, id: string) => j(await api(`/api/documents/${id}`, get(cookie)));

async function setup() {
  const s = await signUp();
  const client = await newClient(s.cookie);
  const doc = await sentInvoice(s.cookie, client.id); // $113.00
  return { ...s, client, doc };
}

describe('payments', () => {
  it('partial then full payment moves status sent -> partial -> paid', async () => {
    const { cookie, doc } = await setup();
    expect(doc.status).toBe('sent');
    const first = await pay(cookie, doc.id, 5000);
    expect(first.res.status).toBe(201);
    expect(first.body).toMatchObject({ documentId: doc.id, amountCents: 5000, paidDate: '2026-06-10', method: 'etransfer', removedAt: null, fromDeposit: false });
    expect(await docOf(cookie, doc.id)).toMatchObject({ status: 'partial', paidCents: 5000, balanceCents: 6300 });
    expect((await pay(cookie, doc.id, 6300)).res.status).toBe(201);
    const after = await docOf(cookie, doc.id);
    expect(after).toMatchObject({ status: 'paid', displayStatus: 'Paid', paidCents: 11300, balanceCents: 0 });
    expect(after.payments).toHaveLength(2);
  });

  it('rejects a payment larger than the balance', async () => {
    const { cookie, doc } = await setup();
    const { res, body } = await pay(cookie, doc.id, 11301);
    expect(res.status).toBe(422);
    expect(body).toEqual({ error: 'over_balance' });
    await pay(cookie, doc.id, 11000);
    expect((await pay(cookie, doc.id, 301)).body).toEqual({ error: 'over_balance' });
    expect((await pay(cookie, doc.id, 300)).res.status).toBe(201);
    expect((await pay(cookie, doc.id, 1)).res.status).toBe(422);
  });

  it('two payments fired together cannot overpay', async () => {
    const { cookie, doc } = await setup();
    const results = await Promise.all([pay(cookie, doc.id, 8000), pay(cookie, doc.id, 8000), pay(cookie, doc.id, 8000)]);
    expect(results.map((r) => r.res.status).sort()).toEqual([201, 422, 422]);
    expect(await docOf(cookie, doc.id)).toMatchObject({ paidCents: 8000, status: 'partial' });
    const n = await env.DB.prepare(`SELECT COUNT(*) AS n FROM payments WHERE document_id = ?1`).bind(doc.id).first<{ n: number }>();
    expect(n!.n).toBe(1);
  });

  it('rejects a payment on a quote, a draft, or a void invoice', async () => {
    const { cookie, client } = await setup();
    const { body: quote } = await newDoc(cookie, client.id, { kind: 'quote' });
    await api(`/api/documents/${quote.id}/send`, act(cookie));
    const { body: draft } = await newDoc(cookie, client.id);
    const voided = await sentInvoice(cookie, client.id);
    await api(`/api/documents/${voided.id}/void`, act(cookie));
    for (const d of [quote, draft, voided]) expect((await pay(cookie, d.id, 100)).res.status).toBe(422);
  });

  it('rejects zero, negative, fractional and unsafe amounts, bad dates and methods', async () => {
    const { cookie, doc } = await setup();
    for (const amount of [0, -100, 1.5, '100', Number.MAX_SAFE_INTEGER + 1, 1e300, null]) {
      expect((await pay(cookie, doc.id, amount as number)).res.status, String(amount)).toBe(422);
    }
    expect((await pay(cookie, doc.id, 100, { paidDate: '2026-02-30' })).res.status).toBe(422);
    expect((await pay(cookie, doc.id, 100, { method: 'bitcoin' })).res.status).toBe(422);
    for (const m of ['etransfer', 'cash', 'cheque', 'card']) expect((await pay(cookie, doc.id, 100, { method: m })).res.status).toBe(201);
    const bad = await api(`/api/documents/${doc.id}/payments`, { method: 'POST', headers: { 'content-type': 'application/json', cookie }, body: '{' });
    expect(bad.status).toBe(422);
  });

  it('deleting a payment moves status back and it no longer counts; restore counts it again', async () => {
    const { cookie, doc } = await setup();
    const { body: p1 } = await pay(cookie, doc.id, 5000);
    const { body: p2 } = await pay(cookie, doc.id, 6300);
    expect((await docOf(cookie, doc.id)).status).toBe('paid');
    expect((await api(`/api/payments/${p2.id}`, del(cookie))).status).toBe(200);
    expect(await docOf(cookie, doc.id)).toMatchObject({ status: 'partial', paidCents: 5000 });
    expect((await api(`/api/payments/${p1.id}`, del(cookie))).status).toBe(200);
    expect(await docOf(cookie, doc.id)).toMatchObject({ status: 'sent', paidCents: 0 });
    // A removed payment is kept, marked removed.
    const row = await env.DB.prepare(`SELECT removed_at FROM payments WHERE id = ?1`).bind(p1.id).first<{ removed_at: string | null }>();
    expect(row!.removed_at).not.toBeNull();
    expect((await api(`/api/payments/${p1.id}`, del(cookie))).status).toBe(409);

    const res = await api(`/api/payments/${p2.id}/restore`, act(cookie));
    expect(res.status).toBe(200);
    expect(await docOf(cookie, doc.id)).toMatchObject({ status: 'partial', paidCents: 6300 });
    expect((await api(`/api/payments/${p2.id}/restore`, act(cookie))).status).toBe(409);
  });

  it('restore re-checks the balance and refuses a void invoice', async () => {
    const { cookie, doc } = await setup();
    const { body: p1 } = await pay(cookie, doc.id, 10000);
    await api(`/api/payments/${p1.id}`, del(cookie));
    await pay(cookie, doc.id, 5000);
    const res = await api(`/api/payments/${p1.id}/restore`, act(cookie));
    expect(res.status).toBe(422);
    expect(await j(res)).toEqual({ error: 'over_balance' });

    const { cookie: c2, doc: d2 } = await setup();
    const { body: p } = await pay(c2, d2.id, 1000);
    await api(`/api/payments/${p.id}`, del(c2));
    await api(`/api/documents/${d2.id}/void`, act(c2));
    const r2 = await api(`/api/payments/${p.id}/restore`, act(c2));
    expect(r2.status).toBe(409);
    expect((await docOf(c2, d2.id)).status).toBe('void');
  });

  it('writes audit rows for add, remove and restore', async () => {
    const { cookie, companyId, doc } = await setup();
    const { body: p } = await pay(cookie, doc.id, 1000);
    await api(`/api/payments/${p.id}`, del(cookie));
    await api(`/api/payments/${p.id}/restore`, act(cookie));
    expect((await auditRows(companyId, 'payment')).map((r) => r.action)).toEqual(['create', 'delete', 'restore']);
  });

  it("company B gets 404 for company A's payment", async () => {
    const a = await setup();
    const { body: p } = await pay(a.cookie, a.doc.id, 1000);
    const b = await signUp();
    expect((await api(`/api/payments/${p.id}`, del(b.cookie))).status).toBe(404);
    expect((await api(`/api/payments/${p.id}/restore`, act(b.cookie))).status).toBe(404);
    expect((await pay(b.cookie, a.doc.id, 100)).res.status).toBe(404);
    expect(await docOf(a.cookie, a.doc.id)).toMatchObject({ paidCents: 1000 });
  });
});

describe('deposits', () => {
  const deposit = async (cookie: string, clientId: string, body: Json = {}) => {
    const res = await api('/api/deposits', post({ clientId, amountCents: 5000, receivedDate: '2026-05-20', method: 'cash', ...body }, cookie));
    return { res, body: await j(res) };
  };
  const apply = (cookie: string, id: string, documentId: string) => api(`/api/deposits/${id}/apply`, post({ documentId }, cookie));

  it('creates and lists deposits; bad input is 422', async () => {
    const { cookie, client } = await setup();
    const job = await newJob(cookie, client.id);
    const { res, body } = await deposit(cookie, client.id, { jobId: job.id });
    expect(res.status).toBe(201);
    expect(body).toMatchObject({ clientId: client.id, jobId: job.id, amountCents: 5000, receivedDate: '2026-05-20', method: 'cash', appliedDocumentId: null, appliedPaymentId: null });
    expect(body).not.toHaveProperty('taxCents');
    expect(await j(await api('/api/deposits', get(cookie)))).toHaveLength(1);
    for (const b of [{ amountCents: 0 }, { amountCents: 1.5 }, { receivedDate: '2026-02-30' }, { method: 'gold' }, { clientId: 'nope' }]) {
      expect((await deposit(cookie, client.id, b)).res.status, JSON.stringify(b)).toBe(422);
    }
    const other = await newClient(cookie, { name: 'Other' });
    expect((await deposit(cookie, other.id, { jobId: job.id })).res.status).toBe(422);
  });

  it('an unapplied deposit changes no invoice or tax figure', async () => {
    const { cookie, client, doc } = await setup();
    const before = await docOf(cookie, doc.id);
    await deposit(cookie, client.id);
    const after = await docOf(cookie, doc.id);
    for (const k of ['status', 'subtotalCents', 'taxCents', 'totalCents', 'paidCents', 'balanceCents']) expect(after[k], k).toBe(before[k]);
  });

  it('apply moves the invoice to partial or paid, dated the later of the two dates', async () => {
    const { cookie, client, doc } = await setup();
    const { body: d1 } = await deposit(cookie, client.id, { receivedDate: '2026-05-20' });
    const res = await apply(cookie, d1.id, doc.id);
    expect(res.status).toBe(200);
    const applied = await j(res);
    expect(applied).toMatchObject({ appliedDocumentId: doc.id });
    expect(applied.appliedPaymentId).toBeTruthy();
    const after = await docOf(cookie, doc.id);
    expect(after).toMatchObject({ status: 'partial', paidCents: 5000 });
    // Invoice issued 2026-06-01, deposit received 2026-05-20: the payment is dated 2026-06-01.
    expect(after.payments[0]).toMatchObject({ amountCents: 5000, paidDate: '2026-06-01', method: 'cash', fromDeposit: true });

    const { body: d2 } = await deposit(cookie, client.id, { amountCents: 6300, receivedDate: '2026-06-15' });
    await apply(cookie, d2.id, doc.id);
    const paid = await docOf(cookie, doc.id);
    expect(paid.status).toBe('paid');
    expect(paid.payments.map((p: Json) => p.paidDate).sort()).toEqual(['2026-06-01', '2026-06-15']);
  });

  it('applying more than the balance is 422; applying twice is 409; another client is 422; a draft is 422', async () => {
    const { cookie, client, doc } = await setup();
    const { body: big } = await deposit(cookie, client.id, { amountCents: 11301 });
    const over = await apply(cookie, big.id, doc.id);
    expect(over.status).toBe(422);
    expect(await j(over)).toEqual({ error: 'over_balance' });

    const { body: d } = await deposit(cookie, client.id);
    expect((await apply(cookie, d.id, doc.id)).status).toBe(200);
    const twice = await apply(cookie, d.id, doc.id);
    expect(twice.status).toBe(409);
    expect((await docOf(cookie, doc.id)).paidCents).toBe(5000);

    const other = await newClient(cookie, { name: 'Other' });
    const { body: od } = await deposit(cookie, other.id);
    expect((await apply(cookie, od.id, doc.id)).status).toBe(422);

    const { body: draft } = await newDoc(cookie, client.id);
    const { body: d3 } = await deposit(cookie, client.id);
    expect((await apply(cookie, d3.id, draft.id)).status).toBe(422);
  });

  it('two applies fired together apply once', async () => {
    const { cookie, client, doc } = await setup();
    const { body: d } = await deposit(cookie, client.id, { amountCents: 1000 });
    const res = await Promise.all([apply(cookie, d.id, doc.id), apply(cookie, d.id, doc.id)]);
    expect(res.map((r) => r.status).sort()).toEqual([200, 409]);
    expect((await docOf(cookie, doc.id)).paidCents).toBe(1000);
  });

  it('a deposit payment cannot be removed on its own; a deposit can be deleted only while unapplied', async () => {
    const { cookie, client, doc } = await setup();
    const { body: d } = await deposit(cookie, client.id);
    const { body: loose } = await deposit(cookie, client.id);
    const applied = await j(await apply(cookie, d.id, doc.id));
    const res = await api(`/api/payments/${applied.appliedPaymentId}`, del(cookie));
    expect(res.status).toBe(409);
    expect(await j(res)).toEqual({ error: 'from_deposit' });
    const delApplied = await api(`/api/deposits/${d.id}`, del(cookie));
    expect(delApplied.status).toBe(409);
    expect(await j(delApplied)).toEqual({ error: 'applied' });

    expect((await api(`/api/deposits/${loose.id}`, del(cookie))).status).toBe(200);
    expect((await j(await api('/api/deposits', get(cookie)))).map((x: Json) => x.id)).toEqual([d.id]);
    expect((await apply(cookie, loose.id, doc.id)).status).toBe(404);
    expect((await api(`/api/deposits/${loose.id}/restore`, act(cookie))).status).toBe(200);
    expect(await j(await api('/api/deposits', get(cookie)))).toHaveLength(2);
  });

  it('writes audit rows for create, delete, restore and apply', async () => {
    const { cookie, companyId, client, doc } = await setup();
    const { body: d } = await deposit(cookie, client.id);
    await api(`/api/deposits/${d.id}`, del(cookie));
    await api(`/api/deposits/${d.id}/restore`, act(cookie));
    await apply(cookie, d.id, doc.id);
    expect((await auditRows(companyId, 'deposit')).map((r) => r.action)).toEqual(['create', 'delete', 'restore', 'apply']);
    expect((await auditRows(companyId, 'payment')).map((r) => r.action)).toEqual(['create']);
  });

  it("company B gets 404 for company A's deposit, and cannot use A's client, job or invoice", async () => {
    const a = await setup();
    const job = await newJob(a.cookie, a.client.id);
    const { body: d } = await deposit(a.cookie, a.client.id);
    const b = await signUp();
    const cb = await newClient(b.cookie);
    const invB = await sentInvoice(b.cookie, cb.id);
    expect((await api(`/api/deposits/${d.id}`, del(b.cookie))).status).toBe(404);
    expect((await api(`/api/deposits/${d.id}/restore`, act(b.cookie))).status).toBe(404);
    expect((await apply(b.cookie, d.id, invB.id)).status).toBe(404);
    expect(await j(await api('/api/deposits', get(b.cookie)))).toEqual([]);
    expect((await deposit(b.cookie, a.client.id)).res.status).toBe(422);
    expect((await deposit(b.cookie, cb.id, { jobId: job.id })).res.status).toBe(422);
    const { body: db } = await deposit(b.cookie, cb.id);
    expect((await apply(b.cookie, db.id, a.doc.id)).status).toBe(422);
    expect(await docOf(a.cookie, a.doc.id)).toMatchObject({ paidCents: 0 });
  });
});

describe('payment lines in a fresh invoice', () => {
  it('a payment on a zero balance invoice is refused (a $0 invoice is paid when sent)', async () => {
    const s = await signUp();
    const client = await newClient(s.cookie);
    const doc = await sentInvoice(s.cookie, client.id, { lines: [line(0)] });
    expect(doc.status).toBe('paid');
    expect((await pay(s.cookie, doc.id, 1)).body).toEqual({ error: 'invalid_status' });
  });
});

describe('write guards', () => {
  it('a payment that would overpay rolls back inside the write, even past the service check', async () => {
    const { companyId, doc } = await setup();
    const { companyDb } = await import('../src/worker/tenant');
    const { insertPayment, statusStatement } = await import('../src/worker/services/ledger');
    const cdb = companyDb(env.DB, companyId);
    const write = (amountCents: number) =>
      cdb.batch([
        insertPayment({ id: crypto.randomUUID(), documentId: doc.id, amountCents, paidDate: '2026-06-10', method: 'cash' }, { actor: 'user' }, new Date().toISOString()),
        statusStatement(doc.id),
      ]);
    await expect(write(11301)).rejects.toThrow(/NOT NULL constraint failed/);
    const n = await env.DB.prepare(`SELECT COUNT(*) AS n FROM payments WHERE document_id = ?1`).bind(doc.id).first<{ n: number }>();
    expect(n!.n).toBe(0);
    await write(11300);
    const row = await env.DB.prepare(`SELECT status FROM documents WHERE id = ?1`).bind(doc.id).first<{ status: string }>();
    expect(row!.status).toBe('paid');
  });
});

describe('GET /api/payments (latest payments, for the Overview)', () => {
  it('lists non-removed payments of this company only, newest paid date first, with the invoice and client', async () => {
    const { cookie, client, doc } = await setup();
    await pay(cookie, doc.id, 1000, { paidDate: '2026-06-01' });
    const late = await pay(cookie, doc.id, 2000, { paidDate: '2026-06-20' });
    const gone = await pay(cookie, doc.id, 500, { paidDate: '2026-06-25' });
    await api(`/api/payments/${gone.body.id}`, del(cookie));
    const other = await setup();
    await pay(other.cookie, other.doc.id, 700, { paidDate: '2026-06-30' });

    const res = await api('/api/payments?limit=5', get(cookie));
    expect(res.status).toBe(200);
    const rows = (await res.json()) as Json[];
    expect(rows.map((r) => [r.paidDate, r.amountCents])).toEqual([['2026-06-20', 2000], ['2026-06-01', 1000]]);
    expect(rows[0]).toMatchObject({
      id: late.body.id, documentId: doc.id, documentNumber: doc.number, clientName: client.name, method: 'etransfer', enteredBy: 'user',
    });
  });

  it('takes a limit of 1 to 50 (default 10) and refuses anything else', async () => {
    const { cookie, doc } = await setup();
    for (const d of ['2026-06-01', '2026-06-02', '2026-06-03']) await pay(cookie, doc.id, 100, { paidDate: d });
    expect(((await j(await api('/api/payments?limit=2', get(cookie)))) as unknown as Json[]).length).toBe(2);
    expect(((await j(await api('/api/payments', get(cookie)))) as unknown as Json[]).length).toBe(3);
    for (const bad of ['0', '51', 'x', '1.5']) {
      const res = await api(`/api/payments?limit=${bad}`, get(cookie));
      expect(res.status, bad).toBe(422);
      expect(await res.json()).toEqual({ error: 'invalid_input', field: 'limit' });
    }
  });
});
