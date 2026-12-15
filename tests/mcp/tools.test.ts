import { env } from 'cloudflare:workers';
import { beforeEach, describe, expect, it } from 'vitest';
import { INSTRUCTIONS } from '../../src/worker/mcp/instructions';
import { TOOLS } from '../../src/worker/mcp/tools';
import { setSetting } from '../../src/worker/settings';
import { api, post, resetAuthState, signUp } from '../helpers';
import { FOOTER, propsOf, tool } from './mcp-helpers';

beforeEach(resetAuthState);

const EXPECTED = [
  'get_company', 'list_contacts', 'create_contact', 'import_contacts', 'list_jobs', 'create_job', 'update_job',
  'list_documents', 'get_document', 'create_document', 'update_document', 'send_document', 'convert_quote',
  'record_payment', 'list_expenses', 'create_expense', 'update_expense', 'get_receipt_upload_link', 'list_trips',
  'create_trip', 'list_deposits', 'create_deposit', 'apply_deposit', 'get_overview', 'get_cashflow', 'search',
  'get_hst_summary', 'get_hst_periods', 'get_sub_totals', 'get_mileage_summary', 'get_history',
];

const line = (unitPrice = '100.00', quantity = '1', description = 'Work') => ({ description, quantity, unitPrice });

async function setup(opts: Parameters<typeof signUp>[0] = {}) {
  const s = await signUp(opts);
  const p = propsOf(s);
  const client = (await tool(p, 'create_contact', { name: 'Ann Client', province: 'NB' })).data;
  return { ...s, p, client };
}

async function invoice(p: ReturnType<typeof propsOf>, clientId: string, lines = [line()]) {
  const r = await tool(p, 'create_document', { kind: 'invoice', clientId, issueDate: '2026-06-01', lines });
  expect(r.isError, r.text).toBe(false);
  return r.data;
}

async function sentInvoice(p: ReturnType<typeof propsOf>, clientId: string) {
  const doc = await invoice(p, clientId);
  const r = await tool(p, 'send_document', { documentId: doc.id });
  expect(r.isError, r.text).toBe(false);
  return r.data;
}

const expense = (b: Record<string, unknown> = {}) => ({
  expenseDate: '2026-06-01', category: 'materials', amount: '56.50', taxPaid: '6.50', sellerName: 'Home Depot', ...b,
});

describe('the tool list', () => {
  it('has exactly the planned tools', () => {
    expect(TOOLS.map((t) => t.name).sort()).toEqual([...EXPECTED].sort());
  });

  it('has no tool for void, remove, delete, restore, confirm, account, admin or connections', () => {
    for (const t of TOOLS) {
      expect(t.name).not.toMatch(/void|delete|remove|restore|confirm|account|admin|setting|connection|revoke/);
    }
  });

  it('every tool has a title, a description and the right hints', () => {
    for (const t of TOOLS) {
      expect(t.title, t.name).toBeTruthy();
      expect(t.description.length, t.name).toBeGreaterThan(30);
      // get_receipt_upload_link creates a single-use link, so it is a write.
      const reads = /^(list_|get_|search$)/.test(t.name) && t.name !== 'get_receipt_upload_link';
      expect(t.annotations.readOnlyHint, t.name).toBe(reads);
      if (!reads) expect(t.annotations.destructiveHint, t.name).toBe(false);
    }
  });

  it('descriptions and instructions never call the app an accountant', () => {
    const texts = [...TOOLS.map((t) => `${t.title} ${t.description}`), INSTRUCTIONS.replace('ask an accountant', '')];
    for (const s of texts) {
      expect(s).not.toMatch(/accountant|\bCPA\b|chartered|licensed|\baudit|review|Chalkbook/i);
    }
  });
});

describe('the server instructions', () => {
  it('state each rule', () => {
    const phrases = [
      'Sprig',
      'dollar strings',
      'Never calculate or supply tax, totals or rates',
      'GST/HST number',
      '$100 or more',
      'possible_duplicate',
      'stay marked until the user confirms them in the app',
      'cannot void, remove, confirm or delete',
      'Clients outside Canada, the Quick Method and sales with no GST/HST are not supported yet',
      'social insurance number',
      'salary or dividends',
      'ask an accountant',
    ];
    for (const p of phrases) expect(INSTRUCTIONS, p).toContain(p);
  });
});

describe('writes go through the services as the AI', () => {
  it('create_expense stores the row as entered_by ai and unconfirmed, with an ai audit row', async () => {
    const { p, companyId } = await setup();
    const r = await tool(p, 'create_expense', expense());
    expect(r.isError, r.text).toBe(false);
    expect(r.data).toMatchObject({ total: '56.50', taxPaid: '6.50', enteredBy: 'ai', confirmedAt: null });
    expect(r.text.endsWith(FOOTER)).toBe(true);
    const row = await env.DB.prepare(`SELECT entered_by, confirmed_at, total_cents FROM expenses WHERE id = ?1`).bind(r.data.id).first<any>();
    expect(row).toEqual({ entered_by: 'ai', confirmed_at: null, total_cents: 5650 });
    const a = await env.DB.prepare(`SELECT actor, user_id FROM audit_log WHERE company_id = ?1 AND entity = 'expense'`).bind(companyId).first<any>();
    expect(a).toEqual({ actor: 'ai', user_id: p.userId });
  });

  it('create_expense refuses a possible duplicate unless confirmDuplicate is true', async () => {
    const { p } = await setup();
    const first = await tool(p, 'create_expense', expense());
    const again = await tool(p, 'create_expense', expense());
    expect(again.isError).toBe(true);
    expect(again.data).toMatchObject({ error: 'possible_duplicate', existingId: first.data.id });
    expect(again.text).toContain('confirmDuplicate');
    expect((await tool(p, 'create_expense', expense({ confirmDuplicate: true }))).isError).toBe(false);
  });

  it('create_document returns the app tax for the client province', async () => {
    const { p, client } = await setup();
    const r = await tool(p, 'create_document', { kind: 'invoice', clientId: client.id, issueDate: '2026-06-01', lines: [line('100.00')] });
    expect(r.isError, r.text).toBe(false);
    expect(r.data).toMatchObject({ subtotal: '100.00', tax: '15.00', total: '115.00', taxRate: '15%', taxProvince: 'NB', enteredBy: 'ai' });
    expect(r.data.confirmedAt).toBeNull();
    expect(r.text.endsWith(`\n${FOOTER}`)).toBe(true);
  });

  it('quantities are decimal strings', async () => {
    const { p, client } = await setup();
    const doc = await invoice(p, client.id, [line('80.00', '1.5')]);
    expect(doc.lines[0]).toMatchObject({ quantity: '1.5', unitPrice: '80.00', amount: '120.00' });
    const row = await env.DB.prepare(`SELECT qty_hundredths FROM document_lines WHERE document_id = ?1`).bind(doc.id).first<any>();
    expect(row.qty_hundredths).toBe(150);
  });

  it('record_payment over the balance returns over_balance with what is still owed', async () => {
    const { p, client } = await setup();
    const doc = await sentInvoice(p, client.id);
    expect((await tool(p, 'record_payment', { invoiceId: doc.id, amount: '58.50', paidDate: '2026-06-02', method: 'etransfer' })).isError).toBe(false);
    const r = await tool(p, 'record_payment', { invoiceId: doc.id, amount: '60.00', paidDate: '2026-06-02', method: 'cash' });
    expect(r.isError).toBe(true);
    expect(r.data.error).toBe('over_balance');
    expect(r.text).toBe('over_balance: payment is more than the $56.50 still owed');
  });

  it('deposits: create, list and apply', async () => {
    const { p, client } = await setup();
    const doc = await sentInvoice(p, client.id);
    const dep = await tool(p, 'create_deposit', { clientId: client.id, amount: '20.00', receivedDate: '2026-05-20', method: 'cash' });
    expect(dep.data).toMatchObject({ amount: '20.00', enteredBy: 'ai' });
    expect((await tool(p, 'list_deposits')).data).toHaveLength(1);
    const ap = await tool(p, 'apply_deposit', { depositId: dep.data.id, invoiceId: doc.id });
    expect(ap.isError, ap.text).toBe(false);
    expect((await tool(p, 'get_document', { documentId: doc.id })).data).toMatchObject({ paid: '20.00', balance: '95.00', status: 'partial' });
  });

  it('jobs, quotes, trips, contacts import and history', async () => {
    const { p, client } = await setup();
    const job = await tool(p, 'create_job', { name: 'Deck', clientId: client.id, province: 'ON' });
    expect(job.data).toMatchObject({ name: 'Deck', profit: '0.00' });
    expect((await tool(p, 'update_job', { jobId: job.data.id, status: 'active' })).data.status).toBe('active');
    const q = await tool(p, 'create_document', { kind: 'quote', clientId: client.id, jobId: job.data.id, issueDate: '2026-06-01', lines: [line()] });
    expect(q.data.tax).toBe('13.00');
    const inv = await tool(p, 'convert_quote', { quoteId: q.data.id });
    expect(inv.data).toMatchObject({ kind: 'invoice', status: 'draft', enteredBy: 'ai' });
    const upd = await tool(p, 'update_document', { documentId: inv.data.id, lines: [line('200.00')] });
    expect(upd.data).toMatchObject({ subtotal: '200.00', total: '226.00' });
    const trip = await tool(p, 'create_trip', { tripDate: '2026-06-01', km: '12.5', jobId: job.data.id });
    expect(trip.data).toMatchObject({ km: '12.5', enteredBy: 'ai' });
    expect((await tool(p, 'list_trips')).data).toHaveLength(1);
    const imp = await tool(p, 'import_contacts', { csv: 'name,province\nBob,ON\nAnn Client,ON\n' });
    expect(imp.data).toMatchObject({ created: 1 });
    const h = await tool(p, 'get_history', { entity: 'document', recordId: upd.data.id });
    expect(h.data[0]).toMatchObject({ action: 'update', actor: 'ai' });
    expect(h.data[0].after.total).toBe('226.00');
  });

  it('reports: overview, cash flow, search, HST, periods, subs, mileage', async () => {
    const { p, client } = await setup();
    await sentInvoice(p, client.id);
    await tool(p, 'create_expense', expense({ expenseDate: '2026-06-03' }));
    const ov = await tool(p, 'get_overview');
    expect(ov.data).toMatchObject({ owedToYou: '115.00', unconfirmedCount: 2 });
    expect(ov.text.endsWith(FOOTER)).toBe(true);
    expect((await tool(p, 'get_cashflow', { months: '3' })).data).toHaveLength(3);
    expect((await tool(p, 'search', { query: 'Ann' })).data[0]).toMatchObject({ kind: 'client' });
    const hst = await tool(p, 'get_hst_summary', { from: '2026-04-01', to: '2026-06-30' });
    expect(hst.data).toMatchObject({ sales: '100.00', taxCollected: '15.00', itc: '6.50', net: '8.50', unconfirmedCount: 2 });
    expect(hst.text.endsWith(FOOTER)).toBe(true);
    expect(Array.isArray((await tool(p, 'get_hst_periods')).data)).toBe(true);
    expect(Array.isArray((await tool(p, 'get_sub_totals', { year: '2026' })).data)).toBe(true);
    const m = await tool(p, 'get_mileage_summary', { year: '2026' });
    expect(m.data).toMatchObject({ year: 2026, km: '0.0', value: '0.00' });
    expect(m.data.firstRatePerKm).toMatch(/^\d+\.\d{2}$/);
    expect((await tool(p, 'get_company')).data).toMatchObject({ name: 'Test Co', province: 'ON' });
  });
});

describe('an AI change clears confirmation', () => {
  const confirmedAt = async (table: string, id: string) =>
    (await env.DB.prepare(`SELECT confirmed_at FROM ${table} WHERE id = ?1`).bind(id).first<any>()).confirmed_at;

  it('update_document and send_document on a row the person entered', async () => {
    const { p, cookie, client } = await setup();
    const mk = async () =>
      (await (await api('/api/documents', post({ kind: 'invoice', clientId: client.id, issueDate: '2026-06-01', lines: [{ description: 'W', qtyHundredths: 100, unitCents: 100 }] }, cookie))).json()) as any;
    const d1 = await mk();
    const d2 = await mk();
    expect(await confirmedAt('documents', d1.id)).not.toBeNull();
    expect((await tool(p, 'update_document', { documentId: d1.id, notes: 'by ai' })).isError).toBe(false);
    expect(await confirmedAt('documents', d1.id)).toBeNull();
    expect((await tool(p, 'send_document', { documentId: d2.id })).isError).toBe(false);
    expect(await confirmedAt('documents', d2.id)).toBeNull();
    // A person's own edit keeps it confirmed.
    const d3 = await mk();
    await api(`/api/documents/${d3.id}`, post({ notes: 'by me' }, cookie, 'PATCH'));
    expect(await confirmedAt('documents', d3.id)).not.toBeNull();
  });

  it('update_expense on a row the person entered', async () => {
    const { p, cookie } = await setup();
    const ex = (await (await api('/api/expenses', post({ expenseDate: '2026-06-01', category: 'materials', totalCents: 100 }, cookie))).json()) as any;
    expect(await confirmedAt('expenses', ex.id)).not.toBeNull();
    const r = await tool(p, 'update_expense', { expenseId: ex.id, sellerName: 'Changed' });
    expect(r.isError, r.text).toBe(false);
    expect(r.data.confirmedAt).toBeNull();
    expect(await confirmedAt('expenses', ex.id)).toBeNull();
  });

  it('a trip changed by the AI through the service', async () => {
    const { cookie, companyId, userId } = await setup();
    const trip = (await (await api('/api/trips', post({ tripDate: '2026-06-01', kmTenths: 100 }, cookie))).json()) as any;
    expect(await confirmedAt('trips', trip.id)).not.toBeNull();
    const { updateTrip } = await import('../../src/worker/services/trips');
    const { companyDb } = await import('../../src/worker/tenant');
    const { loadCompany } = await import('../../src/worker/company');
    const res = await updateTrip(companyDb(env.DB, companyId), (await loadCompany(env.DB, companyId))!, trip.id, { note: 'x' }, { actor: 'ai', userId });
    expect(res.ok).toBe(true);
    expect(await confirmedAt('trips', trip.id)).toBeNull();
  });
});

describe('strict inputs', () => {
  it('create_document rejects any tax, taxRate or total field', async () => {
    const { p, client } = await setup();
    const base = { kind: 'invoice', clientId: client.id, issueDate: '2026-06-01', lines: [line()] };
    for (const k of ['tax', 'taxRate', 'total', 'taxCents', 'totalCents', 'subtotal']) {
      const r = await tool(p, 'create_document', { ...base, [k]: '15.00' });
      expect(r.isError, k).toBe(true);
      expect(r.data, k).toMatchObject({ error: 'unknown_field', field: k });
    }
    for (const k of ['tax', 'total', 'unitCents', 'qtyHundredths']) {
      const r = await tool(p, 'create_document', { ...base, lines: [{ ...line(), [k]: '1' }] });
      expect(r.data, k).toMatchObject({ error: 'unknown_field', field: `lines[0].${k}` });
    }
    expect(await env.DB.prepare(`SELECT COUNT(*) AS n FROM documents`).first('n')).toBe(0);
  });

  it('money fields refuse JSON numbers and cents', async () => {
    const { p, client } = await setup();
    const r = await tool(p, 'create_document', { kind: 'invoice', clientId: client.id, issueDate: '2026-06-01', lines: [{ description: 'x', quantity: '1', unitPrice: 100 }] });
    expect(r.data).toMatchObject({ error: 'bad_amount', field: 'lines[0].unitPrice' });
    expect((await tool(p, 'create_expense', expense({ amount: 5650 }))).data).toMatchObject({ error: 'bad_amount', field: 'amount' });
    expect((await tool(p, 'create_expense', expense({ amount: '$56.50' }))).data).toMatchObject({ error: 'bad_amount', field: 'amount' });
    expect((await tool(p, 'create_expense', expense({ totalCents: 5650 }))).data).toMatchObject({ error: 'unknown_field', field: 'totalCents' });
    expect((await tool(p, 'create_document', { kind: 'invoice', clientId: client.id, issueDate: '2026-06-01', lines: [{ description: 'x', quantity: 2, unitPrice: '1' }] })).data)
      .toMatchObject({ error: 'bad_amount', field: 'lines[0].quantity' });
  });

  it('create_contact rejects a sin field and any *Cents field anywhere', async () => {
    const { p } = await setup();
    expect((await tool(p, 'create_contact', { name: 'Bo', sin: '123456789' })).data).toMatchObject({ error: 'unknown_field', field: 'sin' });
    expect((await tool(p, 'record_payment', { invoiceId: 'x', amountCents: 5, paidDate: '2026-06-01', method: 'cash' })).data)
      .toMatchObject({ error: 'unknown_field', field: 'amountCents' });
  });

  it('missing or malformed fields are invalid_input with the field', async () => {
    const { p } = await setup();
    expect((await tool(p, 'create_job', {})).data).toMatchObject({ error: 'invalid_input', field: 'name' });
    expect((await tool(p, 'get_hst_summary', { from: 'today', to: '2026-01-01' })).data).toMatchObject({ error: 'invalid_input', field: 'from' });
    expect((await tool(p, 'list_contacts', 'nope')).data).toMatchObject({ error: 'invalid_input' });
    expect((await tool(p, 'no_such_tool')).data).toMatchObject({ error: 'unknown_tool' });
  });

  it('a service error keeps its code and gets a plain sentence', async () => {
    const { p } = await setup();
    const r = await tool(p, 'create_contact', { name: 'Far Away', country: 'US' });
    expect(r.data.error).toBe('foreign_client_unsupported');
    expect(r.text).toMatch(/^foreign_client_unsupported: .*outside Canada/);
  });
});

describe('money in tool results', () => {
  it('is always a two-decimal dollar string, and cents never appear', async () => {
    const { p, client } = await setup();
    const doc = await sentInvoice(p, client.id);
    await tool(p, 'record_payment', { invoiceId: doc.id, amount: '10', paidDate: '2026-06-02', method: 'cash' });
    const results = [
      (await tool(p, 'get_document', { documentId: doc.id })).data,
      (await tool(p, 'list_documents')).data,
      (await tool(p, 'create_expense', expense())).data,
      (await tool(p, 'list_expenses')).data,
      (await tool(p, 'get_overview')).data,
    ];
    const money = /^-?\d+\.\d{2}$/;
    const walk = (v: unknown, path: string) => {
      if (Array.isArray(v)) v.forEach((x, i) => walk(x, `${path}[${i}]`));
      else if (v && typeof v === 'object') {
        for (const [k, x] of Object.entries(v)) {
          expect(k, path).not.toMatch(/Cents$|Hundredths$|Tenths$|Bp$/);
          if (['subtotal', 'tax', 'total', 'paid', 'balance', 'amount', 'unitPrice', 'taxPaid', 'itc', 'owedToYou'].includes(k)) {
            expect(x, `${path}.${k}`).toMatch(money);
          }
          walk(x, `${path}.${k}`);
        }
      }
    };
    results.forEach((r, i) => walk(r, `#${i}`));
    expect(results[0]).toMatchObject({ total: '115.00', paid: '10.00', balance: '105.00' });
  });
});

describe('isolation', () => {
  it('a tool cannot see or touch another company', async () => {
    const a = await setup();
    const b = await setup();
    const bDoc = await sentInvoice(b.p, b.client.id);
    const bQuote = (await tool(b.p, 'create_document', { kind: 'quote', clientId: b.client.id, issueDate: '2026-06-01', lines: [line()] })).data;
    const bJob = (await tool(b.p, 'create_job', { name: 'B job', clientId: b.client.id })).data;
    const bExp = (await tool(b.p, 'create_expense', expense())).data;
    const bDep = (await tool(b.p, 'create_deposit', { clientId: b.client.id, amount: '5.00', receivedDate: '2026-06-01', method: 'cash' })).data;

    const calls: [string, Record<string, unknown>][] = [
      ['get_document', { documentId: bDoc.id }],
      ['update_document', { documentId: bQuote.id, notes: 'x' }],
      ['send_document', { documentId: bQuote.id }],
      ['convert_quote', { quoteId: bQuote.id }],
      ['record_payment', { invoiceId: bDoc.id, amount: '1.00', paidDate: '2026-06-02', method: 'cash' }],
      ['update_job', { jobId: bJob.id, name: 'mine' }],
      ['update_expense', { expenseId: bExp.id, sellerName: 'mine' }],
      ['get_receipt_upload_link', { expenseId: bExp.id }],
      ['apply_deposit', { depositId: bDep.id, invoiceId: bDoc.id }],
    ];
    for (const [name, args] of calls) {
      const r = await tool(a.p, name, args);
      expect(r.isError, name).toBe(true);
      expect(r.data.error, name).toBe('not_found');
    }
    // Ids that a write only refers to are refused as invalid for this company.
    const refs: [string, Record<string, unknown>][] = [
      ['create_document', { kind: 'invoice', clientId: b.client.id, issueDate: '2026-06-01', lines: [line()] }],
      ['create_job', { name: 'x', clientId: b.client.id }],
      ['create_expense', expense({ jobId: bJob.id })],
      ['create_deposit', { clientId: b.client.id, amount: '1.00', receivedDate: '2026-06-01', method: 'cash' }],
      ['create_trip', { tripDate: '2026-06-01', km: '1', jobId: bJob.id }],
    ];
    for (const [name, args] of refs) {
      const r = await tool(a.p, name, args);
      expect(r.isError, name).toBe(true);
      expect(['invalid_input', 'invalid'], name).toContain(r.data.error);
    }
    expect((await tool(a.p, 'get_history', { entity: 'document', recordId: bDoc.id })).data).toEqual([]);
    expect((await tool(a.p, 'list_documents')).data).toEqual([]);
    expect((await tool(a.p, 'search', { query: 'Ann' })).data.map((x: any) => x.id)).toEqual([a.client.id]);
    // B's records are untouched.
    expect((await tool(b.p, 'get_document', { documentId: bDoc.id })).data.paid).toBe('0.00');
  });

  it("another company's ids inside a write to one's own record are refused and change nothing", async () => {
    const a = await setup();
    const b = await setup();
    const bSub = (await tool(b.p, 'create_contact', { name: 'B Sub', type: 'sub' })).data;
    const bJob = (await tool(b.p, 'create_job', { name: 'B job', clientId: b.client.id })).data;
    const bDoc = await sentInvoice(b.p, b.client.id);
    const aJob = (await tool(a.p, 'create_job', { name: 'A job', clientId: a.client.id })).data;
    const aDoc = await invoice(a.p, a.client.id);
    const aExp = (await tool(a.p, 'create_expense', expense())).data;
    const aDep = (await tool(a.p, 'create_deposit', { clientId: a.client.id, amount: '5.00', receivedDate: '2026-06-01', method: 'cash' })).data;
    const snap = async () =>
      JSON.stringify(
        await Promise.all([
          env.DB.prepare(`SELECT * FROM jobs WHERE id = ?1`).bind(aJob.id).first(),
          env.DB.prepare(`SELECT * FROM documents WHERE id = ?1`).bind(aDoc.id).first(),
          env.DB.prepare(`SELECT * FROM expenses WHERE id = ?1`).bind(aExp.id).first(),
          env.DB.prepare(`SELECT * FROM deposits WHERE id = ?1`).bind(aDep.id).first(),
          env.DB.prepare(`SELECT * FROM documents WHERE id = ?1`).bind(bDoc.id).first(),
          env.DB.prepare(`SELECT COUNT(*) AS n FROM payments`).first(),
          env.DB.prepare(`SELECT COUNT(*) AS n FROM expenses`).first(),
        ]),
      );
    const before = await snap();
    const calls: [string, Record<string, unknown>][] = [
      ['create_expense', expense({ paidToContactId: bSub.id, confirmDuplicate: true })],
      ['update_expense', { expenseId: aExp.id, paidToContactId: bSub.id }],
      ['update_job', { jobId: aJob.id, clientId: b.client.id }],
      ['update_document', { documentId: aDoc.id, clientId: b.client.id }],
      ['update_document', { documentId: aDoc.id, jobId: bJob.id }],
      ['apply_deposit', { depositId: aDep.id, invoiceId: bDoc.id }],
    ];
    for (const [name, args] of calls) {
      const r = await tool(a.p, name, args);
      expect(r.isError, name).toBe(true);
      expect(['not_found', 'invalid_input', 'invalid'], `${name} ${r.text}`).toContain(r.data.error);
    }
    expect(await snap()).toBe(before);
  });

  it('props naming a company the user does not belong to fail with unauthorized', async () => {
    const a = await setup();
    const b = await setup();
    const r = await tool({ userId: a.userId, companyId: b.companyId }, 'list_contacts');
    expect(r.data).toMatchObject({ error: 'unauthorized' });
  });

  it('a deleted account stops working', async () => {
    const a = await setup();
    await env.DB.prepare(`DELETE FROM sessions WHERE user_id = ?1`).bind(a.userId).run();
    await env.DB.prepare(`DELETE FROM users WHERE id = ?1`).bind(a.userId).run();
    expect((await tool(a.p, 'list_contacts')).data).toMatchObject({ error: 'unauthorized' });
  });
});

describe('write limit', () => {
  it('tool writes share the per-company count with the API; over it is slow_down; reads still work', async () => {
    await setSetting(env.DB, 'write_limit_per_hour', '3');
    const a = await setup(); // create_contact: 1
    expect((await api('/api/contacts', post({ name: 'Two' }, a.cookie))).status).toBe(201); // 2
    expect((await tool(a.p, 'create_job', { name: 'x', clientId: a.client.id })).isError).toBe(false); // 3
    const r = await tool(a.p, 'create_job', { name: 'y', clientId: a.client.id });
    expect(r.data).toMatchObject({ error: 'slow_down' });
    expect((await tool(a.p, 'list_jobs')).data).toHaveLength(1);
    expect((await api('/api/contacts', post({ name: 'Three' }, a.cookie))).status).toBe(429);
  });
});

describe('get_receipt_upload_link', () => {
  it('returns a link on the request host, or on app_url when set', async () => {
    const { p } = await setup();
    const e = (await tool(p, 'create_expense', expense())).data;
    const r = await tool(p, 'get_receipt_upload_link', { expenseId: e.id });
    expect(r.data.url).toMatch(/^https:\/\/x\/u\/[A-Za-z0-9_-]{32}$/);
    expect(r.data.expiresAt).toBeTruthy();
    await setSetting(env.DB, 'app_url', 'https://books.example.ca');
    expect((await tool(p, 'get_receipt_upload_link', { expenseId: e.id })).data.url).toMatch(/^https:\/\/books\.example\.ca\/u\//);
    const rows = await env.DB.prepare(`SELECT token_hash FROM upload_links`).all<any>();
    expect(rows.results).toHaveLength(2);
    const token = r.data.url.split('/u/')[1];
    expect(rows.results.some((x: any) => x.token_hash === token)).toBe(false);
  });

  it('refuses a removed expense', async () => {
    const { p, cookie } = await setup();
    const e = (await tool(p, 'create_expense', expense())).data;
    await api(`/api/expenses/${e.id}`, { method: 'DELETE', headers: { cookie } });
    const r = await tool(p, 'get_receipt_upload_link', { expenseId: e.id });
    expect(r.data.error).toBe('removed');
  });
});
