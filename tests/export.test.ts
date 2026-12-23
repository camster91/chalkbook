import { env } from 'cloudflare:workers';
import { strFromU8, unzipSync } from 'fflate';
import { beforeEach, describe, expect, it } from 'vitest';
import { APP_NAME } from '../src/shared/brand';
import { loadCompany } from '../src/worker/company';
import { buildFullDownload, buildPack, FULL_TABLES } from '../src/worker/export/pack';
import { dollars } from '../src/worker/export/csv';
import { streamToBytes } from '../src/worker/export/zip';
import { setSetting } from '../src/worker/settings';
import { companyDb, COMPANY_TABLES as TENANT_TABLES } from '../src/worker/tenant';
import { api, get, post, resetAuthState, signUp } from './helpers';
import { act, del, j, newClient, newDoc, sentInvoice, type Json } from './doc-helpers';

beforeEach(resetAuthState);

const SLUG = APP_NAME.toLowerCase();
const NOTICE = `Check these numbers before you file. ${APP_NAME} is a tool, not a licensed accountant.`;
const PNG = new Uint8Array([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a, 1, 2, 3, 4]);
const JPEG = new Uint8Array([0xff, 0xd8, 0xff, 0xe0, 9, 8, 7]);
const PACK_FILES = [
  'invoices.csv', 'payments.csv', 'deposits.csv', 'expenses.csv', 'trips.csv', 'subcontractors.csv', 'hst-summary.csv', 'README.txt',
];

const expense = async (cookie: string, b: Json = {}) =>
  j(await api('/api/expenses', post({ expenseDate: '2026-06-05', category: 'materials', totalCents: 5650, taxPaidCents: 650, ...b }, cookie)));
const trip = async (cookie: string, b: Json = {}) => j(await api('/api/trips', post({ tripDate: '2026-06-05', kmTenths: 1255, ...b }, cookie)));
const putReceipt = (cookie: string, id: string, data: Uint8Array<ArrayBuffer>) =>
  api(`/api/expenses/${id}/receipt`, { method: 'PUT', headers: { cookie, 'content-type': 'image/png' }, body: data });

async function unzipRes(res: Response) {
  return unzipSync(new Uint8Array(await res.arrayBuffer()));
}
const text = (files: Record<string, Uint8Array>, name: string) => strFromU8(files[name]);
const lines = (s: string) => s.split('\n').filter((l) => l !== '');

// A company with one of everything inside June 2026 and a few things outside it.
async function seed() {
  const s = await signUp();
  const { cookie } = s;
  const client = await newClient(cookie);
  const inv = await sentInvoice(cookie, client.id, { issueDate: '2026-06-01' });
  await api(`/api/documents/${inv.id}/payments`, post({ amountCents: 5000, paidDate: '2026-06-10', method: 'cash' }, cookie));
  const draft = (await newDoc(cookie, client.id, { issueDate: '2026-06-02' })).body;
  const voided = await sentInvoice(cookie, client.id, { issueDate: '2026-06-03' });
  expect((await api(`/api/documents/${voided.id}/void`, act(cookie))).status).toBe(200);
  const outside = await sentInvoice(cookie, client.id, { issueDate: '2026-07-01' });
  const formula = await expense(cookie, { sellerName: '=HYPERLINK("x")' });
  expect((await putReceipt(cookie, formula.id, PNG)).status).toBe(200);
  const late = await expense(cookie, { expenseDate: '2026-07-02', sellerName: 'Late Lumber' });
  const removed = await expense(cookie, { sellerName: 'Gone Supply' });
  expect((await putReceipt(cookie, removed.id, JPEG)).status).toBe(200);
  await api(`/api/expenses/${removed.id}`, del(cookie));
  await trip(cookie, { note: 'Site visit, then supplier' });
  const dep = await j(await api('/api/deposits', post({ clientId: client.id, method: 'cash', receivedDate: '2026-06-04', amountCents: 2500 }, cookie)));
  return { ...s, client, inv, draft, voided, outside, formula, late, removed, dep };
}

const pack = (cookie: string, from = '2026-06-01', to = '2026-06-30') => api(`/api/export/pack?from=${from}&to=${to}`, get(cookie));

describe('money in CSV files', () => {
  it('writes integer cents as dollars with two decimals, without floats', () => {
    expect(dollars(11300)).toBe('113.00');
    expect(dollars(-5)).toBe('-0.05');
    expect(dollars(0)).toBe('0.00');
    expect(dollars(7)).toBe('0.07');
    expect(dollars(-11300)).toBe('-113.00');
    expect(dollars(123456789012)).toBe('1234567890.12');
  });
});

describe('bookkeeper pack', () => {
  it('is a zip stream with the eight fixed files, a dated name and no caching', async () => {
    const s = await seed();
    const res = await pack(s.cookie);
    expect(res.status).toBe(200);
    expect(res.headers.get('content-type')).toBe('application/zip');
    expect(res.headers.get('content-disposition')).toBe(`attachment; filename="${SLUG}-pack-2026-06-01-to-2026-06-30.zip"`);
    expect(res.headers.get('cache-control')).toBe('private, no-store');
    const files = await unzipRes(res);
    for (const f of PACK_FILES) expect(Object.keys(files)).toContain(f);
    expect(Object.keys(files).filter((f) => !f.startsWith('receipts/')).sort()).toEqual([...PACK_FILES].sort());

    const cdb = companyDb(env.DB, s.companyId);
    const stream = await buildPack(cdb, env, (await loadCompany(env.DB, s.companyId))!, '2026-06-01', '2026-06-30');
    expect(stream).toBeInstanceOf(ReadableStream);
    expect(Object.keys(unzipSync(await streamToBytes(stream)))).toContain('README.txt');
  });

  it('README holds the notice and names every file and every column', async () => {
    const s = await seed();
    const files = await unzipRes(await pack(s.cookie));
    const readme = text(files, 'README.txt');
    expect(readme).toContain(NOTICE);
    for (const f of PACK_FILES.filter((f) => f !== 'README.txt')) {
      expect(readme).toContain(f);
      for (const col of lines(text(files, f))[0].split(',')) expect(readme).toContain(`${col}:`);
    }
    expect(readme).toContain('receipts/');
  });

  it('invoices.csv: exact header, the $113.00 invoice, drafts and voids with their status, nothing outside the range', async () => {
    const s = await seed();
    const files = await unzipRes(await pack(s.cookie));
    const rows = lines(text(files, 'invoices.csv'));
    expect(rows[0]).toBe('number,issue_date,client,job,status,subtotal,tax_label,tax_rate,tax,total');
    expect(rows).toHaveLength(4);
    const sent = rows.find((r) => r.startsWith(`"${s.inv.number}"`))!;
    expect(sent).toBe(`"${s.inv.number}","2026-06-01","Ann Client","","partial",100.00,"HST",13.00,13.00,113.00`);
    expect(rows.some((r) => r.includes(`"${s.draft.number}"`) && r.includes('"draft"'))).toBe(true);
    expect(rows.some((r) => r.includes(`"${s.voided.number}"`) && r.includes('"void"'))).toBe(true);
    expect(rows.some((r) => r.includes(`"${s.outside.number}"`))).toBe(false);
  });

  it('expenses.csv: a formula-looking seller starts with a quote mark; removed and out-of-range expenses are absent', async () => {
    const s = await seed();
    const files = await unzipRes(await pack(s.cookie));
    const csv = text(files, 'expenses.csv');
    expect(csv).toContain(`"'=HYPERLINK(""x"")"`);
    expect(csv).not.toContain('Late Lumber');
    expect(csv).not.toContain('Gone Supply');
    expect(lines(csv)).toHaveLength(2);
    expect(csv).toContain(`"receipts/${s.formula.id}.png"`);
    expect(csv).toMatch(/,56\.50,6\.50,6\.50,/);
  });

  it('a receipt is under receipts/ with its own bytes; the removed expense receipt is not', async () => {
    const s = await seed();
    const files = await unzipRes(await pack(s.cookie));
    expect(files[`receipts/${s.formula.id}.png`]).toEqual(PNG);
    expect(Object.keys(files).filter((f) => f.startsWith('receipts/'))).toEqual([`receipts/${s.formula.id}.png`]);
  });

  it('trips.csv has a value column at CRA per-km rates that adds up to the yearly total, earlier trips in the year included', async () => {
    const { cookie } = await signUp();
    const { mileageValueCents } = await import('../src/worker/tax/mileage');
    await trip(cookie, { tripDate: '2026-01-10', kmTenths: 49_000 }); // 4,900 km, before the period
    await trip(cookie, { tripDate: '2026-06-05', kmTenths: 2_000 }); // 200 km across the 5,000 km step
    const files = await unzipRes(await pack(cookie, '2026-06-01', '2026-06-30'));
    const rows = lines(text(files, 'trips.csv'));
    expect(rows[0]).toContain('value');
    const want = mileageValueCents(51_000, 2026, 'ON') - mileageValueCents(49_000, 2026, 'ON');
    expect(rows[1]).toContain(dollars(want));
  });

  it('trips, payments and deposits: in range only, text with a comma is quoted', async () => {
    const s = await seed();
    const files = await unzipRes(await pack(s.cookie));
    expect(text(files, 'trips.csv')).toContain('"Site visit, then supplier"');
    expect(text(files, 'trips.csv')).toContain(',125.5,');
    const pay = lines(text(files, 'payments.csv'));
    expect(pay).toHaveLength(2);
    expect(pay[1]).toContain('50.00');
    expect(pay[1]).toContain('"2026-06-10"');
    const dep = lines(text(files, 'deposits.csv'));
    expect(dep).toHaveLength(2);
    expect(dep[1]).toContain('25.00');
    const july = await unzipRes(await pack(s.cookie, '2026-07-01', '2026-07-31'));
    expect(lines(text(july, 'payments.csv'))).toHaveLength(1);
    expect(lines(text(july, 'deposits.csv'))).toHaveLength(1);
    expect(lines(text(july, 'trips.csv'))).toHaveLength(1);
    expect(text(july, 'expenses.csv')).toContain('Late Lumber');
  });

  it('hst-summary.csv is the HST summary for the range; a negative net is written as -x.xx', async () => {
    const s = await seed();
    const rows = lines(text(await unzipRes(await pack(s.cookie)), 'hst-summary.csv'));
    expect(rows[0]).toBe(
      'from,to,sales,tax_collected,tax_claimed_back,net_tax,unconfirmed_entries,supported,reason,message,before_books_start',
    );
    // Sales: the $100 partial invoice only (draft and void do not count). Tax claimed back: $6.50.
    // The test company's books start today, so June is before the books began.
    expect(rows[1]).toBe('"2026-06-01","2026-06-30",100.00,13.00,6.50,6.50,0,"yes","","","yes"');
    await expense(s.cookie, { expenseDate: '2026-08-01', totalCents: 11300, taxPaidCents: 1300 });
    const aug = lines(text(await unzipRes(await pack(s.cookie, '2026-08-01', '2026-08-31')), 'hst-summary.csv'));
    expect(aug[1]).toContain(',0.00,0.00,13.00,-13.00,');
  });

  it('hst-summary.csv gives the reason and message when the method is not supported', async () => {
    const s = await signUp();
    await env.DB.prepare(`UPDATE companies SET uses_quick_method = 1 WHERE id = ?1`).bind(s.companyId).run();
    const rows = lines(text(await unzipRes(await pack(s.cookie)), 'hst-summary.csv'));
    expect(rows[1]).toContain('"no","quick_method"');
    expect(rows[1]).toContain(`${APP_NAME} does not support the Quick Method yet.`);
  });

  it('subcontractors.csv has a row per year the range touches', async () => {
    const s = await signUp();
    const sub = await newClient(s.cookie, { name: 'Sam Sub', type: 'sub' });
    await expense(s.cookie, { expenseDate: '2025-12-20', category: 'subcontractors', paidToContactId: sub.id, totalCents: 113000, taxPaidCents: 13000 });
    await expense(s.cookie, { expenseDate: '2026-01-05', category: 'subcontractors', paidToContactId: sub.id, totalCents: 22600, taxPaidCents: 2600 });
    const rows = lines(text(await unzipRes(await pack(s.cookie, '2025-12-01', '2026-01-31')), 'subcontractors.csv'));
    expect(rows[0]).toBe('year,name,total_ex_tax,total_incl_tax,needs_t5018_slip');
    expect(rows.slice(1)).toEqual(['2025,"Sam Sub",1000.00,1130.00,"yes"', '2026,"Sam Sub",200.00,226.00,"no"']);
  });

  it('never includes another company’s records', async () => {
    const other = await signUp();
    const oc = await newClient(other.cookie, { name: 'Other Client Zed' });
    await sentInvoice(other.cookie, oc.id, { issueDate: '2026-06-01' });
    const oe = await expense(other.cookie, { sellerName: 'Other Seller Zed' });
    await putReceipt(other.cookie, oe.id, PNG);
    const s = await seed();
    const files = await unzipRes(await pack(s.cookie));
    for (const [name, data] of Object.entries(files)) {
      expect(name).not.toContain(oe.id);
      if (!name.startsWith('receipts/')) expect(strFromU8(data)).not.toContain('Zed');
    }
  });

  it('a bad range is 422, signed out is 401', async () => {
    const s = await signUp();
    expect((await pack(s.cookie, '2026-06-30', '2026-06-01')).status).toBe(422);
    expect((await api('/api/export/pack?from=x&to=2026-01-01', get(s.cookie))).status).toBe(422);
    expect((await api('/api/export/pack?from=2026-01-01&to=2026-01-31')).status).toBe(401);
  });
});

describe('full download', () => {
  const FULL = [
    'company.csv', 'contacts.csv', 'jobs.csv', 'documents.csv', 'document_lines.csv', 'payments.csv', 'deposits.csv', 'expenses.csv',
    'trips.csv', 'audit_log.csv', 'backup_log.csv', 'README.txt',
  ];

  it('has every company table, every receipt (removed ones too) and the logo; no secrets, no other company', async () => {
    const other = await signUp();
    const oc = await newClient(other.cookie, { name: 'Other Client Zed' });
    await sentInvoice(other.cookie, oc.id);
    const s = await seed();
    await env.DB.prepare(`INSERT INTO backup_log (id, company_id, sent_at, bytes, ok) VALUES ('b1', ?1, '2026-06-01T13:00:00Z', 10, 1)`).bind(s.companyId).run();
    expect((await api('/api/company/logo', { method: 'PUT', headers: { cookie: s.cookie }, body: PNG })).status).toBe(200);

    const res = await api('/api/export/all', get(s.cookie));
    expect(res.status).toBe(200);
    expect(res.headers.get('content-type')).toBe('application/zip');
    expect(res.headers.get('content-disposition')).toMatch(new RegExp(`^attachment; filename="${SLUG}-records-\\d{4}-\\d{2}-\\d{2}\\.zip"$`));
    expect(res.headers.get('cache-control')).toBe('private, no-store');
    const files = await unzipRes(res);
    const names = Object.keys(files);
    expect(names.filter((n) => !n.startsWith('receipts/') && !n.startsWith('logo')).sort()).toEqual([...FULL].sort());
    expect(files[`receipts/${s.formula.id}.png`]).toEqual(PNG);
    expect(files[`receipts/${s.removed.id}.jpg`]).toEqual(JPEG);
    expect(files['logo.png']).toEqual(PNG);

    const all = names.filter((n) => n.endsWith('.csv') || n.endsWith('.txt')).map((n) => strFromU8(files[n])).join('\n');
    expect(all).not.toContain('Zed');
    expect(all).not.toContain(other.companyId);
    expect(text(files, 'documents.csv')).not.toContain('public_token');
    expect(all).not.toMatch(/token_hash|cb_session/);
    expect(text(files, 'audit_log.csv').split('\n')[0]).toContain('entity_id');
    expect(text(files, 'deposits.csv')).toContain(s.dep.id);
    expect(text(files, 'backup_log.csv')).toContain('"b1"');
    expect(text(files, 'company.csv')).toContain(s.companyId);
    expect(text(files, 'expenses.csv')).toContain(s.removed.id);
  });

  it('lists every column of each table except the ones it leaves out on purpose', async () => {
    for (const t of FULL_TABLES) {
      const info = await env.DB.prepare(`SELECT name FROM pragma_table_info(?1)`).bind(t.table).all<{ name: string }>();
      const cols = info.results.map((r) => r.name).filter((n) => !(t.omit ?? []).includes(n));
      expect([...t.columns].sort(), t.table).toEqual(cols.sort());
    }
  });

  it('buildFullDownload returns a stream', async () => {
    const s = await signUp();
    const stream = await buildFullDownload(companyDb(env.DB, s.companyId), env, (await loadCompany(env.DB, s.companyId))!);
    expect(stream).toBeInstanceOf(ReadableStream);
    expect(Object.keys(unzipSync(await streamToBytes(stream)))).toContain('company.csv');
  });
});

describe('delete account', () => {
  const remove = (cookie: string, confirmName: unknown) => api('/api/account', post({ confirmName }, cookie, 'DELETE'));
  let COMPANY_TABLES: string[] = [];
  // Every table in the schema with a company_id column, so a new table cannot be missed.
  beforeEach(async () => {
    const r = await env.DB.prepare(
      `SELECT m.name AS name FROM sqlite_master m WHERE m.type = 'table'
         AND EXISTS (SELECT 1 FROM pragma_table_info(m.name) p WHERE p.name = 'company_id') ORDER BY m.name`,
    ).all<{ name: string }>();
    COMPANY_TABLES = r.results.map((x) => x.name);
  });

  it('the erase list covers every table with a company_id column', () => {
    expect([...TENANT_TABLES].sort()).toEqual(COMPANY_TABLES.filter((t) => t !== 'users').sort());
  });
  const count = async (table: string, companyId: string) =>
    (await env.DB.prepare(`SELECT COUNT(*) AS n FROM ${table} WHERE company_id = ?1`).bind(companyId).first<{ n: number }>())!.n;
  const r2Keys = async (prefix: string) => (await env.RECEIPTS.list({ prefix })).objects.map((o) => o.key);

  it('the only admin cannot delete while other users exist (409 last_admin); alone, they can', async () => {
    const admin = await signUp({ isAdmin: true });
    const other = await signUp();
    const res = await remove(admin.cookie, 'Test Co');
    expect(res.status).toBe(409);
    expect(await j(res)).toEqual({ error: 'last_admin' });
    expect((await api('/api/company', get(admin.cookie))).status).toBe(200);
    // The other (non-admin) user can delete their own account.
    expect((await remove(other.cookie, 'Test Co')).status).toBe(200);
    // Now the admin is the only user at all, so they can leave.
    expect((await remove(admin.cookie, 'Test Co')).status).toBe(200);
    expect(await env.DB.prepare(`SELECT COUNT(*) AS n FROM users`).first('n')).toBe(0);
  });

  it('the app reviewers\' sample account does not stop the only admin deleting, and stays', async () => {
    const admin = await signUp({ isAdmin: true, email: 'boss@example.test' });
    const { link } = (await (await api('/api/admin/review-link', post({}, admin.cookie))).json()) as { link: { url: string } };
    expect(link.url).toBeTruthy();
    const sample = await env.DB.prepare(`SELECT company_id FROM users WHERE email = 'reviewer@review.invalid'`).first<{ company_id: string }>();
    expect(sample?.company_id).toBeTruthy();
    expect((await remove(admin.cookie, 'Test Co')).status).toBe(200);
    expect(await env.DB.prepare(`SELECT COUNT(*) AS n FROM users WHERE email = 'boss@example.test'`).first('n')).toBe(0);
    // The sample account and its business are left as they were.
    expect(await env.DB.prepare(`SELECT COUNT(*) AS n FROM users WHERE email = 'reviewer@review.invalid'`).first('n')).toBe(1);
    expect(await count('contacts', sample!.company_id)).toBeGreaterThan(0);
  });

  it('an admin with another admin can delete', async () => {
    const a = await signUp({ isAdmin: true });
    await signUp({ isAdmin: true });
    expect((await remove(a.cookie, 'Test Co')).status).toBe(200);
  });

  it('case, spaces and punctuation in the typed name do not matter', async () => {
    const s = await seed();
    expect((await remove(s.cookie, 'test co.')).status).toBe(200);
  });

  it('a wrong or missing name is 422 and nothing is deleted', async () => {
    const s = await seed();
    expect((await remove(s.cookie, 'Test')).status).toBe(422);
    expect((await remove(s.cookie, '...')).status).toBe(422);
    expect((await remove(s.cookie, undefined)).status).toBe(422);
    expect(await j(await remove(s.cookie, 'Nope'))).toEqual({ error: 'invalid_input', field: 'confirmName' });
    expect(await count('expenses', s.companyId)).toBeGreaterThan(0);
    expect((await api('/api/company', get(s.cookie))).status).toBe(200);
  });

  it('the right name erases this company only: rows, user, sessions, tokens, counters and files', async () => {
    const other = await seed();
    await api('/api/company/logo', { method: 'PUT', headers: { cookie: other.cookie }, body: PNG });
    const s = await seed();
    await api('/api/company/logo', { method: 'PUT', headers: { cookie: s.cookie }, body: PNG });
    const email = (await env.DB.prepare(`SELECT email FROM users WHERE id = ?1`).bind(s.userId).first<{ email: string }>())!.email;
    await env.DB.prepare(`INSERT INTO login_tokens (token_hash, email, expires_at) VALUES ('h1', ?1, '2099-01-01')`).bind(email).run();
    await env.DB.prepare(`INSERT INTO upload_links (token_hash, company_id, expense_id, expires_at) VALUES ('u1', ?1, 'e', '2099-01-01')`).bind(s.companyId).run();
    await env.DB.prepare(`INSERT INTO backup_log (id, company_id, sent_at, bytes, ok) VALUES ('b1', ?1, 'x', 1, 1)`).bind(s.companyId).run();
    await setSetting(env.DB, 'support_email', 'help@example.test');
    expect(await r2Keys(`receipts/${s.companyId}/`)).toHaveLength(2);

    const otherBefore: Record<string, number> = {};
    for (const t of COMPANY_TABLES) otherBefore[t] = await count(t, other.companyId);

    const res = await remove(s.cookie, 'Test Co');
    expect(res.status).toBe(200);
    expect(res.headers.get('set-cookie')).toMatch(/cb_session=;/);

    for (const t of COMPANY_TABLES) expect(await count(t, s.companyId), t).toBe(0);
    expect(await env.DB.prepare(`SELECT 1 FROM companies WHERE id = ?1`).bind(s.companyId).first()).toBeNull();
    expect(await env.DB.prepare(`SELECT 1 FROM users WHERE id = ?1`).bind(s.userId).first()).toBeNull();
    expect(await env.DB.prepare(`SELECT 1 FROM sessions WHERE user_id = ?1`).bind(s.userId).first()).toBeNull();
    expect(await env.DB.prepare(`SELECT 1 FROM login_tokens WHERE email = ?1`).bind(email).first()).toBeNull();
    expect(await env.DB.prepare(`SELECT 1 FROM rate_limits WHERE key = ?1`).bind(`writes:${s.companyId}`).first()).toBeNull();
    expect(await r2Keys(`receipts/${s.companyId}/`)).toEqual([]);
    expect(await env.RECEIPTS.head(`logos/${s.companyId}`)).toBeNull();
    expect((await api('/api/company', get(s.cookie))).status).toBe(401);

    for (const t of COMPANY_TABLES) expect(await count(t, other.companyId), t).toBe(otherBefore[t]);
    expect(await r2Keys(`receipts/${other.companyId}/`)).toHaveLength(2);
    expect(await env.RECEIPTS.head(`logos/${other.companyId}`)).not.toBeNull();
    expect((await api('/api/company', get(other.cookie))).status).toBe(200);
    expect(await env.DB.prepare(`SELECT value FROM settings WHERE key = 'support_email'`).first('value')).toBe('help@example.test');
  });

  it('a removed expense receipt and many receipts are all erased', async () => {
    const s = await signUp();
    for (let i = 0; i < 5; i++) await env.RECEIPTS.put(`receipts/${s.companyId}/extra-${i}`, PNG);
    expect((await remove(s.cookie, 'Test Co')).status).toBe(200);
    expect(await r2Keys(`receipts/${s.companyId}/`)).toEqual([]);
  });
});

describe('record history', () => {
  const history = (cookie: string, qs: string) => api(`/api/history${qs}`, get(cookie));

  it('returns one record’s audit rows, newest first, for this company only', async () => {
    const s = await signUp();
    const e = await expense(s.cookie);
    await api(`/api/expenses/${e.id}`, post({ totalCents: 6000 }, s.cookie, 'PATCH'));
    await api(`/api/expenses/${e.id}`, del(s.cookie));
    const res = await history(s.cookie, `?entity=expense&id=${e.id}`);
    expect(res.status).toBe(200);
    const rows = (await res.json()) as Json[];
    expect(rows.map((r) => r.action)).toEqual(['delete', 'update', 'create']);
    expect(rows[1]).toMatchObject({ actor: 'user', entity: 'expense', entityId: e.id, before: { totalCents: 5650 }, after: { totalCents: 6000 } });
    const other = await signUp();
    expect(await j(await history(other.cookie, `?entity=expense&id=${e.id}`))).toEqual([]);
  });

  it('an unknown entity or a missing id is 422', async () => {
    const s = await signUp();
    expect((await history(s.cookie, '?entity=sessions&id=x')).status).toBe(422);
    expect((await history(s.cookie, '?entity=expense')).status).toBe(422);
    expect((await history(s.cookie, '')).status).toBe(422);
  });
});
