import { env } from 'cloudflare:workers';
import { beforeEach, describe, expect, it } from 'vitest';
import { loadCompany } from '../src/worker/company';
import { attachReceipt, createExpense } from '../src/worker/services/expenses';
import { companyDb } from '../src/worker/tenant';
import { api, get, post, resetAuthState, signUp } from './helpers';
import { act, auditRows, del, j, newClient, newDoc, newJob, patch, type Json } from './doc-helpers';

beforeEach(resetAuthState);

const PNG = new Uint8Array([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a, 0, 0, 0, 0]);
const JPEG = new Uint8Array([0xff, 0xd8, 0xff, 0xe0, 0, 0x10, 0x4a, 0x46]);
const WEBP = new Uint8Array([0x52, 0x49, 0x46, 0x46, 1, 0, 0, 0, 0x57, 0x45, 0x42, 0x50, 0x56, 0x50]);
const image = (n: number, head = PNG) => {
  const b = new Uint8Array(n);
  b.set(head);
  return b;
};

const body = (b: Json = {}) => ({ expenseDate: '2026-06-01', category: 'materials', totalCents: 5000, taxPaidCents: 0, ...b });
async function newExpense(cookie: string, b: Json = {}) {
  const res = await api('/api/expenses', post(body(b), cookie));
  return { res, body: await j(res) };
}
const putReceipt = (cookie: string, id: string, data: BodyInit, type = 'image/png') =>
  api(`/api/expenses/${id}/receipt`, { method: 'PUT', headers: { cookie, 'content-type': type }, body: data });
const list = async (cookie: string, qs = '') => (await j(await api(`/api/expenses${qs}`, get(cookie)))) as unknown as Json[];

async function svc(companyId: string) {
  return { cdb: companyDb(env.DB, companyId), company: (await loadCompany(env.DB, companyId))! };
}

describe('creating an expense', () => {
  it('works out tax claimed back: half on meals, rounded up', async () => {
    const { cookie } = await signUp();
    const { res, body: e } = await newExpense(cookie, { category: 'meals', totalCents: 11301, taxPaidCents: 1301 });
    expect(res.status).toBe(201);
    expect(e).toMatchObject({ itcCents: 651, category: 'meals', taxPaidCents: 1301, enteredBy: 'user', removedAt: null, hasReceipt: false, paidPersonally: false });
    expect(e.confirmedAt).toBeTruthy();
    expect((await newExpense(cookie, { totalCents: 11300, taxPaidCents: 1300, sellerGstNumber: '123456789RT0001' })).body.itcCents).toBe(1300);
  });

  it('a company that is not registered claims nothing back', async () => {
    const { cookie } = await signUp({ gstRegistered: false });
    expect((await newExpense(cookie, { totalCents: 11300, taxPaidCents: 1300 })).body.itcCents).toBe(0);
  });

  it('claims nothing back on an expense dated before the registration date, and all of it from that date on', async () => {
    const { cookie } = await signUp({ gstRegisteredFrom: '2026-03-01' });
    expect((await newExpense(cookie, { expenseDate: '2026-02-28', taxPaidCents: 500 })).body.itcCents).toBe(0);
    expect((await newExpense(cookie, { expenseDate: '2026-03-01', taxPaidCents: 500 })).body.itcCents).toBe(500);
    expect((await newExpense(cookie, { expenseDate: '2026-03-02', taxPaidCents: 500 })).body.itcCents).toBe(500);
  });

  it('flags $100 or more with tax and no seller GST number; a number clears it', async () => {
    const { cookie } = await signUp();
    expect((await newExpense(cookie, { totalCents: 10000, taxPaidCents: 1150 })).body.flags).toEqual(['needs_gst_number']);
    expect((await newExpense(cookie, { totalCents: 10000, taxPaidCents: 1150, sellerGstNumber: '123 456 789 RT0001' })).body.flags).toEqual([]);
    expect((await newExpense(cookie, { totalCents: 9999, taxPaidCents: 1150 })).body.flags).toEqual([]);
  });

  it('stores the seller GST number without spaces, and refuses a wrong shape', async () => {
    const { cookie } = await signUp();
    const ok = await newExpense(cookie, { sellerGstNumber: '123 456 789 RT0001' });
    expect(ok.body.sellerGstNumber).toBe('123456789RT0001');
    for (const bad of ['123456789', '123456789RT001', 'abcdefghiRT0001', '123456789RT00012', 5]) {
      const r = await newExpense(cookie, { sellerGstNumber: bad });
      expect(r.res.status, String(bad)).toBe(422);
      expect(r.body).toMatchObject({ error: 'invalid_input', field: 'sellerGstNumber' });
    }
  });

  it('refuses bad input with 422, never 500', async () => {
    const { cookie } = await signUp();
    const cases: [string, Json][] = [
      ['taxPaid over total', { totalCents: 1000, taxPaidCents: 1001 }],
      ['negative tax', { taxPaidCents: -1 }],
      ['fractional tax', { taxPaidCents: 1.5 }],
      ['unknown category', { category: 'snacks' }],
      ['no category', { category: undefined }],
      ['zero total', { totalCents: 0 }],
      ['negative total', { totalCents: -5 }],
      ['float total', { totalCents: 10.5 }],
      ['string total', { totalCents: '50' }],
      ['unsafe total', { totalCents: Number.MAX_SAFE_INTEGER + 2 }],
      ['impossible date', { expenseDate: '2026-02-30' }],
      ['old date', { expenseDate: '1999-12-31' }],
      ['no date', { expenseDate: undefined }],
      ['seller not text', { sellerName: 5 }],
      ['seller too long', { sellerName: 'x'.repeat(201) }],
      ['paidPersonally not boolean', { paidPersonally: 'yes' }],
      ['confirmDuplicate not boolean', { confirmDuplicate: 'yes' }],
    ];
    for (const [name, b] of cases) {
      const r = await newExpense(cookie, b);
      expect(r.res.status, name).toBe(422);
    }
    for (const raw of ['{nope', 'null', '[]', '"x"']) {
      const res = await api('/api/expenses', { method: 'POST', headers: { cookie, 'content-type': 'application/json' }, body: raw });
      expect(res.status, raw).toBe(422);
    }
    expect(await list(cookie)).toEqual([]);
  });

  it('writes one audit row with the actor', async () => {
    const { cookie, companyId, userId } = await signUp();
    const { body: e } = await newExpense(cookie);
    const rows = await auditRows(companyId, 'expense');
    expect(rows).toHaveLength(1);
    expect(rows[0]).toMatchObject({ action: 'create', entity_id: e.id, actor: 'user', user_id: userId });
  });

  it('rows created by the AI are unconfirmed and say so', async () => {
    const { companyId } = await signUp();
    const { cdb, company } = await svc(companyId);
    const res = await createExpense(cdb, company, body(), { actor: 'ai' });
    expect(res.ok).toBe(true);
    if (res.ok) expect(res.value).toMatchObject({ enteredBy: 'ai', confirmedAt: null });
    expect((await auditRows(companyId, 'expense'))[0]).toMatchObject({ actor: 'ai' });
  });
});

describe('links', () => {
  it('a job of the same company can be attached; unknown or another company\'s is 422', async () => {
    const a = await signUp();
    const b = await signUp();
    const client = await newClient(a.cookie);
    const job = await newJob(a.cookie, client.id);
    expect((await newExpense(a.cookie, { jobId: job.id })).body.jobId).toBe(job.id);
    expect((await newExpense(b.cookie, { jobId: job.id })).res.status).toBe(422);
    expect((await newExpense(a.cookie, { jobId: 'nope' })).res.status).toBe(422);
  });

  it('paidToContactId must be a sub contact of the same company', async () => {
    const a = await signUp();
    const b = await signUp();
    const client = await newClient(a.cookie);
    const sub = await newClient(a.cookie, { name: 'Sub Co', type: 'sub' });
    expect((await newExpense(a.cookie, { paidToContactId: sub.id })).body.paidToContactId).toBe(sub.id);
    expect((await newExpense(a.cookie, { paidToContactId: client.id })).res.status).toBe(422);
    expect((await newExpense(b.cookie, { paidToContactId: sub.id })).res.status).toBe(422);
  });
});

describe('possible duplicates', () => {
  it('a user can create the duplicate; both rows show the flag', async () => {
    const { cookie } = await signUp();
    const first = (await newExpense(cookie, { sellerName: 'Home Depot' })).body;
    expect(first.flags).toEqual([]);
    const second = await newExpense(cookie, { sellerName: '  home depot ' });
    expect(second.res.status).toBe(201);
    expect(second.body.flags).toEqual(['possible_duplicate']);
    expect((await j(await api(`/api/expenses/${first.id}`, get(cookie)))).flags).toEqual(['possible_duplicate']);
  });

  it('the AI is refused with the existing id and nothing is written, unless it confirms', async () => {
    const { cookie, companyId } = await signUp();
    const first = (await newExpense(cookie, { sellerName: 'Home Depot' })).body;
    const { cdb, company } = await svc(companyId);
    const input = body({ sellerName: 'HOME DEPOT' });
    const auditBefore = (await auditRows(companyId, 'expense')).length;
    const refused = await createExpense(cdb, company, input, { actor: 'ai' });
    expect(refused).toEqual({ ok: false, fail: { status: 409, error: 'possible_duplicate', existingId: first.id } });
    expect(await list(cookie)).toHaveLength(1);
    expect(await auditRows(companyId, 'expense')).toHaveLength(auditBefore);
    const allowed = await createExpense(cdb, company, { ...input, confirmDuplicate: true }, { actor: 'ai' });
    expect(allowed.ok).toBe(true);
    if (allowed.ok) expect(allowed.value.flags).toContain('possible_duplicate');
  });

  it('the REST route takes confirmDuplicate and a user never needs it', async () => {
    const { cookie } = await signUp();
    await newExpense(cookie, { sellerName: 'Shell' });
    expect((await newExpense(cookie, { sellerName: 'Shell', confirmDuplicate: true })).res.status).toBe(201);
  });

  it('needs the same seller, date and total; no seller never matches; removed rows do not count', async () => {
    const { cookie } = await signUp();
    const a = (await newExpense(cookie, { sellerName: 'Shell' })).body;
    expect((await newExpense(cookie, { sellerName: 'Esso' })).body.flags).toEqual([]);
    expect((await newExpense(cookie, { sellerName: 'Shell', expenseDate: '2026-06-02' })).body.flags).toEqual([]);
    expect((await newExpense(cookie, { sellerName: 'Shell', totalCents: 5001 })).body.flags).toEqual([]);
    expect((await newExpense(cookie, {})).body.flags).toEqual([]);
    expect((await newExpense(cookie, {})).body.flags).toEqual([]);
    expect((await newExpense(cookie, { sellerName: '   ' })).body.flags).toEqual([]);
    await api(`/api/expenses/${a.id}`, del(cookie));
    expect((await newExpense(cookie, { sellerName: 'Shell' })).body.flags).toEqual([]);
  });

  it('another company\'s expense is not a duplicate', async () => {
    const a = await signUp();
    const b = await signUp();
    await newExpense(a.cookie, { sellerName: 'Shell' });
    const { companyId } = b;
    const { cdb, company } = await svc(companyId);
    expect((await createExpense(cdb, company, body({ sellerName: 'Shell' }), { actor: 'ai' })).ok).toBe(true);
  });
});

describe('receipts', () => {
  it('stores a JPEG, PNG or WebP by its bytes, whatever the header says; GET streams it back', async () => {
    const { cookie, companyId } = await signUp();
    const { body: e } = await newExpense(cookie);
    for (const [bytes, type] of [[JPEG, 'image/jpeg'], [PNG, 'image/png'], [WEBP, 'image/webp']] as const) {
      const res = await putReceipt(cookie, e.id, bytes, 'application/octet-stream');
      expect(res.status, type).toBe(200);
      const got = await api(`/api/expenses/${e.id}/receipt`, get(cookie));
      expect(got.status).toBe(200);
      expect(got.headers.get('content-type')).toBe(type);
      expect(got.headers.get('x-content-type-options')).toBe('nosniff');
      expect(got.headers.get('cache-control')).toBe('private, no-cache');
      expect(new Uint8Array(await got.arrayBuffer())).toEqual(bytes);
    }
    expect(await env.RECEIPTS.head(`receipts/${companyId}/${e.id}`)).not.toBeNull();
    const row = await env.DB.prepare(`SELECT receipt_key, receipt_bytes FROM expenses WHERE id = ?1`).bind(e.id).first<Json>();
    expect(row).toEqual({ receipt_key: `receipts/${companyId}/${e.id}`, receipt_bytes: WEBP.length });
    expect(await j(await api(`/api/expenses/${e.id}`, get(cookie)))).toMatchObject({ hasReceipt: true, receiptBytes: WEBP.length });
    expect((await auditRows(companyId, 'expense')).map((r) => r.action)).toEqual(['create', 'update', 'update', 'update']);
  });

  it('text, SVG and empty files are 415 whatever the header says, and nothing is stored', async () => {
    const { cookie, companyId } = await signUp();
    const { body: e } = await newExpense(cookie);
    for (const data of ['plain words', '<svg xmlns="http://www.w3.org/2000/svg"></svg>', '', 'GIF89a....']) {
      expect((await putReceipt(cookie, e.id, data, 'image/png')).status, data).toBe(415);
    }
    expect((await putReceipt(cookie, e.id, 'plain words', 'text/plain')).status).toBe(415);
    expect(await env.RECEIPTS.head(`receipts/${companyId}/${e.id}`)).toBeNull();
    expect((await api(`/api/expenses/${e.id}/receipt`, get(cookie))).status).toBe(404);
  });

  it('over 2 MB is 413 and exactly 2 MB is fine', async () => {
    const { cookie, companyId } = await signUp();
    const { body: e } = await newExpense(cookie);
    expect((await putReceipt(cookie, e.id, image(3 * 1024 * 1024))).status).toBe(413);
    expect((await putReceipt(cookie, e.id, image(2 * 1024 * 1024 + 1))).status).toBe(413);
    expect(await env.RECEIPTS.head(`receipts/${companyId}/${e.id}`)).toBeNull();
    expect((await putReceipt(cookie, e.id, image(2 * 1024 * 1024))).status).toBe(200);
  });

  it('counts the bytes it reads, so a body with no content-length is still capped', async () => {
    const { cookie } = await signUp();
    const { body: e } = await newExpense(cookie);
    const chunk = image(512 * 1024);
    let sent = 0;
    const stream = new ReadableStream<Uint8Array>({
      pull(ctrl) {
        if (sent >= 10) return ctrl.close();
        sent++;
        ctrl.enqueue(chunk);
      },
    });
    const res = await api(`/api/expenses/${e.id}/receipt`, {
      method: 'PUT',
      headers: { cookie, 'content-type': 'image/png' },
      body: stream,
      duplex: 'half',
    } as RequestInit);
    expect(res.status).toBe(413);
    expect(sent).toBeLessThan(10);
  });

  it('another company gets 404 for reading, uploading to and removing the receipt', async () => {
    const a = await signUp();
    const b = await signUp();
    const { body: e } = await newExpense(a.cookie);
    await putReceipt(a.cookie, e.id, PNG);
    expect((await api(`/api/expenses/${e.id}/receipt`, get(b.cookie))).status).toBe(404);
    expect((await putReceipt(b.cookie, e.id, JPEG)).status).toBe(404);
    expect((await api(`/api/expenses/${e.id}/receipt`, get())).status).toBe(401);
    const got = await api(`/api/expenses/${e.id}/receipt`, get(a.cookie));
    expect(new Uint8Array(await got.arrayBuffer())).toEqual(PNG);
  });

  it('GET with no receipt is 404', async () => {
    const { cookie } = await signUp();
    const { body: e } = await newExpense(cookie);
    expect((await api(`/api/expenses/${e.id}/receipt`, get(cookie))).status).toBe(404);
  });

  it('413 storage_full when the company would pass its limit; replacing counts the old size out', async () => {
    const { companyId, cookie } = await signUp();
    const { cdb, company } = await svc(companyId);
    const one = (await newExpense(cookie, { totalCents: 100 })).body;
    const two = (await newExpense(cookie, { totalCents: 200 })).body;
    const three = (await newExpense(cookie, { totalCents: 300 })).body;
    const put = (id: string, bytes: Uint8Array) =>
      attachReceipt(cdb, company, id, { read: async () => bytes }, { actor: 'user' }, { bucket: env.RECEIPTS, limitBytes: 100 });
    expect((await put(one.id, image(60))).ok).toBe(true);
    const full = await put(two.id, image(41));
    expect(full).toEqual({ ok: false, fail: { status: 413, error: 'storage_full' } });
    expect(await env.RECEIPTS.head(`receipts/${companyId}/${two.id}`)).toBeNull();
    expect((await put(two.id, image(40))).ok).toBe(true);
    // Replacing the 60-byte receipt with 60 more is fine, 61 is not.
    expect((await put(one.id, image(60))).ok).toBe(true);
    expect((await put(one.id, image(61))).ok).toBe(false);
    // Removed expenses still use space.
    await api(`/api/expenses/${two.id}`, del(cookie));
    expect((await put(three.id, image(12))).ok).toBe(false);
    // Another company's receipts do not count.
    const other = await signUp();
    const o = await svc(other.companyId);
    const oe = (await newExpense(other.cookie)).body;
    expect((await attachReceipt(o.cdb, o.company, oe.id, { read: async () => image(100) }, { actor: 'user' }, { bucket: env.RECEIPTS, limitBytes: 100 })).ok).toBe(true);
  });

  it('the default limit is 1 GB', async () => {
    const { companyId, cookie } = await signUp();
    const { cdb, company } = await svc(companyId);
    const e = (await newExpense(cookie)).body;
    await env.DB.prepare(`UPDATE expenses SET receipt_bytes = 999999990 WHERE id = ?1`).bind((await newExpense(cookie, { totalCents: 7 })).body.id).run();
    const res = await attachReceipt(cdb, company, e.id, { read: async () => image(20) }, { actor: 'user' }, { bucket: env.RECEIPTS });
    expect(res).toEqual({ ok: false, fail: { status: 413, error: 'storage_full' } });
  });

  it('deletes the new object when the database update fails', async () => {
    const { companyId, cookie } = await signUp();
    const { cdb, company } = await svc(companyId);
    const e = (await newExpense(cookie)).body;
    const broken = { ...cdb, batch: async () => { throw new Error('boom'); } };
    await expect(
      attachReceipt(broken, company, e.id, { read: async () => PNG }, { actor: 'user' }, { bucket: env.RECEIPTS }),
    ).rejects.toThrow('boom');
    expect(await env.RECEIPTS.head(`receipts/${companyId}/${e.id}`)).toBeNull();
    // A failed replacement puts the old receipt back.
    expect((await putReceipt(cookie, e.id, JPEG)).status).toBe(200);
    await expect(
      attachReceipt(broken, company, e.id, { read: async () => PNG }, { actor: 'user' }, { bucket: env.RECEIPTS }),
    ).rejects.toThrow('boom');
    const back = await env.RECEIPTS.get(`receipts/${companyId}/${e.id}`);
    expect(new Uint8Array(await back!.arrayBuffer())).toEqual(JPEG);
  });
});

describe('remove and restore', () => {
  it('removal keeps the receipt in R2; the expense leaves lists and job profit; restore brings it back', async () => {
    const { cookie, companyId } = await signUp();
    const client = await newClient(cookie);
    const job = await newJob(cookie, client.id);
    const { body: e } = await newExpense(cookie, { jobId: job.id, totalCents: 2500 });
    await putReceipt(cookie, e.id, PNG);
    expect((await j(await api(`/api/jobs/${job.id}`, get(cookie)))).profitCents).toBe(-2500);

    const res = await api(`/api/expenses/${e.id}`, del(cookie));
    expect(res.status).toBe(200);
    expect((await j(res)).removedAt).toBeTruthy();
    expect(await env.RECEIPTS.head(`receipts/${companyId}/${e.id}`)).not.toBeNull();
    expect(await list(cookie)).toEqual([]);
    expect(await list(cookie, `?jobId=${job.id}`)).toEqual([]);
    expect((await j(await api(`/api/jobs/${job.id}`, get(cookie)))).profitCents).toBe(0);
    // The receipt can still be read, so restoring loses nothing.
    expect((await api(`/api/expenses/${e.id}/receipt`, get(cookie))).status).toBe(200);

    const back = await api(`/api/expenses/${e.id}/restore`, act(cookie));
    expect(back.status).toBe(200);
    expect((await j(back)).removedAt).toBeNull();
    expect((await list(cookie)).map((x) => x.id)).toEqual([e.id]);
    expect((await j(await api(`/api/jobs/${job.id}`, get(cookie)))).profitCents).toBe(-2500);
    expect((await api(`/api/expenses/${e.id}/receipt`, get(cookie))).status).toBe(200);
    expect((await auditRows(companyId, 'expense')).map((r) => r.action)).toEqual(['create', 'update', 'delete', 'restore']);
  });

  it('removing twice or restoring one that is not removed is 409; a removed expense cannot be edited or given a receipt', async () => {
    const { cookie } = await signUp();
    const { body: e } = await newExpense(cookie);
    expect((await api(`/api/expenses/${e.id}/restore`, act(cookie))).status).toBe(409);
    expect((await api(`/api/expenses/${e.id}`, del(cookie))).status).toBe(200);
    expect((await api(`/api/expenses/${e.id}`, del(cookie))).status).toBe(409);
    expect((await api(`/api/expenses/${e.id}`, patch({ totalCents: 1 }, cookie))).status).toBe(409);
    expect((await putReceipt(cookie, e.id, PNG)).status).toBe(409);
  });

  it('company B gets 404 on A\'s expense for get, patch, delete and restore', async () => {
    const a = await signUp();
    const b = await signUp();
    const { body: e } = await newExpense(a.cookie);
    expect((await api(`/api/expenses/${e.id}`, get(b.cookie))).status).toBe(404);
    expect((await api(`/api/expenses/${e.id}`, patch({ totalCents: 1 }, b.cookie))).status).toBe(404);
    expect((await api(`/api/expenses/${e.id}`, del(b.cookie))).status).toBe(404);
    await api(`/api/expenses/${e.id}`, del(a.cookie));
    expect((await api(`/api/expenses/${e.id}/restore`, act(b.cookie))).status).toBe(404);
    expect(await list(b.cookie)).toEqual([]);
    expect((await j(await api(`/api/expenses/${e.id}`, get(a.cookie)))).removedAt).toBeTruthy();
  });
});

describe('lists and edits', () => {
  it('lists newest first and filters by job, date range and category', async () => {
    const { cookie } = await signUp();
    const client = await newClient(cookie);
    const job = await newJob(cookie, client.id);
    const old = (await newExpense(cookie, { expenseDate: '2026-01-10', category: 'fuel', sellerName: 'a' })).body;
    const mid = (await newExpense(cookie, { expenseDate: '2026-03-10', jobId: job.id, sellerName: 'b' })).body;
    const recent = (await newExpense(cookie, { expenseDate: '2026-05-10', category: 'fuel', jobId: job.id, sellerName: 'c' })).body;
    const ids = async (qs: string) => (await list(cookie, qs)).map((x) => x.id);
    expect(await ids('')).toEqual([recent.id, mid.id, old.id]);
    expect(await ids(`?jobId=${job.id}`)).toEqual([recent.id, mid.id]);
    expect(await ids('?from=2026-03-10')).toEqual([recent.id, mid.id]);
    expect(await ids('?to=2026-03-10')).toEqual([mid.id, old.id]);
    expect(await ids('?from=2026-02-01&to=2026-04-01')).toEqual([mid.id]);
    expect(await ids('?category=fuel')).toEqual([recent.id, old.id]);
    expect(await ids(`?category=fuel&jobId=${job.id}`)).toEqual([recent.id]);
  });

  it('takes an optional limit of 1 to 50 (newest first) and refuses anything else', async () => {
    const { cookie } = await signUp();
    for (const d of ['2026-01-01', '2026-02-01', '2026-03-01']) await newExpense(cookie, { expenseDate: d, sellerName: d });
    expect((await list(cookie, '?limit=2')).map((x) => x.expenseDate)).toEqual(['2026-03-01', '2026-02-01']);
    expect(await list(cookie)).toHaveLength(3);
    for (const bad of ['0', '51', 'x', '', '-1', '1.5']) {
      const res = await api(`/api/expenses?limit=${bad}`, get(cookie));
      expect(res.status, bad).toBe(422);
      expect(await res.json()).toEqual({ error: 'invalid_input', field: 'limit' });
    }
  });

  it('the possible-duplicate lookup has its own index', async () => {
    const idx = await env.DB.prepare(`SELECT sql FROM sqlite_master WHERE type = 'index' AND name = 'idx_expenses_dup'`).first<{ sql: string }>();
    expect(idx?.sql).toMatch(/ON expenses \(company_id, expense_date, total_cents\)/);
  });

  it('invalid filters are 422, not ignored', async () => {
    const { cookie } = await signUp();
    for (const qs of ['?from=2026-13-01', '?to=yesterday', '?from=', '?category=snacks', '?category=', '?jobId=', `?jobId=${'x'.repeat(101)}`]) {
      expect((await api(`/api/expenses${qs}`, get(cookie))).status, qs).toBe(422);
    }
  });

  it('PATCH changes fields, works tax claimed back again and checks the whole result', async () => {
    const { cookie, companyId } = await signUp();
    const { body: e } = await newExpense(cookie, { totalCents: 11300, taxPaidCents: 1300 });
    const res = await api(`/api/expenses/${e.id}`, patch({ category: 'meals', sellerName: 'Cafe', paidPersonally: true }, cookie));
    expect(res.status).toBe(200);
    expect(await j(res)).toMatchObject({ category: 'meals', itcCents: 650, sellerName: 'Cafe', paidPersonally: true, totalCents: 11300 });
    expect((await api(`/api/expenses/${e.id}`, patch({ taxPaidCents: 20000 }, cookie))).status).toBe(422);
    expect((await api(`/api/expenses/${e.id}`, patch({ totalCents: 1000 }, cookie))).status).toBe(422);
    expect((await api(`/api/expenses/${e.id}`, patch({ sellerName: null, jobId: null }, cookie))).status).toBe(200);
    expect((await api(`/api/expenses/${e.id}`, patch('nope', cookie))).status).toBe(422);
    expect((await auditRows(companyId, 'expense')).map((r) => r.action)).toEqual(['create', 'update', 'update']);
  });

  it('a user editing an AI row does not confirm it', async () => {
    const { cookie, companyId } = await signUp();
    const { cdb, company } = await svc(companyId);
    const made = await createExpense(cdb, company, body(), { actor: 'ai' });
    if (!made.ok) throw new Error('create failed');
    const res = await api(`/api/expenses/${made.value.id}`, patch({ totalCents: 6000 }, cookie));
    expect(await j(res)).toMatchObject({ enteredBy: 'ai', confirmedAt: null, totalCents: 6000 });
  });

  it('needs a session', async () => {
    expect((await api('/api/expenses', get())).status).toBe(401);
  });

  it('a job with a document and expense still lists fine (sanity for shared tables)', async () => {
    const { cookie } = await signUp();
    const client = await newClient(cookie);
    await newDoc(cookie, client.id);
    expect(await list(cookie)).toEqual([]);
  });
});
