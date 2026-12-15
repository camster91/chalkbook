import { auditStatement, type AuditEvent } from '../audit';
import { CsvError, parseCsv } from '../csv';
import { bad, isFail, type Fail } from '../company-fields';
import type { CompanyRow } from '../company';
import { isProvince, type Province } from '../tax/rates';
import { newId, type CompanyDb } from '../tenant';
import { fail, inUse, isReferencedError, notFound, notReferenced, ok, type Actor, type Result, type WriteHooks } from './types';

export interface ContactRow {
  id: string;
  name: string;
  phone: string | null;
  email: string | null;
  province: Province | null;
  country: string;
  business_number: string | null;
  type: 'client' | 'sub';
  address_line1: string | null;
  address_line2: string | null;
  city: string | null;
  postal_code: string | null;
  created_at: string;
}

export function contactJson(r: ContactRow) {
  return {
    id: r.id,
    name: r.name,
    phone: r.phone,
    email: r.email,
    province: r.province,
    country: r.country,
    businessNumber: r.business_number,
    type: r.type,
    addressLine1: r.address_line1,
    addressLine2: r.address_line2,
    city: r.city,
    postalCode: r.postal_code,
    createdAt: r.created_at,
  };
}

const MAX_TEXT = 200;
export const MAX_IMPORT_ROWS = 500;
const IMPORT_BATCH = 50;

type Fields = Omit<ContactRow, 'id' | 'created_at'>;

// Keys that look like a social insurance number are refused outright. Case, spaces, dashes and
// underscores are ignored: sin, SIN-Number, sin_number, ssn, social_insurance_number, ...
const SIN_KEYS = new Set(['sin', 'sinnumber', 'ssn', 'socialinsurancenumber']);
function hasSin(b: Record<string, unknown>): boolean {
  return Object.keys(b).some((k) => SIN_KEYS.has(k.toLowerCase().replace(/[^a-z]/g, '')));
}

// null clears; undefined means "not in the body".
function text(b: Record<string, unknown>, key: string): string | null | undefined | Fail {
  if (!(key in b)) return undefined;
  const v = b[key];
  if (v === null) return null;
  if (typeof v !== 'string') return bad(key);
  const t = v.trim();
  if (t.length > MAX_TEXT) return bad(key);
  return t === '' ? null : t;
}

// A phone number has at least three digits and nothing but phone punctuation, plus an
// optional extension ("ext" or "x"). So "abc" is refused, "(613) 555-0100 ext. 4" is kept.
function isPhone(t: string): boolean {
  if ((t.match(/\d/g) ?? []).length < 3) return false;
  return /^[\d\s()+\-./#]*$/.test(t.replace(/\b(ext|x)\b\.?/gi, ' '));
}

// Contacts are in Canada, so a postal code is A1A 1A1. "m4k1n2" is stored as "M4K 1N2";
// anything else (like "12345") is refused.
function tidyPostalCode(t: string): string | null {
  const c = t.replace(/[\s-]+/g, '').toUpperCase();
  return /^[A-Z]\d[A-Z]\d[A-Z]\d$/.test(c) ? `${c.slice(0, 3)} ${c.slice(3)}` : null;
}

const BN_PLAIN = /^\d{9}$/;
const BN_PROGRAM = /^\d{9}[A-Z]{2}\d{4}$/;

// Validates the fields present in `body`. For create (`partial` false) name is required and
// type, country default. Returns only the fields that were present when partial.
export function parseContact(body: unknown, partial: boolean): Partial<Fields> | Fail {
  if (typeof body !== 'object' || body === null || Array.isArray(body)) return bad('body');
  const b = body as Record<string, unknown>;
  if (hasSin(b)) return { status: 422, error: 'sin_not_accepted' };
  const out: Partial<Fields> = {};

  if ('name' in b || !partial) {
    const name = typeof b.name === 'string' ? b.name.trim() : '';
    if (name === '' || name.length > MAX_TEXT) return bad('name');
    out.name = name;
  }

  for (const [key, col] of [
    ['phone', 'phone'],
    ['email', 'email'],
    ['addressLine1', 'address_line1'],
    ['addressLine2', 'address_line2'],
    ['city', 'city'],
    ['postalCode', 'postal_code'],
  ] as const) {
    const v = text(b, key);
    if (isFail(v)) return v;
    if (v !== undefined) (out as Record<string, unknown>)[col] = v;
  }
  if (out.email && !out.email.includes('@')) return bad('email');
  if (out.phone && !isPhone(out.phone)) return bad('phone');
  if (out.postal_code) {
    const postal = tidyPostalCode(out.postal_code);
    if (postal === null) return bad('postalCode');
    out.postal_code = postal;
  }

  if ('province' in b) {
    const p = b.province;
    if (p === null || p === '') out.province = null;
    else if (isProvince(p)) out.province = p;
    else return bad('province');
  }

  if ('type' in b || !partial) {
    const t = 'type' in b ? b.type : 'client';
    if (t !== 'client' && t !== 'sub') return bad('type');
    out.type = t;
  }

  if ('country' in b || !partial) {
    const c = 'country' in b ? b.country : 'CA';
    if (typeof c !== 'string' || !/^[A-Za-z]{2}$/.test(c.trim())) return bad('country');
    const country = c.trim().toUpperCase();
    if (country !== 'CA') return { status: 422, error: 'foreign_client_unsupported', field: 'country' };
    out.country = country;
  }

  if ('businessNumber' in b) {
    const v = b.businessNumber;
    if (v === null || (typeof v === 'string' && v.trim() === '')) out.business_number = null;
    else if (typeof v !== 'string') return bad('businessNumber');
    else {
      const bn = v.replace(/\s+/g, '').toUpperCase();
      if (!BN_PLAIN.test(bn) && !BN_PROGRAM.test(bn)) return bad('businessNumber');
      out.business_number = bn;
    }
  }
  return out;
}

export async function listContacts(cdb: CompanyDb, filter: { type?: string } = {}): Promise<ContactRow[]> {
  if (filter.type === 'client' || filter.type === 'sub') {
    return cdb.all<ContactRow>(
      `SELECT * FROM contacts WHERE company_id = ?1 AND type = ?2 ORDER BY LOWER(name), id`,
      filter.type,
    );
  }
  return cdb.all<ContactRow>(`SELECT * FROM contacts WHERE company_id = ?1 ORDER BY LOWER(name), id`);
}

export function getContact(cdb: CompanyDb, id: string): Promise<ContactRow | null> {
  return cdb.first<ContactRow>(`SELECT * FROM contacts WHERE company_id = ?1 AND id = ?2`, id);
}

type Stmt = { sql: string; params: unknown[] };

// The insert for one contact plus its audit row, ready for a batch.
function insertStatements(f: Fields, actor: Actor): { row: ContactRow; stmts: Stmt[] } {
  const row: ContactRow = { ...f, id: newId(), created_at: new Date().toISOString() };
  const event: AuditEvent = { ...actor, entity: 'contact', entityId: row.id, action: 'create', after: contactJson(row) };
  return {
    row,
    stmts: [
      {
        sql: `INSERT INTO contacts (id, company_id, name, phone, email, province, country, business_number, type,
       address_line1, address_line2, city, postal_code, created_at)
     VALUES (?2, ?1, ?3, ?4, ?5, ?6, ?7, ?8, ?9, ?10, ?11, ?12, ?13, ?14)`,
        params: [
          row.id, f.name, f.phone, f.email, f.province, f.country, f.business_number, f.type,
          f.address_line1, f.address_line2, f.city, f.postal_code, row.created_at,
        ],
      },
      auditStatement(event),
    ],
  };
}

const blank = (): Fields => ({
  name: '', phone: null, email: null, province: null, country: 'CA', business_number: null, type: 'client',
  address_line1: null, address_line2: null, city: null, postal_code: null,
});

export async function createContact(
  cdb: CompanyDb,
  _company: CompanyRow,
  input: unknown,
  actor: Actor,
): Promise<Result<ContactRow>> {
  const parsed = parseContact(input, false);
  if (isFail(parsed)) return fail(parsed);
  const { row, stmts } = insertStatements({ ...blank(), ...parsed } as Fields, actor);
  await cdb.batch(stmts);
  return ok(row);
}

export async function updateContact(
  cdb: CompanyDb,
  _company: CompanyRow,
  id: string,
  input: unknown,
  actor: Actor,
): Promise<Result<ContactRow>> {
  const before = await getContact(cdb, id);
  if (!before) return notFound;
  const parsed = parseContact(input, true);
  if (isFail(parsed)) return fail(parsed);
  if (parsed.type === 'sub' && before.type === 'client') {
    // Jobs, quotes, invoices and deposits need a client; do not turn one into a sub while any uses it.
    for (const t of ['jobs', 'documents', 'deposits']) {
      const hit = await cdb.first(`SELECT 1 AS x FROM ${t} WHERE company_id = ?1 AND client_id = ?2 LIMIT 1`, id);
      if (hit) return inUse;
    }
  }
  const next: ContactRow = { ...before, ...parsed };
  await cdb.batch([
    {
      sql: `UPDATE contacts SET name = ?3, phone = ?4, email = ?5, province = ?6, country = ?7, business_number = ?8,
       type = ?9, address_line1 = ?10, address_line2 = ?11, city = ?12, postal_code = ?13
     WHERE company_id = ?1 AND id = ?2`,
      params: [
        id, next.name, next.phone, next.email, next.province, next.country, next.business_number, next.type,
        next.address_line1, next.address_line2, next.city, next.postal_code,
      ],
    },
    auditStatement({
      ...actor, entity: 'contact', entityId: id, action: 'update', before: contactJson(before), after: contactJson(next),
    }),
  ]);
  return ok(next);
}

// Tables and the column on each that points at a contact.
const CONTACT_REFS: [string, string][] = [
  ['jobs', 'client_id'],
  ['documents', 'client_id'],
  ['expenses', 'paid_to_contact_id'],
  ['deposits', 'client_id'],
];

export async function deleteContact(
  cdb: CompanyDb,
  _company: CompanyRow,
  id: string,
  actor: Actor,
  hooks: WriteHooks = {},
): Promise<Result<true>> {
  const before = await getContact(cdb, id);
  if (!before) return notFound;
  for (const [table, col] of CONTACT_REFS) {
    const hit = await cdb.first(`SELECT 1 AS x FROM ${table} WHERE company_id = ?1 AND ${col} = ?2 LIMIT 1`, id);
    if (hit) return inUse;
  }
  await hooks.beforeWrite?.();
  try {
    await cdb.batch([
      // Checked again inside the write: a record made in between stops the delete.
      ...notReferenced('contacts', CONTACT_REFS, id),
      { sql: `DELETE FROM contacts WHERE company_id = ?1 AND id = ?2`, params: [id] },
      auditStatement({ ...actor, entity: 'contact', entityId: id, action: 'delete', before: contactJson(before) }),
    ]);
  } catch (e) {
    if (isReferencedError(e, 'contacts')) return inUse;
    throw e;
  }
  return ok(true);
}

const IMPORT_COLUMNS = ['name', 'email', 'phone', 'address_line1', 'address_line2', 'city', 'province', 'postal_code', 'type'];

export interface ImportResult {
  created: number;
  skipped: { row: number; reason: string }[];
}

// `row` in the result counts data rows, 1 being the first row under the header.
export async function importContacts(
  cdb: CompanyDb,
  _company: CompanyRow,
  csv: string,
  actor: Actor,
): Promise<Result<ImportResult>> {
  let records: string[][];
  try {
    records = parseCsv(csv);
  } catch (e) {
    if (e instanceof CsvError) return fail({ status: 422, error: e.code });
    throw e;
  }
  if (records.length === 0) return fail(bad('name', 'missing_column'));
  const header = records[0].map((h) => h.trim().toLowerCase());
  const at = (col: string) => header.indexOf(col);
  if (at('name') === -1) return fail(bad('name', 'missing_column'));
  const data = records.slice(1);
  if (data.length > MAX_IMPORT_ROWS) return fail({ status: 422, error: 'too_many_rows' });

  const seen = new Set((await cdb.all<{ name: string }>(`SELECT name FROM contacts WHERE company_id = ?1`)).map((r) => r.name.toLowerCase()));
  const result: ImportResult = { created: 0, skipped: [] };

  // Check every row first; nothing is written until the whole file has been looked at.
  const valid: Fields[] = [];
  for (let i = 0; i < data.length; i++) {
    const rowNo = i + 1;
    const cells = data[i];
    const body: Record<string, unknown> = {};
    for (const col of IMPORT_COLUMNS) {
      const idx = at(col);
      if (idx === -1) continue;
      const v = (cells[idx] ?? '').trim();
      if (v === '') continue;
      body[col === 'address_line1' ? 'addressLine1' : col === 'address_line2' ? 'addressLine2' : col === 'postal_code' ? 'postalCode' : col] =
        col === 'province' ? v.toUpperCase() : col === 'type' ? v.toLowerCase() : v;
    }
    const parsed = parseContact(body, false);
    if (isFail(parsed)) {
      result.skipped.push({ row: rowNo, reason: parsed.field === 'name' && !body.name ? 'name is required' : `invalid ${parsed.field ?? parsed.error}` });
      continue;
    }
    const key = parsed.name!.toLowerCase();
    if (seen.has(key)) {
      result.skipped.push({ row: rowNo, reason: 'duplicate name' });
      continue;
    }
    seen.add(key);
    valid.push({ ...blank(), ...parsed } as Fields);
  }

  // 50 contacts (100 statements) per database round trip.
  for (let i = 0; i < valid.length; i += IMPORT_BATCH) {
    const stmts = valid.slice(i, i + IMPORT_BATCH).flatMap((f) => insertStatements(f, actor).stmts);
    await cdb.batch(stmts);
    result.created += Math.min(IMPORT_BATCH, valid.length - i);
  }
  return ok(result);
}
