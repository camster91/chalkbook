import { audit } from './audit';
import { companyDb } from './tenant';
import { bad, isFail, parseFields } from './company-fields';
import type { Fail } from './company-fields';
import type { Province } from './tax/rates';
import { timeZoneFor, todayIn } from './timezone';

export type { Fail };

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
  logo_key: string | null;
  gst_registered_from: string | null;
  books_start: string | null;
  time_zone: string | null;
  address_line1: string | null;
  address_line2: string | null;
  city: string | null;
  postal_code: string | null;
  phone: string | null;
  email: string | null;
  payment_note: string | null;
  next_invoice_number: number | null;
  next_quote_number: number | null;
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
    gstRegisteredFrom: r.gst_registered_from,
    booksStart: r.books_start,
    timeZone: r.time_zone,
    addressLine1: r.address_line1,
    addressLine2: r.address_line2,
    city: r.city,
    postalCode: r.postal_code,
    phone: r.phone,
    email: r.email,
    paymentNote: r.payment_note,
    nextInvoiceNumber: r.next_invoice_number ?? 1,
    nextQuoteNumber: r.next_quote_number ?? 1,
    hasLogo: r.logo_key !== null,
    // Setup asks only the essentials; Settings asks for the rest once. Until the year end (with
    // the filing frequency beside it) and an address are saved, Settings shows a reminder card.
    detailsConfirmed: r.address_line1 !== null && r.year_end_month !== null,
  };
}

// A company registered for GST/HST must have its number: it goes on every invoice, and the client
// needs it to claim the tax back.
export const GST_NUMBER_REQUIRED: Fail = {
  status: 422,
  error: 'gst_number_required',
  field: 'gstNumber',
  message: 'Enter your GST/HST number, like 123456789RT0001. It goes on your invoices.',
};

// The companies table has no company_id column (its id is the company), so it cannot go
// through companyDb. Callers pass the id from the signed-in user's session, never from input.
export async function loadCompany(db: D1Database, id: string): Promise<CompanyRow | null> {
  return db.prepare(`SELECT * FROM companies WHERE id = ?1`).bind(id).first<CompanyRow>();
}

export async function createCompany(
  db: D1Database,
  user: { id: string; companyId: string | null },
  body: unknown,
): Promise<CompanyRow | Fail | 'exists'> {
  if (user.companyId) return 'exists';
  const f = parseFields(body, false);
  if (isFail(f)) return f;
  const registered = f.gstRegistered === true;
  if (registered && !f.gstRegisteredFrom) return bad('gstRegisteredFrom');
  if (registered && !f.gstNumber) return GST_NUMBER_REQUIRED;
  const id = crypto.randomUUID();
  const now = new Date().toISOString();
  const timeZone = f.timeZone ?? timeZoneFor(f.province!);
  // Both statements in one batch so a user never ends up with a company row and no link.
  const [, link] = await db.batch([
    db
      .prepare(
        `INSERT INTO companies (id, name, province, gst_number, gst_registered, gst_registered_from, hst_filing,
           uses_quick_method, all_sales_taxable, year_end_month, created_at, time_zone, books_start, address_line1,
           address_line2, city, postal_code, phone, email, payment_note, next_invoice_number, next_quote_number)
         VALUES (?1, ?2, ?3, ?4, ?5, ?6, ?7, ?8, ?9, ?10, ?11, ?12, ?13, ?14, ?15, ?16, ?17, ?18, ?19, ?20, ?21, ?22)`,
      )
      .bind(
        id,
        f.name,
        f.province,
        registered ? (f.gstNumber ?? null) : null,
        registered ? 1 : 0,
        registered ? f.gstRegisteredFrom : null,
        f.hstFiling ?? 'annual',
        f.usesQuickMethod ? 1 : 0,
        f.allSalesTaxable === false ? 0 : 1,
        f.yearEndMonth ?? null,
        now,
        timeZone,
        f.booksStart ?? todayIn(timeZone),
        f.addressLine1 ?? null,
        f.addressLine2 ?? null,
        f.city ?? null,
        f.postalCode ?? null,
        f.phone ?? null,
        f.email ?? null,
        f.paymentNote ?? null,
        f.nextInvoiceNumber ?? 1,
        f.nextQuoteNumber ?? 1,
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

// Highest number already used on a company's documents of one kind (the trailing digits of
// each number, so "INV-0007" counts as 7). 0 when there are none.
async function highestUsed(db: D1Database, companyId: string, kind: 'invoice' | 'quote'): Promise<number> {
  const rows = await companyDb(db, companyId).all<{ number: string }>(
    `SELECT number FROM documents WHERE company_id = ?1 AND kind = ?2`,
    kind,
  );
  return rows.reduce((max, r) => Math.max(max, Number(/(\d+)$/.exec(r.number)?.[1] ?? 0)), 0);
}

// A next number may be raised, never lowered, and must stay above every number already used.
async function checkNumber(
  db: D1Database,
  before: CompanyRow,
  kind: 'invoice' | 'quote',
  wanted: number | undefined,
): Promise<number | Fail> {
  const current = (kind === 'invoice' ? before.next_invoice_number : before.next_quote_number) ?? 1;
  if (wanted === undefined) return current;
  const field = kind === 'invoice' ? 'nextInvoiceNumber' : 'nextQuoteNumber';
  if (wanted < current || wanted <= (await highestUsed(db, before.id, kind))) return bad(field);
  return wanted;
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
  // Turning registration on needs a date in the same request; an already registered company keeps its own.
  const from = !registered
    ? null
    : f.gstRegisteredFrom !== undefined
      ? f.gstRegisteredFrom
      : before.gst_registered === 1
        ? before.gst_registered_from
        : null;
  if (registered && !from) return bad('gstRegisteredFrom');
  // A change to the GST/HST fields must leave a registered company with its number. An older
  // company registered without one can still save other details; sending invoices is refused
  // until the number is added (documents.ts sendCheck).
  const touchesGst = f.gstRegistered !== undefined || f.gstNumber !== undefined || f.gstRegisteredFrom !== undefined;
  if (registered && !gstNumber && touchesGst) return GST_NUMBER_REQUIRED;
  const nextInvoice = await checkNumber(db, before, 'invoice', f.nextInvoiceNumber);
  if (isFail(nextInvoice)) return nextInvoice;
  const nextQuote = await checkNumber(db, before, 'quote', f.nextQuoteNumber);
  if (isFail(nextQuote)) return nextQuote;
  const pick = <K extends keyof CompanyRow>(v: CompanyRow[K] | undefined, old: CompanyRow[K]) => (v === undefined ? old : v);
  // A new province moves the time zone too, unless the owner had picked a zone of their own.
  const province = f.province ?? before.province;
  const timeZone =
    f.timeZone ??
    (province !== before.province && before.time_zone === timeZoneFor(before.province) ? timeZoneFor(province) : before.time_zone);
  await db
    .prepare(
      `UPDATE companies SET name = ?2, province = ?3, gst_number = ?4, gst_registered = ?5, hst_filing = ?6,
         uses_quick_method = ?7, all_sales_taxable = ?8, year_end_month = ?9, gst_registered_from = ?10,
         time_zone = ?11, books_start = ?12, address_line1 = ?13, address_line2 = ?14, city = ?15,
         postal_code = ?16, phone = ?17, email = ?18, payment_note = ?19,
         next_invoice_number = CASE WHEN ?22 = 1 THEN MAX(?20, COALESCE(next_invoice_number, 1)) ELSE next_invoice_number END,
         next_quote_number = CASE WHEN ?23 = 1 THEN MAX(?21, COALESCE(next_quote_number, 1)) ELSE next_quote_number END
       WHERE id = ?1`,
    )
    .bind(
      before.id,
      f.name ?? before.name,
      province,
      gstNumber,
      registered ? 1 : 0,
      f.hstFiling ?? before.hst_filing,
      (f.usesQuickMethod ?? before.uses_quick_method === 1) ? 1 : 0,
      (f.allSalesTaxable ?? before.all_sales_taxable === 1) ? 1 : 0,
      f.yearEndMonth ?? before.year_end_month,
      from,
      timeZone,
      f.booksStart ?? before.books_start,
      pick(f.addressLine1, before.address_line1),
      pick(f.addressLine2, before.address_line2),
      pick(f.city, before.city),
      pick(f.postalCode, before.postal_code),
      pick(f.phone, before.phone),
      pick(f.email, before.email),
      pick(f.paymentNote, before.payment_note),
      nextInvoice,
      nextQuote,
      // The counters change only when asked, and never go below what numbering has taken since
      // `before` was read (a document made in between keeps its number).
      f.nextInvoiceNumber !== undefined ? 1 : 0,
      f.nextQuoteNumber !== undefined ? 1 : 0,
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
