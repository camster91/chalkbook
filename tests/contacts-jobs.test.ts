import { env } from 'cloudflare:workers';
import { beforeEach, describe, expect, it } from 'vitest';
import { api, get, post, resetAuthState, signInByLink, signUp } from './helpers';
import { CsvError, escapeCsvCell, parseCsv } from '../src/worker/csv';

beforeEach(resetAuthState);

type Json = Record<string, any>;
const j = async (r: Response) => (await r.json()) as Json;
const patch = (b: unknown, cookie: string) => post(b, cookie, 'PATCH');
const del = (cookie: string): RequestInit => ({ method: 'DELETE', headers: { cookie } });
const csvPost = (text: string, cookie: string): RequestInit => ({
  method: 'POST',
  headers: { 'content-type': 'text/csv', cookie },
  body: text,
});

async function newContact(cookie: string, body: Json = {}) {
  const res = await api('/api/contacts', post({ name: 'Ann Client', ...body }, cookie));
  return { res, body: await j(res) };
}
async function newJob(cookie: string, clientId: string, body: Json = {}) {
  const res = await api('/api/jobs', post({ name: 'Bathroom', clientId, ...body }, cookie));
  return { res, body: await j(res) };
}
async function auditRows(companyId: string, entity: string) {
  const r = await env.DB.prepare(`SELECT * FROM audit_log WHERE company_id = ?1 AND entity = ?2 ORDER BY at`).bind(companyId, entity).all<Json>();
  return r.results;
}

describe('no company', () => {
  it('a signed-in user without a company gets 409 needs_company', async () => {
    const cookie = await signInByLink('nocompany@x.ca');
    const res = await api('/api/contacts', get(cookie));
    expect(res.status).toBe(409);
    expect(await j(res)).toEqual({ error: 'needs_company' });
  });
});

describe('contacts', () => {
  it('creates, lists, reads, updates and deletes', async () => {
    const { cookie } = await signUp();
    const { res, body } = await newContact(cookie, {
      email: 'ann@x.ca', phone: '555', province: 'ON', addressLine1: '1 Main St', city: 'Barrie', postalCode: 'L4M 1A1',
    });
    expect(res.status).toBe(201);
    expect(body).toMatchObject({
      name: 'Ann Client', type: 'client', country: 'CA', province: 'ON', addressLine1: '1 Main St',
      addressLine2: null, city: 'Barrie', postalCode: 'L4M 1A1', businessNumber: null,
    });

    const list = await j(await api('/api/contacts', get(cookie)));
    expect(list).toHaveLength(1);
    expect((await j(await api(`/api/contacts/${body.id}`, get(cookie)))).email).toBe('ann@x.ca');

    const up = await api(`/api/contacts/${body.id}`, patch({ name: 'Ann B', email: '' }, cookie));
    expect(up.status).toBe(200);
    expect(await j(up)).toMatchObject({ name: 'Ann B', email: null, phone: '555' });

    expect((await api(`/api/contacts/${body.id}`, del(cookie))).status).toBe(200);
    expect((await api(`/api/contacts/${body.id}`, get(cookie))).status).toBe(404);
  });

  it('rejects an empty or overlong name and a bad email, trims text', async () => {
    const { cookie } = await signUp();
    for (const name of ['', '   ', 'x'.repeat(201), undefined, 5]) {
      expect((await newContact(cookie, { name })).res.status, String(name)).toBe(422);
    }
    expect((await newContact(cookie, { email: 'nope' })).res.status).toBe(422);
    expect((await newContact(cookie, { province: 'ZZ' })).res.status).toBe(422);
    expect((await newContact(cookie, { type: 'boss' })).res.status).toBe(422);
    expect((await newContact(cookie, { name: '  Bob  ' })).body.name).toBe('Bob');
  });

  it('a contact outside Canada is 422 foreign_client_unsupported', async () => {
    const { cookie } = await signUp();
    const { res, body } = await newContact(cookie, { country: 'US' });
    expect(res.status).toBe(422);
    expect(body.error).toBe('foreign_client_unsupported');
    const ok = await newContact(cookie, { country: 'ca' });
    expect(ok.body.country).toBe('CA');
    expect((await api(`/api/contacts/${ok.body.id}`, patch({ country: 'GB' }, cookie))).status).toBe(422);
  });

  it('business number: 9 digits or 9 digits + 2 letters + 4 digits', async () => {
    const { cookie } = await signUp();
    expect((await newContact(cookie, { name: 'a', businessNumber: '123 456 789' })).body.businessNumber).toBe('123456789');
    expect((await newContact(cookie, { name: 'b', businessNumber: '123456789rt0001' })).body.businessNumber).toBe('123456789RT0001');
    for (const bn of ['12345678', '1234567890', '123456789RT', 'ABCDEFGHI', '123456789RT00012', 42]) {
      const { res, body } = await newContact(cookie, { name: 'c', businessNumber: bn });
      expect(res.status, String(bn)).toBe(422);
      expect(body).toMatchObject({ error: 'invalid_input', field: 'businessNumber' });
    }
  });

  it('phone needs digits; postal code must be Canadian and is tidied', async () => {
    const { cookie } = await signUp();
    expect((await newContact(cookie, { name: 'a', phone: '(613) 555-0100 ext. 4' })).body.phone).toBe('(613) 555-0100 ext. 4');
    expect((await newContact(cookie, { name: 'b', postalCode: 'm4k1n2' })).body.postalCode).toBe('M4K 1N2');
    for (const phone of ['abc', '12', 'call me']) {
      const { res, body } = await newContact(cookie, { name: 'c', phone });
      expect(res.status, phone).toBe(422);
      expect(body).toMatchObject({ error: 'invalid_input', field: 'phone' });
    }
    for (const postalCode of ['12345', 'M4K', 'ABC DEF']) {
      const { res, body } = await newContact(cookie, { name: 'd', postalCode });
      expect(res.status, postalCode).toBe(422);
      expect(body).toMatchObject({ error: 'invalid_input', field: 'postalCode' });
    }
  });

  it('a body with sin is 422 sin_not_accepted and nothing is stored', async () => {
    const { cookie } = await signUp();
    for (const key of [
      'sin', 'SIN', 'Sin', 'socialInsuranceNumber', 'SocialInsuranceNumber', 'sin_number', 'sinNumber', 'SIN-Number',
      'ssn', 'SSN', 'social_insurance_number', 'Social Insurance Number',
    ]) {
      const { res, body } = await newContact(cookie, { [key]: '046 454 286' });
      expect(res.status, key).toBe(422);
      expect(body.error).toBe('sin_not_accepted');
    }
    expect(await j(await api('/api/contacts', get(cookie)))).toHaveLength(0);
    const c = (await newContact(cookie)).body;
    expect((await api(`/api/contacts/${c.id}`, patch({ sin: '1' }, cookie))).status).toBe(422);
  });

  it('writes audit rows; update keeps the old name in before_json', async () => {
    const { cookie, companyId } = await signUp();
    const c = (await newContact(cookie, { name: 'Old Name' })).body;
    await api(`/api/contacts/${c.id}`, patch({ name: 'New Name' }, cookie));
    await api(`/api/contacts/${c.id}`, del(cookie));
    const rows = await auditRows(companyId, 'contact');
    expect(rows.map((r) => r.action)).toEqual(['create', 'update', 'delete']);
    expect(JSON.parse(rows[1].before_json).name).toBe('Old Name');
    expect(JSON.parse(rows[1].after_json).name).toBe('New Name');
    expect(rows[1].actor).toBe('user');
  });

  it('company B cannot list, read, update or delete company A contacts', async () => {
    const a = await signUp({ email: 'a@x.ca' });
    const b = await signUp({ email: 'b@x.ca' });
    const c = (await newContact(a.cookie)).body;
    expect(await j(await api('/api/contacts', get(b.cookie)))).toHaveLength(0);
    expect((await api(`/api/contacts/${c.id}`, get(b.cookie))).status).toBe(404);
    expect((await api(`/api/contacts/${c.id}`, patch({ name: 'Hacked' }, b.cookie))).status).toBe(404);
    expect((await api(`/api/contacts/${c.id}`, del(b.cookie))).status).toBe(404);
    expect((await j(await api(`/api/contacts/${c.id}`, get(a.cookie)))).name).toBe('Ann Client');
  });

  it('delete is 409 in_use when a job, document, expense or deposit points to it', async () => {
    const { cookie, companyId } = await signUp();
    const mk = async () => (await newContact(cookie, { name: `c${Math.random()}` })).body.id as string;
    const now = new Date().toISOString();

    const withJob = await mk();
    await newJob(cookie, withJob);
    const withDoc = await mk();
    await env.DB.prepare(`INSERT INTO documents (id, company_id, client_id, kind, number, issue_date, tax_province, created_at) VALUES ('d1', ?1, ?2, 'invoice', '1', '2024-01-01', 'ON', ?3)`).bind(companyId, withDoc, now).run();
    const withExp = await mk();
    await env.DB.prepare(`INSERT INTO expenses (id, company_id, paid_to_contact_id, expense_date, category, total_cents, created_at) VALUES ('e1', ?1, ?2, '2024-01-01', 'fuel', 100, ?3)`).bind(companyId, withExp, now).run();
    const withDep = await mk();
    await env.DB.prepare(`INSERT INTO deposits (id, company_id, client_id, amount_cents, received_date, method) VALUES ('p1', ?1, ?2, 100, '2024-01-01', 'cash')`).bind(companyId, withDep).run();

    for (const id of [withJob, withDoc, withExp, withDep]) {
      const res = await api(`/api/contacts/${id}`, del(cookie));
      expect(res.status).toBe(409);
      expect(await j(res)).toEqual({ error: 'in_use' });
    }
  });
});

describe('contacts CSV import', () => {
  it('3-row file with a duplicate and a missing name: created 1, skipped 2', async () => {
    const { cookie, companyId } = await signUp();
    await newContact(cookie, { name: 'Existing Co' });
    const csv = 'name,email\nNew Person,n@x.ca\nexisting co,e@x.ca\n,nobody@x.ca\n';
    const res = await api('/api/contacts/import', csvPost(csv, cookie));
    expect(res.status).toBe(200);
    const body = await j(res);
    expect(body.created).toBe(1);
    expect(body.skipped).toEqual([
      { row: 2, reason: 'duplicate name' },
      { row: 3, reason: 'name is required' },
    ]);
    expect((await auditRows(companyId, 'contact')).filter((r) => r.action === 'create')).toHaveLength(2);
  });

  it('row 501 rejects the whole file with 422; 500 rows is fine', async () => {
    const { cookie } = await signUp();
    const rows = (n: number) => 'name\n' + Array.from({ length: n }, (_, i) => `Person ${i}`).join('\n');
    const res = await api('/api/contacts/import', csvPost(rows(501), cookie));
    expect(res.status).toBe(422);
    expect(await j(await api('/api/contacts', get(cookie)))).toHaveLength(0);
    const ok = await api('/api/contacts/import', csvPost(rows(500), cookie));
    expect((await j(ok)).created).toBe(500);
  });

  it('a 500-row import creates 500 contacts and 500 audit rows', async () => {
    const { cookie, companyId } = await signUp();
    const csv = 'name,email\n' + Array.from({ length: 500 }, (_, i) => `P ${i},p${i}@x.ca`).join('\n');
    expect((await j(await api('/api/contacts/import', csvPost(csv, cookie)))).created).toBe(500);
    expect(await j(await api('/api/contacts', get(cookie)))).toHaveLength(500);
    expect((await auditRows(companyId, 'contact')).filter((r) => r.action === 'create')).toHaveLength(500);
  });

  it('handles quoted commas, escaped quotes, line breaks in quotes, CRLF and a BOM', async () => {
    const { cookie } = await signUp();
    const csv = '﻿ Name ,EMAIL,Phone,Colour\r\n"Smith, Jo ""JJ""",jo@x.ca,"555\n1234",red\r\nPlain,,,\r\n\r\n\r\n';
    const body = await j(await api('/api/contacts/import', csvPost(csv, cookie)));
    expect(body).toEqual({ created: 2, skipped: [] });
    const list = await j(await api('/api/contacts', get(cookie)));
    const jo = list.find((c: Json) => c.email === 'jo@x.ca');
    expect(jo.name).toBe('Smith, Jo "JJ"');
    expect(jo.phone).toBe('555\n1234');
    expect(jo.type).toBe('client');
  });

  it('an unterminated quote is 422 for the whole file and creates nothing', async () => {
    const { cookie } = await signUp();
    const res = await api('/api/contacts/import', csvPost('name\n"Acme\nBob\nCarol', cookie));
    expect(res.status).toBe(422);
    expect(await j(res)).toMatchObject({ error: 'unterminated_quote' });
    expect(await j(await api('/api/contacts', get(cookie)))).toHaveLength(0);
  });

  it('a missing name column is 422 for the whole file', async () => {
    const { cookie } = await signUp();
    const res = await api('/api/contacts/import', csvPost('email\na@b.ca\n', cookie));
    expect(res.status).toBe(422);
    expect(await j(res)).toMatchObject({ field: 'name' });
  });

  it('skips rows with a bad type or province and duplicates inside the file; stores = cells unchanged', async () => {
    const { cookie } = await signUp();
    const csv = 'name,type,province\nA,sub,ON\nB,boss,ON\nC,client,ZZ\n=SUM(A1),client,\na,client,\n+1 Plumbing,,bc\n';
    const body = await j(await api('/api/contacts/import', csvPost(csv, cookie)));
    expect(body.created).toBe(3);
    expect(body.skipped.map((s: Json) => s.row)).toEqual([2, 3, 5]);
    expect(body.skipped[0].reason).toBe('invalid type');
    expect(body.skipped[1].reason).toBe('invalid province');
    expect(body.skipped[2].reason).toBe('duplicate name');
    const list = await j(await api('/api/contacts', get(cookie)));
    expect(list.map((c: Json) => c.name).sort()).toEqual(['+1 Plumbing', '=SUM(A1)', 'A']);
    expect(list.find((c: Json) => c.name === '+1 Plumbing').province).toBe('BC');
  });

  it('a body over 1 MB is 413 too_large', async () => {
    const { cookie } = await signUp();
    const res = await api('/api/contacts/import', csvPost('name\n' + 'x'.repeat(1_000_001), cookie));
    expect(res.status).toBe(413);
    expect(await j(res)).toEqual({ error: 'too_large' });
  });
});

describe('csv helpers', () => {
  it('parseCsv copes with edge cases', () => {
    expect(parseCsv('a,b\n"x,1","y""z"\n')).toEqual([['a', 'b'], ['x,1', 'y"z']]);
    expect(parseCsv('a\r\nb\rc')).toEqual([['a'], ['b'], ['c']]);
    expect(parseCsv('a,,\n,,\n')).toEqual([['a', '', ''], ['', '', '']]);
    expect(parseCsv('')).toEqual([]);
  });
  it('parseCsv throws on an unterminated quote', () => {
    expect(() => parseCsv('name\n"Acme\nBob\nCarol')).toThrow(CsvError);
    expect(() => parseCsv('a,"b')).toThrow('unterminated_quote');
    expect(parseCsv('a,"b"')).toEqual([['a', 'b']]);
  });
  it('escapeCsvCell quotes and neutralises formulas', () => {
    expect(escapeCsvCell('a "b"')).toBe('"a ""b"""');
    for (const v of ['=1+1', '+1', '-1', '@x']) expect(escapeCsvCell(v)).toBe(`"'${v}"`);
    expect(escapeCsvCell(null)).toBe('""');
    expect(escapeCsvCell(12)).toBe('"12"');
  });
});

describe('jobs', () => {
  it('creates, lists, reads, updates and deletes; province defaults to the company', async () => {
    const { cookie } = await signUp({ province: 'AB' });
    const client = (await newContact(cookie)).body;
    const { res, body } = await newJob(cookie, client.id, { address: '2 Elm' });
    expect(res.status).toBe(201);
    expect(body).toMatchObject({ name: 'Bathroom', clientId: client.id, address: '2 Elm', province: 'AB', status: 'quoted', profitCents: 0 });
    expect((await newJob(cookie, client.id, { province: 'QC' })).body.province).toBe('QC');

    expect(await j(await api('/api/jobs', get(cookie)))).toHaveLength(2);
    expect((await api(`/api/jobs/${body.id}`, get(cookie))).status).toBe(200);
    const up = await api(`/api/jobs/${body.id}`, patch({ status: 'active', name: 'Kitchen' }, cookie));
    expect(await j(up)).toMatchObject({ status: 'active', name: 'Kitchen', clientId: client.id, province: 'AB' });
    expect((await api(`/api/jobs/${body.id}`, del(cookie))).status).toBe(200);
    expect((await api(`/api/jobs/${body.id}`, get(cookie))).status).toBe(404);
  });

  it('validation: empty name, bad status, bad province, missing client', async () => {
    const { cookie } = await signUp();
    const client = (await newContact(cookie)).body;
    expect((await newJob(cookie, client.id, { name: '' })).res.status).toBe(422);
    expect((await newJob(cookie, client.id, { status: 'nope' })).res.status).toBe(422);
    expect((await newJob(cookie, client.id, { province: 'ZZ' })).res.status).toBe(422);
    expect((await newJob(cookie, undefined as unknown as string)).res.status).toBe(422);
  });

  it("clientId from another company, or a sub contact, is 422", async () => {
    const a = await signUp({ email: 'a@x.ca' });
    const b = await signUp({ email: 'b@x.ca' });
    const other = (await newContact(a.cookie)).body;
    const r1 = await newJob(b.cookie, other.id);
    expect(r1.res.status).toBe(422);
    expect(r1.body).toMatchObject({ field: 'clientId' });
    const sub = (await newContact(b.cookie, { name: 'Sub', type: 'sub' })).body;
    expect((await newJob(b.cookie, sub.id)).res.status).toBe(422);
    const mine = (await newContact(b.cookie)).body;
    const job = (await newJob(b.cookie, mine.id)).body;
    expect((await api(`/api/jobs/${job.id}`, patch({ clientId: other.id }, b.cookie))).status).toBe(422);
  });

  it('deleting a client with a job is 409 in_use; so is a job with records', async () => {
    const { cookie, companyId } = await signUp();
    const client = (await newContact(cookie)).body;
    const job = (await newJob(cookie, client.id)).body;
    const res = await api(`/api/contacts/${client.id}`, del(cookie));
    expect(res.status).toBe(409);
    expect(await j(res)).toEqual({ error: 'in_use' });
    expect((await api(`/api/contacts/${client.id}`, patch({ type: 'sub' }, cookie))).status).toBe(409);

    const now = new Date().toISOString();
    const inserts = [
      `INSERT INTO documents (id, company_id, client_id, job_id, kind, number, issue_date, tax_province, created_at) VALUES ('d1', ?1, '${client.id}', ?2, 'quote', '1', '2024-01-01', 'ON', '${now}')`,
      `INSERT INTO expenses (id, company_id, job_id, expense_date, category, total_cents, created_at) VALUES ('e1', ?1, ?2, '2024-01-01', 'fuel', 100, '${now}')`,
      `INSERT INTO trips (id, company_id, job_id, trip_date, km_tenths) VALUES ('t1', ?1, ?2, '2024-01-01', 10)`,
      `INSERT INTO deposits (id, company_id, client_id, job_id, amount_cents, received_date, method) VALUES ('p1', ?1, '${client.id}', ?2, 1, '2024-01-01', 'cash')`,
    ];
    for (const [i, sql] of inserts.entries()) {
      await env.DB.prepare(sql).bind(companyId, job.id).run();
      const r = await api(`/api/jobs/${job.id}`, del(cookie));
      expect(r.status, `ref ${i}`).toBe(409);
      expect(await j(r)).toEqual({ error: 'in_use' });
      await env.DB.prepare(`DELETE FROM ${['documents', 'expenses', 'trips', 'deposits'][i]} WHERE company_id = ?1`).bind(companyId).run();
    }
    expect((await api(`/api/jobs/${job.id}`, del(cookie))).status).toBe(200);
  });

  it('writes audit rows with before and after', async () => {
    const { cookie, companyId } = await signUp();
    const client = (await newContact(cookie)).body;
    const job = (await newJob(cookie, client.id, { name: 'First' })).body;
    await api(`/api/jobs/${job.id}`, patch({ name: 'Second' }, cookie));
    await api(`/api/jobs/${job.id}`, del(cookie));
    const rows = await auditRows(companyId, 'job');
    expect(rows.map((r) => r.action)).toEqual(['create', 'update', 'delete']);
    expect(JSON.parse(rows[1].before_json).name).toBe('First');
  });

  it('company B cannot list, read, update or delete company A jobs', async () => {
    const a = await signUp({ email: 'a@x.ca' });
    const b = await signUp({ email: 'b@x.ca' });
    const client = (await newContact(a.cookie)).body;
    const job = (await newJob(a.cookie, client.id)).body;
    expect(await j(await api('/api/jobs', get(b.cookie)))).toHaveLength(0);
    expect((await api(`/api/jobs/${job.id}`, get(b.cookie))).status).toBe(404);
    expect((await api(`/api/jobs/${job.id}`, patch({ name: 'x' }, b.cookie))).status).toBe(404);
    expect((await api(`/api/jobs/${job.id}`, del(b.cookie))).status).toBe(404);
  });

  it('profitCents is 0 with no data, then payments minus expenses (removed rows left out; no tax here, see polish.test.ts)', async () => {
    const { cookie, companyId } = await signUp();
    const client = (await newContact(cookie)).body;
    const job = (await newJob(cookie, client.id)).body;
    expect((await j(await api('/api/jobs', get(cookie))))[0].profitCents).toBe(0);

    const now = new Date().toISOString();
    const run = (sql: string, ...p: unknown[]) => env.DB.prepare(sql).bind(companyId, ...p).run();
    await run(`INSERT INTO documents (id, company_id, client_id, job_id, kind, number, issue_date, tax_province, created_at, subtotal_cents, total_cents) VALUES ('inv', ?1, ?2, ?3, 'invoice', '1', '2024-01-01', 'ON', ?4, 100000, 100000)`, client.id, job.id, now);
    await run(`INSERT INTO payments (id, company_id, document_id, amount_cents, paid_date, method) VALUES ('pay1', ?1, 'inv', 100000, '2024-01-02', 'cash')`);
    await run(`INSERT INTO expenses (id, company_id, job_id, expense_date, category, total_cents, created_at) VALUES ('ex1', ?1, ?2, '2024-01-02', 'materials', 30000, ?3)`, job.id, now);
    await run(`INSERT INTO expenses (id, company_id, job_id, expense_date, category, total_cents, created_at) VALUES ('ex2', ?1, ?2, '2024-01-03', 'fuel', 5000, ?3)`, job.id, now);
    await run(`INSERT INTO expenses (id, company_id, job_id, expense_date, category, total_cents, created_at, removed_at) VALUES ('ex3', ?1, ?2, '2024-01-03', 'fuel', 9999, ?3, ?3)`, job.id, now);
    await run(`INSERT INTO payments (id, company_id, document_id, amount_cents, paid_date, method, removed_at) VALUES ('pay2', ?1, 'inv', 777, '2024-01-02', 'cash', ?2)`, now);

    expect((await j(await api('/api/jobs', get(cookie))))[0].profitCents).toBe(65000);
    expect((await j(await api(`/api/jobs/${job.id}`, get(cookie)))).profitCents).toBe(65000);
  });
});
