import { audit } from './audit';
import { companyDb } from './tenant';
import { isProvince, type Province } from './tax/rates';

export interface CompanyRow {
  id: string;
  name: string;
  province: Province;
  gst_number: string | null;
  gst_registered: number;
  hst_filing: 'monthly' | 'quarterly' | 'annual';
  uses_quick_method: number;
  all_sales_taxable: number;
  year_end_month: number | null;
  country: string;
  currency: string;
  distance_unit: string;
  created_at: string;
}

export function companyJson(r: CompanyRow) {
  return {
    id: r.id,
    name: r.name,
    province: r.province,
    gstRegistered: r.gst_registered === 1,
    gstNumber: r.gst_number,
    hstFiling: r.hst_filing,
    usesQuickMethod: r.uses_quick_method === 1,
    allSalesTaxable: r.all_sales_taxable === 1,
    yearEndMonth: r.year_end_month,
    country: r.country,
    currency: r.currency,
    distanceUnit: r.distance_unit,
    createdAt: r.created_at,
  };
}

// The companies table has no company_id column (its id is the company), so it cannot go
// through companyDb. Callers pass the id from the signed-in user's session, never from input.
export async function loadCompany(db: D1Database, id: string): Promise<CompanyRow | null> {
  return db.prepare(`SELECT * FROM companies WHERE id = ?1`).bind(id).first<CompanyRow>();
}

export type Fail = { status: 422; error: string; field?: string };

interface Fields {
  name: string;
  province: Province;
  gstRegistered: boolean;
  gstNumber: string | null;
  hstFiling: 'monthly' | 'quarterly' | 'annual';
  usesQuickMethod: boolean;
  allSalesTaxable: boolean;
  yearEndMonth: number;
}

const bad = (field: string, error = 'invalid_input'): Fail => ({ status: 422, error, field });

// Validates the fields present in `body`. For setup (`partial` false) name, province,
// gstRegistered and yearEndMonth are required and the rest take defaults.
function parseFields(body: unknown, partial: boolean): Partial<Fields> | Fail {
  if (typeof body !== 'object' || body === null || Array.isArray(body)) return bad('body');
  const b = body as Record<string, unknown>;
  const out: Partial<Fields> = {};
  const has = (k: string) => b[k] !== undefined;

  if (has('province')) {
    if (b.province === 'QC') return { status: 422, error: 'quebec_unsupported', field: 'province' };
    if (!isProvince(b.province)) return bad('province');
    out.province = b.province;
  } else if (!partial) return bad('province');

  if (has('name')) {
    if (typeof b.name !== 'string' || !b.name.trim() || b.name.trim().length > 200) return bad('name');
    out.name = b.name.trim();
  } else if (!partial) return bad('name');

  if (has('gstRegistered')) {
    if (typeof b.gstRegistered !== 'boolean') return bad('gstRegistered');
    out.gstRegistered = b.gstRegistered;
  } else if (!partial) return bad('gstRegistered');

  if (has('gstNumber') && b.gstNumber !== null) {
    // GST/HST program account format only (e.g. 123456789RT0001). A bare 9-digit number is
    // refused, which also keeps social insurance numbers out.
    if (typeof b.gstNumber !== 'string') return bad('gstNumber');
    const compact = b.gstNumber.replace(/\s+/g, '');
    if (compact && !/^\d{9}RT\d{4}$/.test(compact)) return bad('gstNumber');
    out.gstNumber = compact || null;
  } else if (b.gstNumber === null) out.gstNumber = null;

  if (has('yearEndMonth')) {
    const m = b.yearEndMonth;
    if (typeof m !== 'number' || !Number.isInteger(m) || m < 1 || m > 12) return bad('yearEndMonth');
    out.yearEndMonth = m;
  } else if (!partial) return bad('yearEndMonth');

  if (has('hstFiling')) {
    if (b.hstFiling !== 'monthly' && b.hstFiling !== 'quarterly' && b.hstFiling !== 'annual') return bad('hstFiling');
    out.hstFiling = b.hstFiling;
  }
  for (const k of ['usesQuickMethod', 'allSalesTaxable'] as const) {
    if (has(k)) {
      if (typeof b[k] !== 'boolean') return bad(k);
      out[k] = b[k];
    }
  }
  return out;
}

const isFail = (v: unknown): v is Fail => typeof v === 'object' && v !== null && 'status' in v;

export async function createCompany(
  db: D1Database,
  user: { id: string; companyId: string | null },
  body: unknown,
): Promise<CompanyRow | Fail | 'exists'> {
  if (user.companyId) return 'exists';
  const f = parseFields(body, false);
  if (isFail(f)) return f;
  const id = crypto.randomUUID();
  const now = new Date().toISOString();
  const registered = f.gstRegistered === true;
  // Both statements in one batch so a user never ends up with a company row and no link.
  const [, link] = await db.batch([
    db
      .prepare(
        `INSERT INTO companies (id, name, province, gst_number, gst_registered, hst_filing, uses_quick_method,
           all_sales_taxable, year_end_month, created_at)
         VALUES (?1, ?2, ?3, ?4, ?5, ?6, ?7, ?8, ?9, ?10)`,
      )
      .bind(
        id,
        f.name,
        f.province,
        registered ? (f.gstNumber ?? null) : null,
        registered ? 1 : 0,
        f.hstFiling ?? 'annual',
        f.usesQuickMethod ? 1 : 0,
        f.allSalesTaxable === false ? 0 : 1,
        f.yearEndMonth,
        now,
      ),
    db.prepare(`UPDATE users SET company_id = ?1 WHERE id = ?2 AND company_id IS NULL`).bind(id, user.id),
  ]);
  if (link.meta.changes !== 1) {
    await db.prepare(`DELETE FROM companies WHERE id = ?1`).bind(id).run();
    return 'exists';
  }
  const row = (await loadCompany(db, id))!;
  await audit(companyDb(db, id), {
    actor: 'user',
    userId: user.id,
    entity: 'company',
    entityId: id,
    action: 'create',
    after: companyJson(row),
  });
  return row;
}

export async function updateCompany(
  db: D1Database,
  user: { id: string },
  before: CompanyRow,
  body: unknown,
): Promise<CompanyRow | Fail> {
  const f = parseFields(body, true);
  if (isFail(f)) return f;
  const registered = f.gstRegistered ?? before.gst_registered === 1;
  const gstNumber = !registered ? null : f.gstNumber !== undefined ? f.gstNumber : before.gst_number;
  await db
    .prepare(
      `UPDATE companies SET name = ?2, province = ?3, gst_number = ?4, gst_registered = ?5, hst_filing = ?6,
         uses_quick_method = ?7, all_sales_taxable = ?8, year_end_month = ?9 WHERE id = ?1`,
    )
    .bind(
      before.id,
      f.name ?? before.name,
      f.province ?? before.province,
      gstNumber,
      registered ? 1 : 0,
      f.hstFiling ?? before.hst_filing,
      (f.usesQuickMethod ?? before.uses_quick_method === 1) ? 1 : 0,
      (f.allSalesTaxable ?? before.all_sales_taxable === 1) ? 1 : 0,
      f.yearEndMonth ?? before.year_end_month,
    )
    .run();
  const after = (await loadCompany(db, before.id))!;
  await audit(companyDb(db, before.id), {
    actor: 'user',
    userId: user.id,
    entity: 'company',
    entityId: before.id,
    action: 'update',
    before: companyJson(before),
    after: companyJson(after),
  });
  return after;
}
