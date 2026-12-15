import { env } from 'cloudflare:workers';
import { PDFDocument, StandardFonts } from 'pdf-lib';
import { renderDocumentPdf, sanitizer, wrap } from '../src/worker/pdf';
import type { DocumentView } from '../src/worker/services/documents';
import { beforeEach, describe, expect, it } from 'vitest';
import { loadCompany } from '../src/worker/company';
import { getDocument, listDocuments, sendDocument } from '../src/worker/services/documents';
import { companyDb } from '../src/worker/tenant';
import { todayIn } from '../src/worker/timezone';
import { api, get, post, resetAuthState, signUp } from './helpers';
import { act, auditRows, del, j, line, newClient, newDoc, newJob, patch, pay, sentInvoice, type Json } from './doc-helpers';

beforeEach(resetAuthState);

async function svc(companyId: string) {
  return { cdb: companyDb(env.DB, companyId), company: (await loadCompany(env.DB, companyId))! };
}

describe('tax on documents', () => {
  it('uses the job province, not the company province', async () => {
    const { cookie } = await signUp({ province: 'ON' });
    const client = await newClient(cookie, { province: 'ON' });
    const job = await newJob(cookie, client.id, { province: 'NS' });
    const { res, body: doc } = await newDoc(cookie, client.id, { jobId: job.id, issueDate: '2026-06-01' });
    expect(res.status).toBe(201);
    expect(doc).toMatchObject({ taxProvince: 'NS', taxLabel: 'HST', taxBp: 1400, subtotalCents: 10000, taxCents: 1400, totalCents: 11400 });
    expect(doc.lines).toEqual([{ description: 'Work', qtyHundredths: 100, unitCents: 10000, lineCents: 10000 }]);
  });

  it('with no job, uses the client province, then the company province', async () => {
    const { cookie } = await signUp({ province: 'ON' });
    const nb = await newClient(cookie, { name: 'NB Client', province: 'NB' });
    expect((await newDoc(cookie, nb.id)).body).toMatchObject({ taxBp: 1500, taxProvince: 'NB', taxCents: 1500 });
    const none = await newClient(cookie, { name: 'No Prov' });
    expect((await newDoc(cookie, none.id)).body).toMatchObject({ taxBp: 1300, taxProvince: 'ON', taxCents: 1300 });
  });

  it('GST-only provinces charge 5% labelled GST', async () => {
    const { cookie } = await signUp({ province: 'BC' });
    const client = await newClient(cookie);
    expect((await newDoc(cookie, client.id)).body).toMatchObject({ taxLabel: 'GST', taxBp: 500, taxCents: 500, totalCents: 10500 });
  });

  it('keeps the old rate for an invoice dated before a rate change', async () => {
    const { cookie } = await signUp({ province: 'ON' });
    const client = await newClient(cookie);
    const job = await newJob(cookie, client.id, { province: 'NS' });
    const { body: old } = await newDoc(cookie, client.id, { jobId: job.id, issueDate: '2025-03-31' });
    expect(old.taxBp).toBe(1500);
    const again = await j(await api(`/api/documents/${old.id}`, get(cookie)));
    expect(again).toMatchObject({ taxBp: 1500, taxCents: 1500, totalCents: 11500 });
    const { body: after } = await newDoc(cookie, client.id, { jobId: job.id, issueDate: '2025-04-01' });
    expect(after.taxBp).toBe(1400);
  });

  it('reads the stored rate, never the rates table', async () => {
    const { cookie } = await signUp();
    const client = await newClient(cookie);
    const { body: doc } = await newDoc(cookie, client.id);
    await env.DB.prepare(`UPDATE documents SET tax_bp = 1234 WHERE id = ?1`).bind(doc.id).run();
    expect((await j(await api(`/api/documents/${doc.id}`, get(cookie)))).taxBp).toBe(1234);
  });

  it('charges no tax when the company is not registered', async () => {
    const { cookie } = await signUp({ gstRegistered: false });
    const client = await newClient(cookie);
    expect((await newDoc(cookie, client.id)).body).toMatchObject({ taxBp: 0, taxCents: 0, taxLabel: '', totalCents: 10000 });
  });

  it('charges no tax on a document dated before the registration date, and tax from that date', async () => {
    const { cookie } = await signUp({ gstRegisteredFrom: '2026-03-01' });
    const client = await newClient(cookie);
    expect((await newDoc(cookie, client.id, { issueDate: '2026-02-28' })).body).toMatchObject({ taxBp: 0, taxCents: 0, taxLabel: '' });
    expect((await newDoc(cookie, client.id, { issueDate: '2026-03-01' })).body).toMatchObject({ taxBp: 1300, taxCents: 1300, taxLabel: 'HST' });
  });

  it('rounds lines, then taxes the subtotal once', async () => {
    const { cookie } = await signUp();
    const client = await newClient(cookie);
    // 1.5 x $0.33 = 49.5 -> 50 cents; tax on 50 cents at 13% = 6.5 -> 7 cents.
    const { body } = await newDoc(cookie, client.id, { lines: [line(33, 150)] });
    expect(body).toMatchObject({ subtotalCents: 50, taxCents: 7, totalCents: 57 });
  });
});

describe('tax is worked out again on send, convert and edit', () => {
  const register = (cookie: string, from: string) =>
    api('/api/company', post({ gstRegistered: true, gstRegisteredFrom: from, gstNumber: '123456789RT0001' }, cookie, 'PATCH'));

  it('blocked by must_register, then registered: send charges tax', async () => {
    const { cookie } = await signUp({ gstRegistered: false });
    const client = await newClient(cookie);
    await sentInvoice(cookie, client.id, { issueDate: '2026-02-01', lines: [line(2_000_000)] });
    const { body: x } = await newDoc(cookie, client.id, { issueDate: '2026-02-10', lines: [line(900_000)] });
    const { body: y } = await newDoc(cookie, client.id, { issueDate: '2026-02-11', lines: [line(900_000)] });
    expect((await api(`/api/documents/${x.id}/send`, act(cookie))).status).toBe(200);
    expect(y.taxCents).toBe(0);
    const blocked = await api(`/api/documents/${y.id}/send`, act(cookie));
    expect(blocked.status).toBe(422);
    expect((await register(cookie, '2026-02-11')).status).toBe(200);
    const res = await api(`/api/documents/${y.id}/send`, act(cookie));
    expect(res.status).toBe(200);
    expect(await j(res)).toMatchObject({ status: 'sent', taxLabel: 'HST', taxBp: 1300, subtotalCents: 900_000, taxCents: 117_000, totalCents: 1_017_000 });
    expect((await j(await api(`/api/documents/${y.id}`, get(cookie)))).taxCents).toBe(117_000);
  });

  it('a draft made while registered goes out untaxed once registration is turned off', async () => {
    const { cookie } = await signUp();
    const client = await newClient(cookie);
    const { body: doc } = await newDoc(cookie, client.id);
    expect(doc.taxCents).toBe(1300);
    expect((await api('/api/company', post({ gstRegistered: false }, cookie, 'PATCH'))).status).toBe(200);
    const sent = await j(await api(`/api/documents/${doc.id}/send`, act(cookie)));
    expect(sent).toMatchObject({ status: 'sent', taxBp: 0, taxCents: 0, taxLabel: '', totalCents: 10000 });
  });

  it('the send audit row records the new tax figures', async () => {
    const { cookie, companyId } = await signUp({ gstRegistered: false });
    const client = await newClient(cookie);
    const { body: doc } = await newDoc(cookie, client.id);
    await register(cookie, '2026-01-01');
    await api(`/api/documents/${doc.id}/send`, act(cookie));
    const send = (await auditRows(companyId, 'document')).find((r) => r.action === 'send')!;
    expect(JSON.parse(send.after_json)).toMatchObject({ status: 'sent', taxCents: 1300, totalCents: 11300 });
  });

  it('convert taxes the invoice by its own date: across the registration date', async () => {
    const { cookie } = await signUp({ gstRegisteredFrom: '2026-03-01' });
    const client = await newClient(cookie);
    const { body: q } = await newDoc(cookie, client.id, { kind: 'quote', issueDate: '2026-02-01' });
    expect(q.taxCents).toBe(0);
    const inv = await j(await api(`/api/documents/${q.id}/convert`, act(cookie)));
    expect(inv).toMatchObject({ kind: 'invoice', taxBp: 1300, taxCents: 1300, totalCents: 11300 });
  });

  it('convert taxes the invoice by its own date: across a rate change', async () => {
    const { cookie } = await signUp({ gstRegisteredFrom: '2020-01-01' });
    const client = await newClient(cookie);
    const job = await newJob(cookie, client.id, { province: 'NS' });
    const { body: q } = await newDoc(cookie, client.id, { kind: 'quote', jobId: job.id, issueDate: '2025-03-31' });
    expect(q.taxBp).toBe(1500);
    const inv = await j(await api(`/api/documents/${q.id}/convert`, act(cookie)));
    expect(inv).toMatchObject({ taxBp: 1400, taxCents: 1400 });
  });

  it('PATCH moving issueDate across the registration date turns tax on and off', async () => {
    const { cookie } = await signUp({ gstRegisteredFrom: '2026-03-01' });
    const client = await newClient(cookie);
    const { body: doc } = await newDoc(cookie, client.id, { issueDate: '2026-02-15' });
    expect(doc.taxCents).toBe(0);
    const on = await j(await api(`/api/documents/${doc.id}`, patch({ issueDate: '2026-03-01' }, cookie)));
    expect(on).toMatchObject({ taxBp: 1300, taxCents: 1300, totalCents: 11300 });
    const off = await j(await api(`/api/documents/${doc.id}`, patch({ issueDate: '2026-02-28' }, cookie)));
    expect(off).toMatchObject({ taxBp: 0, taxCents: 0, totalCents: 10000 });
  });
});

describe('a $0 invoice', () => {
  it('is paid as soon as it is sent, and can still be voided', async () => {
    const { cookie } = await signUp();
    const client = await newClient(cookie);
    const { body: doc } = await newDoc(cookie, client.id, { issueDate: '2026-01-01', lines: [line(0)] });
    expect(doc.totalCents).toBe(0);
    const sent = await j(await api(`/api/documents/${doc.id}/send`, act(cookie)));
    expect(sent).toMatchObject({ status: 'paid', displayStatus: 'Paid', balanceCents: 0 });
    const voided = await api(`/api/documents/${doc.id}/void`, act(cookie));
    expect(voided.status).toBe(200);
    expect(await j(voided)).toMatchObject({ status: 'void' });
  });

  it('a $0 quote is only sent', async () => {
    const { cookie } = await signUp();
    const client = await newClient(cookie);
    const { body: q } = await newDoc(cookie, client.id, { kind: 'quote', lines: [line(0)] });
    expect((await j(await api(`/api/documents/${q.id}/send`, act(cookie)))).status).toBe('sent');
  });
});

describe('client and job checks', () => {
  it('rejects a job that belongs to a different client', async () => {
    const { cookie } = await signUp();
    const a = await newClient(cookie, { name: 'A' });
    const b = await newClient(cookie, { name: 'B' });
    const job = await newJob(cookie, b.id);
    const { res, body } = await newDoc(cookie, a.id, { jobId: job.id });
    expect(res.status).toBe(422);
    expect(body.field).toBe('jobId');
  });

  it('rejects a sub contact, an unknown client and a missing client', async () => {
    const { cookie } = await signUp();
    const sub = await newClient(cookie, { name: 'Sub', type: 'sub' });
    expect((await newDoc(cookie, sub.id)).res.status).toBe(422);
    expect((await newDoc(cookie, 'nope')).res.status).toBe(422);
    expect((await newDoc(cookie, undefined as unknown as string)).res.status).toBe(422);
  });

  it('a client outside Canada is 422 foreign_client_unsupported', async () => {
    const { cookie, companyId } = await signUp();
    const id = crypto.randomUUID();
    await env.DB.prepare(`INSERT INTO contacts (id, company_id, name, country, type, created_at) VALUES (?1, ?2, 'US Co', 'US', 'client', ?3)`)
      .bind(id, companyId, new Date().toISOString())
      .run();
    const { res, body } = await newDoc(cookie, id);
    expect(res.status).toBe(422);
    expect(body.error).toBe('foreign_client_unsupported');
  });
});

describe('input limits', () => {
  it('rejects a document with no lines, too many lines, and bad line values', async () => {
    const { cookie } = await signUp();
    const client = await newClient(cookie);
    const bad: Json[] = [
      { lines: [] },
      { lines: undefined },
      { lines: Array.from({ length: 201 }, () => line()) },
      { lines: [line(100, 100, '')] },
      { lines: [line(100, 100, '   ')] },
      { lines: [line(100, 100, 'x'.repeat(501))] },
      { lines: [line(100, 0)] },
      { lines: [line(100, -100)] },
      { lines: [line(100, 1.5)] },
      { lines: [line(-1)] },
      { lines: [line(1.5)] },
      { lines: [{ description: 'x', qtyHundredths: '100', unitCents: 100 }] },
      { lines: [line(Number.MAX_SAFE_INTEGER, 100)] },
      { lines: [line(Number.MAX_SAFE_INTEGER, 1), line(Number.MAX_SAFE_INTEGER, 1)] },
      { lines: [line(1e20)] },
      { notes: 'x'.repeat(2001) },
      { notes: 5 },
      { kind: 'receipt' },
      { issueDate: '2026-02-30' },
      { issueDate: '2026-6-1' },
      { issueDate: '1990-01-01' },
      { dueDate: '2026-05-31' },
      { dueDate: '2026-13-01' },
    ];
    for (const b of bad) {
      const { res } = await newDoc(cookie, client.id, b);
      expect(res.status, JSON.stringify(b).slice(0, 80)).toBe(422);
    }
    expect((await newDoc(cookie, client.id, { lines: Array.from({ length: 200 }, () => line(0)) })).res.status).toBe(201);
    expect((await newDoc(cookie, client.id, { notes: 'x'.repeat(2000), lines: [line(1, 1, 'y'.repeat(500))] })).res.status).toBe(201);
  });

  it('malformed JSON is 422', async () => {
    const { cookie } = await signUp();
    const res = await api('/api/documents', { method: 'POST', headers: { 'content-type': 'application/json', cookie }, body: '{"kind":' });
    expect(res.status).toBe(422);
  });
});

describe('due date and display status', () => {
  it('an invoice due date defaults to issue date plus 30 days; a quote has none', async () => {
    const { cookie } = await signUp();
    const client = await newClient(cookie);
    expect((await newDoc(cookie, client.id, { issueDate: '2026-06-01' })).body.dueDate).toBe('2026-07-01');
    expect((await newDoc(cookie, client.id, { issueDate: '2026-12-15' })).body.dueDate).toBe('2027-01-14');
    expect((await newDoc(cookie, client.id, { issueDate: '2026-06-01', dueDate: '2026-06-01' })).body.dueDate).toBe('2026-06-01');
    expect((await newDoc(cookie, client.id, { kind: 'quote' })).body.dueDate).toBeNull();
  });

  it('todayIn uses the company time zone', () => {
    const at = new Date('2026-07-15T03:00:00Z');
    expect(todayIn('America/Toronto', at)).toBe('2026-07-14');
    expect(todayIn('America/St_Johns', at)).toBe('2026-07-15');
  });

  it('is Pending on the due date, Overdue the day after, and Paid overrides overdue', async () => {
    const { cookie, companyId } = await signUp();
    const client = await newClient(cookie);
    const doc = await sentInvoice(cookie, client.id, { issueDate: '2026-06-01', dueDate: '2026-07-14' });
    const { cdb, company } = await svc(companyId);
    const on = await getDocument(cdb, company, doc.id, new Date('2026-07-14T12:00:00Z'));
    const after = await getDocument(cdb, company, doc.id, new Date('2026-07-15T12:00:00Z'));
    expect(on.ok && on.value.displayStatus).toBe('Pending');
    expect(after.ok && after.value.displayStatus).toBe('Overdue');
    // 03:00 UTC on the 15th is still the 14th in Toronto.
    const lateNight = await getDocument(cdb, company, doc.id, new Date('2026-07-15T03:00:00Z'));
    expect(lateNight.ok && lateNight.value.displayStatus).toBe('Pending');

    await pay(cookie, doc.id, 5000);
    const partial = await getDocument(cdb, company, doc.id, new Date('2026-07-15T12:00:00Z'));
    expect(partial.ok && partial.value).toMatchObject({ status: 'partial', displayStatus: 'Overdue' });
    await pay(cookie, doc.id, 6300);
    const paid = await getDocument(cdb, company, doc.id, new Date('2026-07-15T12:00:00Z'));
    expect(paid.ok && paid.value).toMatchObject({ status: 'paid', displayStatus: 'Paid' });
  });

  it('quotes show Draft, Sent and Accepted', async () => {
    const { cookie } = await signUp();
    const client = await newClient(cookie);
    const { body: q } = await newDoc(cookie, client.id, { kind: 'quote' });
    expect(q.displayStatus).toBe('Draft');
    expect((await j(await api(`/api/documents/${q.id}/send`, act(cookie)))).displayStatus).toBe('Sent');
    await api(`/api/documents/${q.id}/convert`, act(cookie));
    expect((await j(await api(`/api/documents/${q.id}`, get(cookie)))).displayStatus).toBe('Accepted');
  });
});

describe('listing', () => {
  async function seed() {
    const s = await signUp();
    const zed = await newClient(s.cookie, { name: 'Zed Builders' });
    const amy = await newClient(s.cookie, { name: 'Amy 50%_off' });
    const job = await newJob(s.cookie, amy.id);
    const a = await sentInvoice(s.cookie, zed.id, { issueDate: '2026-06-01', dueDate: '2026-06-10', lines: [line(30000)] }); // INV-0001 overdue
    const b = await sentInvoice(s.cookie, amy.id, { issueDate: '2026-07-01', dueDate: '2026-08-30', lines: [line(10000)], jobId: job.id }); // INV-0002 pending
    const c = (await newDoc(s.cookie, amy.id, { issueDate: '2026-07-02', lines: [line(20000)], notes: 'deck stain' })).body; // INV-0003 draft
    const q = (await newDoc(s.cookie, zed.id, { kind: 'quote' })).body; // Q-0001
    return { ...s, zed, amy, job, a, b, c, q };
  }
  const nums = (rows: Json[]) => rows.map((r) => r.number);

  it('filters by kind, jobId, displayStatus and q', async () => {
    const s = await seed();
    const { cdb, company } = await svc(s.companyId);
    const now = new Date('2026-07-15T12:00:00Z');
    const run = async (q: Record<string, string>) => {
      const r = await listDocuments(cdb, company, q, now);
      if (!r.ok) throw new Error(JSON.stringify(r.fail));
      return nums(r.value).sort();
    };
    expect(await run({ kind: 'quote' })).toEqual(['Q-0001']);
    expect(await run({ kind: 'invoice' })).toEqual(['INV-0001', 'INV-0002', 'INV-0003']);
    expect(await run({ jobId: s.job.id })).toEqual(['INV-0002']);
    expect(await run({ displayStatus: 'Overdue' })).toEqual(['INV-0001']);
    expect(await run({ displayStatus: 'Pending' })).toEqual(['INV-0002']);
    expect(await run({ displayStatus: 'Draft' })).toEqual(['INV-0003', 'Q-0001']);
    expect(await run({ q: 'zed' })).toEqual(['INV-0001', 'Q-0001']);
    expect(await run({ q: 'inv-0002' })).toEqual(['INV-0002']);
    expect(await run({ q: 'STAIN' })).toEqual(['INV-0003']);
    // % and _ are literal, not wildcards.
    expect(await run({ q: '50%_' })).toEqual(['INV-0002', 'INV-0003']);
    expect(await run({ q: '%' })).toEqual(['INV-0002', 'INV-0003']);
    expect(await run({ q: '_' })).toEqual(['INV-0002', 'INV-0003']);
    // Matching never spans two fields.
    expect(await run({ q: 'INV-0001Zed' })).toEqual([]);
  });

  it('sorts by client, amount, due and number in both directions', async () => {
    const s = await seed();
    const list = async (qs: string) => {
      const res = await api(`/api/documents?kind=invoice&${qs}`, get(s.cookie));
      expect(res.status).toBe(200);
      return nums((await j(res)) as Json[]);
    };
    expect(await list('sort=amount&dir=asc')).toEqual(['INV-0002', 'INV-0003', 'INV-0001']);
    expect(await list('sort=amount&dir=desc')).toEqual(['INV-0001', 'INV-0003', 'INV-0002']);
    expect(await list('sort=client&dir=asc')).toEqual(['INV-0002', 'INV-0003', 'INV-0001']);
    expect(await list('sort=number&dir=desc')).toEqual(['INV-0003', 'INV-0002', 'INV-0001']);
    expect(await list('sort=due&dir=asc')).toEqual(['INV-0001', 'INV-0003', 'INV-0002']);
  });

  it('invalid filter values are 422', async () => {
    const s = await seed();
    for (const qs of ['sort=price', 'dir=up', 'displayStatus=overdue', 'displayStatus=Lost', 'kind=bill', 'jobId=', 'q=' + 'x'.repeat(201)]) {
      expect((await api(`/api/documents?${qs}`, get(s.cookie))).status, qs).toBe(422);
    }
  });

  it('a list includes client name, paid and balance', async () => {
    const s = await seed();
    await pay(s.cookie, s.a.id, 1000);
    const rows = (await j(await api('/api/documents?q=INV-0001', get(s.cookie)))) as unknown as Json[];
    expect(rows[0]).toMatchObject({ clientName: 'Zed Builders', paidCents: 1000, balanceCents: 33900 - 1000 });
  });
});

describe('numbering', () => {
  it('numbers quotes and invoices separately per company', async () => {
    const a = await signUp();
    const ca = await newClient(a.cookie);
    expect((await newDoc(a.cookie, ca.id, { kind: 'quote' })).body.number).toBe('Q-0001');
    expect((await newDoc(a.cookie, ca.id)).body.number).toBe('INV-0001');
    expect((await newDoc(a.cookie, ca.id)).body.number).toBe('INV-0002');
    const b = await signUp();
    const cb = await newClient(b.cookie);
    expect((await newDoc(b.cookie, cb.id)).body.number).toBe('INV-0001');
  });

  it('two creates fired together get different numbers', async () => {
    const { cookie } = await signUp();
    const client = await newClient(cookie);
    const all = await Promise.all(Array.from({ length: 4 }, () => newDoc(cookie, client.id)));
    expect(all.map((r) => r.res.status)).toEqual([201, 201, 201, 201]);
    expect(new Set(all.map((r) => r.body.number)).size).toBe(4);
  });

  it('skips a number already used, and grows past 9999', async () => {
    const { cookie, companyId } = await signUp();
    const client = await newClient(cookie);
    const { body: first } = await newDoc(cookie, client.id);
    // Wind the counter back so the next number clashes with INV-0001.
    await env.DB.prepare(`UPDATE companies SET next_invoice_number = 1 WHERE id = ?1`).bind(companyId).run();
    const { res, body } = await newDoc(cookie, client.id);
    expect(res.status).toBe(201);
    expect(first.number).toBe('INV-0001');
    expect(body.number).toBe('INV-0002');
    await env.DB.prepare(`UPDATE companies SET next_invoice_number = 10000 WHERE id = ?1`).bind(companyId).run();
    expect((await newDoc(cookie, client.id)).body.number).toBe('INV-10000');
  });
});

describe('editing and locking', () => {
  it('a draft can be edited and recalculates', async () => {
    const { cookie } = await signUp();
    const client = await newClient(cookie);
    const job = await newJob(cookie, client.id, { province: 'NS' });
    const { body: doc } = await newDoc(cookie, client.id);
    const res = await api(`/api/documents/${doc.id}`, patch({ jobId: job.id, lines: [line(20000), line(5000, 200, 'Parts')], notes: 'hi' }, cookie));
    expect(res.status).toBe(200);
    const up = await j(res);
    expect(up).toMatchObject({ number: doc.number, taxBp: 1400, subtotalCents: 30000, taxCents: 4200, totalCents: 34200, notes: 'hi' });
    expect(up.lines).toHaveLength(2);
    expect((await j(await api(`/api/documents/${doc.id}`, get(cookie)))).lines.map((l: Json) => l.description)).toEqual(['Work', 'Parts']);
    // A new issue date without a due date re-defaults the due date.
    expect((await j(await api(`/api/documents/${doc.id}`, patch({ issueDate: '2026-08-01' }, cookie)))).dueDate).toBe('2026-08-31');
    expect((await api(`/api/documents/${doc.id}`, patch({ kind: 'quote' }, cookie))).status).toBe(422);
    expect((await api(`/api/documents/${doc.id}`, patch({ lines: [] }, cookie))).status).toBe(422);
  });

  it('a sent invoice PATCH is 409 locked', async () => {
    const { cookie } = await signUp();
    const client = await newClient(cookie);
    const doc = await sentInvoice(cookie, client.id);
    const res = await api(`/api/documents/${doc.id}`, patch({ notes: 'x' }, cookie));
    expect(res.status).toBe(409);
    expect(await j(res)).toEqual({ error: 'locked' });
  });

  it('a sent invoice with no payments can be voided', async () => {
    const { cookie } = await signUp();
    const client = await newClient(cookie);
    const doc = await sentInvoice(cookie, client.id);
    const res = await api(`/api/documents/${doc.id}/void`, act(cookie));
    expect(res.status).toBe(200);
    expect(await j(res)).toMatchObject({ status: 'void', displayStatus: 'Void' });
    expect((await api(`/api/documents/${doc.id}/void`, act(cookie))).status).toBe(409);
    expect((await api(`/api/documents/${doc.id}`, patch({ notes: 'x' }, cookie))).status).toBe(409);
  });

  it('an invoice with a payment cannot be voided until the payment is deleted', async () => {
    const { cookie } = await signUp();
    const client = await newClient(cookie);
    const doc = await sentInvoice(cookie, client.id);
    const { body: p } = await pay(cookie, doc.id, 1000);
    const res = await api(`/api/documents/${doc.id}/void`, act(cookie));
    expect(res.status).toBe(409);
    expect(await j(res)).toEqual({ error: 'has_payments' });
    expect((await api(`/api/payments/${p.id}`, del(cookie))).status).toBe(200);
    expect((await api(`/api/documents/${doc.id}/void`, act(cookie))).status).toBe(200);
  });

  it('a quote is editable until accepted; void is invoice-only', async () => {
    const { cookie } = await signUp();
    const client = await newClient(cookie);
    const { body: q } = await newDoc(cookie, client.id, { kind: 'quote' });
    await api(`/api/documents/${q.id}/send`, act(cookie));
    expect((await api(`/api/documents/${q.id}`, patch({ notes: 'sent but editable' }, cookie))).status).toBe(200);
    expect((await api(`/api/documents/${q.id}/void`, act(cookie))).status).toBe(422);
    await api(`/api/documents/${q.id}/convert`, act(cookie));
    const res = await api(`/api/documents/${q.id}`, patch({ notes: 'x' }, cookie));
    expect(res.status).toBe(409);
    expect(await j(res)).toEqual({ error: 'locked' });
  });

  it('send moves a draft to sent once', async () => {
    const { cookie } = await signUp();
    const client = await newClient(cookie);
    const { body: doc } = await newDoc(cookie, client.id);
    const res = await api(`/api/documents/${doc.id}/send`, act(cookie));
    expect(res.status).toBe(200);
    expect(await j(res)).toMatchObject({ status: 'sent', displayStatus: expect.stringMatching(/Pending|Overdue/) });
    expect((await api(`/api/documents/${doc.id}/send`, act(cookie))).status).toBe(409);
  });
});

describe('convert', () => {
  it('copies lines into a draft invoice and accepts the quote', async () => {
    const { cookie } = await signUp();
    const client = await newClient(cookie);
    const job = await newJob(cookie, client.id, { province: 'NS' });
    const { body: q } = await newDoc(cookie, client.id, { kind: 'quote', jobId: job.id, notes: 'n', lines: [line(1000, 300, 'Tiles'), line(2500, 100, 'Grout')] });
    const res = await api(`/api/documents/${q.id}/convert`, act(cookie));
    expect(res.status).toBe(201);
    const inv = await j(res);
    expect(inv).toMatchObject({ kind: 'invoice', status: 'draft', number: 'INV-0001', clientId: client.id, jobId: job.id, subtotalCents: 5500, taxBp: 1400, notes: 'n' });
    expect(inv.lines.map((l: Json) => [l.description, l.qtyHundredths, l.unitCents])).toEqual([['Tiles', 300, 1000], ['Grout', 100, 2500]]);
    expect(inv.dueDate).not.toBeNull();
    expect((await j(await api(`/api/documents/${q.id}`, get(cookie)))).status).toBe('accepted');
    expect((await api(`/api/documents/${q.id}/convert`, act(cookie))).status).toBe(409);
    expect((await api(`/api/documents/${inv.id}/convert`, act(cookie))).status).toBe(422);
  });
});

describe('audit', () => {
  it('writes a row for create, update, send, convert and void', async () => {
    const { cookie, companyId } = await signUp();
    const client = await newClient(cookie);
    const { body: q } = await newDoc(cookie, client.id, { kind: 'quote' });
    await api(`/api/documents/${q.id}`, patch({ notes: 'x' }, cookie));
    await api(`/api/documents/${q.id}/send`, act(cookie));
    const inv = await j(await api(`/api/documents/${q.id}/convert`, act(cookie)));
    await api(`/api/documents/${inv.id}/send`, act(cookie));
    await api(`/api/documents/${inv.id}/void`, act(cookie));
    const rows = await auditRows(companyId, 'document');
    const seen = rows.map((r) => `${r.entity_id === q.id ? 'q' : 'i'}:${r.action}`);
    expect(seen).toEqual(['q:create', 'q:update', 'q:send', 'q:convert', 'i:create', 'i:send', 'i:void']);
    expect(rows.every((r) => r.actor === 'user')).toBe(true);
  });

  it('no audit row ever holds the public link token', async () => {
    const { cookie, companyId } = await signUp();
    const client = await newClient(cookie);
    const { body: q } = await newDoc(cookie, client.id, { kind: 'quote' });
    await api(`/api/documents/${q.id}`, patch({ notes: 'x' }, cookie));
    await api(`/api/documents/${q.id}/send`, act(cookie));
    const inv = await j(await api(`/api/documents/${q.id}/convert`, act(cookie)));
    await api(`/api/documents/${inv.id}`, patch({ notes: 'y' }, cookie));
    await api(`/api/documents/${inv.id}/send`, act(cookie));
    const { body: p } = await pay(cookie, inv.id, 100);
    await api(`/api/payments/${p.id}`, del(cookie));
    await api(`/api/payments/${p.id}/restore`, act(cookie));
    await api(`/api/payments/${p.id}`, del(cookie));
    await api(`/api/documents/${inv.id}/void`, act(cookie));
    const tokens = (await env.DB.prepare(`SELECT public_token FROM documents WHERE company_id = ?1`).bind(companyId).all<Json>()).results.map((r) => r.public_token);
    expect(tokens).toHaveLength(2);
    const all = (await env.DB.prepare(`SELECT before_json, after_json FROM audit_log WHERE company_id = ?1`).bind(companyId).all<Json>()).results;
    expect(all.length).toBeGreaterThan(8);
    for (const r of all) {
      const text = `${r.before_json ?? ''} ${r.after_json ?? ''}`;
      expect(text).not.toMatch(/publicToken|public_token/);
      for (const t of tokens) expect(text).not.toContain(t);
    }
  });
});

describe('tenant isolation', () => {
  it("company B gets 404 for company A's document and its actions, and cannot use A's client or job", async () => {
    const a = await signUp();
    const ca = await newClient(a.cookie);
    const ja = await newJob(a.cookie, ca.id);
    const { body: doc } = await newDoc(a.cookie, ca.id, { kind: 'quote' });
    const b = await signUp();
    const cb = await newClient(b.cookie);
    expect((await api(`/api/documents/${doc.id}`, get(b.cookie))).status).toBe(404);
    expect((await api(`/api/documents/${doc.id}`, patch({ notes: 'x' }, b.cookie))).status).toBe(404);
    for (const action of ['send', 'convert', 'void']) {
      expect((await api(`/api/documents/${doc.id}/${action}`, act(b.cookie))).status, action).toBe(404);
    }
    expect((await pay(b.cookie, doc.id, 100)).res.status).toBe(404);
    expect((await api(`/api/documents/${doc.id}/pdf`, get(b.cookie))).status).toBe(404);
    expect(await j(await api('/api/documents', get(b.cookie)))).toEqual([]);
    expect((await newDoc(b.cookie, ca.id)).res.status).toBe(422);
    expect((await newDoc(b.cookie, cb.id, { jobId: ja.id })).res.status).toBe(422);
    // A's quote is untouched.
    expect((await j(await api(`/api/documents/${doc.id}`, get(a.cookie)))).status).toBe('draft');
  });
});

describe('public link', () => {
  async function published(opts: Json = {}) {
    const s = await signUp();
    await env.DB.prepare(
      `UPDATE companies SET name = ?2, gst_number = '123456789RT0001', address_line1 = '9 Shop Rd', city = 'Barrie',
         postal_code = 'L4M 1A1', phone = '705-555-0100', email = 'owner@shop.ca', payment_note = ?3 WHERE id = ?1`,
    )
      .bind(s.companyId, opts.companyName ?? 'Best Plumbing', opts.paymentNote ?? 'E-transfer to pay@shop.ca')
      .run();
    const client = await newClient(s.cookie, { name: opts.clientName ?? 'Ann Client', addressLine1: '1 Main St', city: 'Orillia', postalCode: 'L3V 1A1' });
    const doc = await sentInvoice(s.cookie, client.id, {
      issueDate: '2026-06-01',
      dueDate: '2099-07-01',
      notes: opts.notes ?? 'Thanks!',
      lines: opts.lines ?? [line(10000, 100, opts.description ?? 'Install sink')],
    });
    return { ...s, client, doc };
  }

  it('works without login and shows the document, company and client details', async () => {
    const { doc } = await published();
    expect(doc.publicToken).toMatch(/^[A-Za-z0-9_-]{32}$/);
    const res = await api(`/d/${doc.publicToken}`);
    expect(res.status).toBe(200);
    expect(res.headers.get('content-type')).toMatch(/^text\/html/);
    expect(res.headers.get('cache-control')).toBe('private, no-store');
    expect(res.headers.get('x-robots-tag')).toBe('noindex');
    expect(res.headers.get('content-security-policy')).toContain("default-src 'self'");
    expect(res.headers.get('x-content-type-options')).toBe('nosniff');
    expect(res.headers.get('referrer-policy')).toBe('same-origin');
    const html = await res.text();
    for (const s of [
      'Best Plumbing', '123456789RT0001', 'INV-0001', 'Ann Client', 'Install sink', '2026-06-01', '2099-07-01',
      '9 Shop Rd', '705-555-0100', 'owner@shop.ca', 'E-transfer to pay@shop.ca', '1 Main St', 'Orillia',
      'HST', '13%', '$13.00', '$113.00', 'Pending', 'Thanks!',
    ]) {
      expect(html, s).toContain(s);
    }
    expect(html).not.toMatch(/<script/i);
  });

  it('unknown, malformed and draft tokens are 404', async () => {
    const s = await signUp();
    const client = await newClient(s.cookie);
    const { body: draft } = await newDoc(s.cookie, client.id);
    expect((await api(`/d/${draft.publicToken}`)).status).toBe(404);
    expect((await api(`/d/${draft.publicToken}/pdf`)).status).toBe(404);
    expect((await api(`/d/${'A'.repeat(32)}`)).status).toBe(404);
    expect((await api('/d/short')).status).toBe(404);
    expect((await api(`/d/${draft.publicToken}x`)).status).toBe(404);
    const page = await (await api('/d/short')).text();
    expect(page).toContain('<meta name="viewport"');
    expect(page).toContain('This link is not valid.');
  });

  for (const payload of ['<script>alert(1)</script>', '"><img src=x onerror=alert(1)>']) {
    it(`escapes user text: ${payload}`, async () => {
      const { doc } = await published({ clientName: payload, description: payload, notes: payload, companyName: payload, paymentNote: payload });
      const html = await (await api(`/d/${doc.publicToken}`)).text();
      expect(html).not.toContain(payload);
      expect(html).not.toMatch(/<script/i);
      expect(html).not.toMatch(/<img[^>]*onerror/i);
      const escaped = payload.replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;').replace(/"/g, '&quot;');
      expect(html).toContain(escaped);
    });
  }

  it('serves the logo from the public link, same origin, with nosniff', async () => {
    const { doc, companyId } = await published();
    expect((await api(`/d/${doc.publicToken}/logo`)).status).toBe(404);
    const png = new Uint8Array([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a, 1, 2, 3]);
    await env.RECEIPTS.put(`logos/${companyId}`, png, { httpMetadata: { contentType: 'image/png' } });
    await env.DB.prepare(`UPDATE companies SET logo_key = ?2 WHERE id = ?1`).bind(companyId, `logos/${companyId}`).run();
    const res = await api(`/d/${doc.publicToken}/logo`);
    expect(res.status).toBe(200);
    expect(res.headers.get('content-type')).toBe('image/png');
    expect(res.headers.get('x-content-type-options')).toBe('nosniff');
    expect(new Uint8Array(await res.arrayBuffer())).toEqual(png);
    const html = await (await api(`/d/${doc.publicToken}`)).text();
    expect(html).toContain(`<img src="/d/${doc.publicToken}/logo"`);
  });

  it('a void invoice still shows, marked Void', async () => {
    const { doc, cookie } = await published();
    await api(`/api/documents/${doc.id}/void`, act(cookie));
    const html = await (await api(`/d/${doc.publicToken}`)).text();
    expect(html).toContain('Void');
  });
});

describe('pdf', () => {
  async function pdfFor(opts: Json = {}) {
    const s = await signUp();
    const client = await newClient(s.cookie, { name: opts.clientName ?? 'Ann Client' });
    const doc = await sentInvoice(s.cookie, client.id, { lines: opts.lines ?? [line()], notes: opts.notes });
    return { ...s, doc };
  }

  it('pdf endpoint returns a PDF, publicly and for the signed-in owner', async () => {
    const { doc, cookie } = await pdfFor();
    for (const res of [await api(`/d/${doc.publicToken}/pdf`), await api(`/api/documents/${doc.id}/pdf`, get(cookie))]) {
      expect(res.status).toBe(200);
      expect(res.headers.get('content-type')).toBe('application/pdf');
      expect(res.headers.get('cache-control')).toBe('private, no-store');
      const bytes = new Uint8Array(await res.arrayBuffer());
      expect(new TextDecoder().decode(bytes.slice(0, 4))).toBe('%PDF');
      expect((await PDFDocument.load(bytes)).getPageCount()).toBe(1);
    }
  });

  it('emoji and non-Latin text never cause an error', async () => {
    const { doc } = await pdfFor({ clientName: '李雷 🔧 Ñandú', lines: [line(100, 100, 'Пайка труб ✅ — “quotes”')], notes: '👍\u0000‮' });
    const res = await api(`/d/${doc.publicToken}/pdf`);
    expect(res.status).toBe(200);
    expect(new TextDecoder().decode(new Uint8Array(await res.arrayBuffer()).slice(0, 4))).toBe('%PDF');
  });

  it('long descriptions wrap and many lines go onto more pages', async () => {
    const lines = Array.from({ length: 120 }, (_, i) => line(100, 100, `Line ${i} ` + 'word '.repeat(60)));
    const { doc } = await pdfFor({ lines });
    const res = await api(`/d/${doc.publicToken}/pdf`);
    expect(res.status).toBe(200);
    expect((await PDFDocument.load(new Uint8Array(await res.arrayBuffer()))).getPageCount()).toBeGreaterThan(2);
  });
});

describe('pdf cost on long unbroken text', () => {
  const view = (lines: number, desc: string, notes: string): DocumentView => ({
    company: {
      name: 'Co', gstNumber: null, addressLine1: null, addressLine2: null, city: null, province: 'ON', postalCode: null,
      phone: null, email: null, paymentNote: null, hasLogo: false,
    },
    client: { name: 'Client', addressLine1: null, addressLine2: null, city: null, province: null, postalCode: null },
    kind: 'invoice', number: 'INV-0001', status: 'sent', displayStatus: 'Pending', issueDate: '2026-06-01',
    dueDate: '2026-07-01', taxLabel: 'HST', taxBp: 1300, subtotalCents: 100, taxCents: 13, totalCents: 113,
    paidCents: 0, balanceCents: 113, notes,
    lines: Array.from({ length: lines }, () => ({ description: desc, qtyHundredths: 100, unitCents: 100, lineCents: 100 })),
  });

  it('keeps line breaks in descriptions and notes (\r\n is one break); other control characters go', async () => {
    const font = await (await PDFDocument.create()).embedFont(StandardFonts.Helvetica);
    const clean = sanitizer(font);
    expect(clean('Supply\r\nInstall\nTest\u0000ed\u0007', true)).toBe('Supply\nInstall\nTested');
    expect(wrap(clean('Supply\r\nInstall\n\nTest', true), font, 10, 300)).toEqual(['Supply', 'Install', '', 'Test']);
    // Single-line text (names, totals) turns a break into a space instead of gluing words.
    expect(clean('Ann\r\nClient')).toBe('Ann Client');
    const bytes = await renderDocumentPdf(view(1, 'Part one\nPart two', 'Thanks\r\nSee you'));
    expect((await PDFDocument.load(bytes)).getPageCount()).toBe(1);
  });

  it('wraps a 500-character unbroken description into chunks that fit the column', async () => {
    const font = await (await PDFDocument.create()).embedFont(StandardFonts.Helvetica);
    const word = 'W'.repeat(250) + 'i'.repeat(250);
    const out = wrap(word, font, 10, 300);
    expect(out.join('')).toBe(word);
    expect(out.length).toBeGreaterThan(1);
    for (const chunk of out) expect(font.widthOfTextAtSize(chunk, 10)).toBeLessThanOrEqual(300);
    const t0 = Date.now();
    const bytes = await renderDocumentPdf(view(1, word, ''));
    expect(Date.now() - t0).toBeLessThan(1500);
    expect((await PDFDocument.load(bytes)).getPageCount()).toBe(1);
  });

  it('renders the largest allowed document (200 x 500 unbroken + 2000 unbroken notes) within budget', async () => {
    const t0 = Date.now();
    const bytes = await renderDocumentPdf(view(200, 'm'.repeat(500), 'x'.repeat(2000)));
    const ms = Date.now() - t0;
    expect(ms).toBeLessThan(1500);
    expect((await PDFDocument.load(bytes)).getPageCount()).toBeGreaterThan(1);
  });
});

describe('send racing an edit', () => {
  it('an edit committed between send reading the draft and writing it aborts the send; lines and totals stay matched', async () => {
    const { cookie, companyId } = await signUp();
    const client = await newClient(cookie);
    const { body: doc } = await newDoc(cookie, client.id, { lines: [line(10000)] }); // $100 + 13%
    const company = (await loadCompany(env.DB, companyId))!;
    const res = await sendDocument(companyDb(env.DB, companyId), company, doc.id, { actor: 'user' }, new Date(), {}, {
      beforeWrite: async () => {
        const r = await api(`/api/documents/${doc.id}`, patch({ lines: [line(20000)] }, cookie));
        expect(r.status).toBe(200);
      },
    });
    expect(res.ok).toBe(false);
    if (!res.ok) expect(res.fail).toMatchObject({ status: 409, error: 'changed' });
    const after = await j(await api(`/api/documents/${doc.id}`, get(cookie)));
    expect(after).toMatchObject({ status: 'draft', subtotalCents: 20000, taxCents: 2600, totalCents: 22600 });
    // Sending again now works with the new lines.
    expect(await j(await api(`/api/documents/${doc.id}/send`, act(cookie)))).toMatchObject({ status: 'sent', totalCents: 22600 });
  });

  it('a change of job or issue date in between also aborts the send', async () => {
    const { cookie, companyId } = await signUp();
    const client = await newClient(cookie);
    const job = await newJob(cookie, client.id, { province: 'NS' });
    const { body: doc } = await newDoc(cookie, client.id, {});
    const company = (await loadCompany(env.DB, companyId))!;
    const res = await sendDocument(companyDb(env.DB, companyId), company, doc.id, { actor: 'user' }, new Date(), {}, {
      beforeWrite: async () => {
        expect((await api(`/api/documents/${doc.id}`, patch({ jobId: job.id }, cookie))).status).toBe(200);
      },
    });
    expect(res.ok).toBe(false);
    expect((await j(await api(`/api/documents/${doc.id}`, get(cookie)))).status).toBe('draft');
  });
});
