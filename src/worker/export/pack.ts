import { mileageValueCents } from '../tax/mileage';
// The bookkeeper pack (one period, plain CSV with a README of its columns, plus receipts) and the
// full download (every company table as CSV, every receipt and the logo). Both are zip streams.
// Every query goes through companyDb. R2 keys are checked against this company's own prefix
// before they are read, so a bad key in a row can never pull another company's file in.
import { APP_NAME } from '../../shared/brand';
import type { CompanyRow } from '../company';
import type { Env } from '../env';
import { logoKey } from '../logo';
import { MESSAGES } from '../services/reports';
import { taxable } from '../tax/eligibility';
import { isExpenseCategory, itcCents } from '../tax/itc';
import { hstSummary } from '../tax/summary';
import { subTotals } from '../tax/t5018';
import type { CompanyDb } from '../tenant';
import { csvHeader, csvRow, EOL, km, money, percent, yesNo, type Cell } from './csv';
import { zipStream, type ZipWriter } from './zip';
import { CHECK_NOTICE } from '../../shared/notices';

export const NOTICE = CHECK_NOTICE;
const SLUG = APP_NAME.toLowerCase();
export const packFilename = (from: string, to: string) => `${SLUG}-pack-${from}-to-${to}.zip`;
export const fullFilename = (date: string) => `${SLUG}-records-${date}.zip`;

const EXT: Record<string, string> = { 'image/jpeg': 'jpg', 'image/png': 'png', 'image/webp': 'webp' };
const extOf = (obj: R2Object) => EXT[obj.httpMetadata?.contentType ?? ''] ?? 'bin';
const receiptPrefix = (companyId: string) => `receipts/${companyId}/`;
const PAGE = 500;

// ---- the bookkeeper pack ----

interface Column {
  name: string;
  about: string;
}
interface FileSpec {
  name: string;
  about: string;
  columns: Column[];
}

const col = (name: string, about: string): Column => ({ name, about });
const ADDED_BY = col('added_by', 'who entered it: "user" for you, "ai" for an AI assistant');
const CONFIRMED = col('confirmed', '"yes" once a person has confirmed it; "no" for an AI entry nobody has confirmed yet');

const INVOICES: FileSpec = {
  name: 'invoices.csv',
  about: 'Every invoice issued in the period, including drafts and voided ones (see status). Quotes are not included.',
  columns: [
    col('number', 'the invoice number'),
    col('issue_date', 'the date on the invoice'),
    col('client', 'the client name'),
    col('job', 'the job name, if any'),
    col('status', 'draft, sent, partial (part paid), paid or void. Only sent, partial and paid count as sales'),
    col('subtotal', 'amount before tax, in dollars'),
    col('tax_label', 'GST or HST, blank when no tax was charged'),
    col('tax_rate', 'the tax rate charged, in percent (13.00 means 13%)'),
    col('tax', 'tax charged, in dollars'),
    col('total', 'subtotal plus tax, in dollars'),
  ],
};
const PAYMENTS: FileSpec = {
  name: 'payments.csv',
  about: 'Money received on invoices, by the date it was paid.',
  columns: [
    col('paid_date', 'the date the payment was received'),
    col('invoice', 'the invoice number it pays'),
    col('client', 'the client name'),
    col('amount', 'amount received, in dollars'),
    col('method', 'etransfer, cash, cheque or card'),
    ADDED_BY,
    CONFIRMED,
  ],
};
const DEPOSITS: FileSpec = {
  name: 'deposits.csv',
  about: 'Deposits taken from clients, by the date received. A deposit applied to an invoice also shows in payments.csv.',
  columns: [
    col('received_date', 'the date the deposit was received'),
    col('client', 'the client name'),
    col('job', 'the job name, if any'),
    col('amount', 'amount received, in dollars'),
    col('method', 'etransfer, cash, cheque or card'),
    col('applied_to_invoice', 'the invoice number it was applied to, blank if not applied yet'),
    ADDED_BY,
    CONFIRMED,
  ],
};
const EXPENSES: FileSpec = {
  name: 'expenses.csv',
  about: 'Business expenses dated in the period.',
  columns: [
    col('expense_date', 'the date on the receipt'),
    col('category', 'the expense category'),
    col('seller', 'who was paid'),
    col('seller_gst_number', "the seller's GST/HST number, if recorded"),
    col('job', 'the job name, if any'),
    col('paid_to', 'the subcontractor paid, if any'),
    col('total', 'total paid including tax, in dollars'),
    col('tax_paid', 'GST/HST paid, in dollars'),
    col('tax_claimed_back', 'the part of tax_paid counted as claimed back (input tax credit), in dollars'),
    col('paid_personally', '"yes" when paid with a personal card or cash, not the business account'),
    col('receipt', 'the receipt photo in this zip, blank if none'),
    ADDED_BY,
    CONFIRMED,
  ],
};
const TRIPS: FileSpec = {
  name: 'trips.csv',
  about: 'Business driving, by trip date.',
  columns: [
    col('trip_date', 'the date of the trip'),
    col('job', 'the job name, if any'),
    col('km', 'kilometres driven'),
    col('value', 'what the trip is worth at the CRA per-km rate for that year, in CAD (the rate drops after 5,000 km in a year, counted from January 1)'),
    col('note', 'your note'),
    ADDED_BY,
    CONFIRMED,
  ],
};
const SUBCONTRACTORS: FileSpec = {
  name: 'subcontractors.csv',
  about:
    'Totals paid to each subcontractor for each calendar year the period touches (whole years, for T5018 slips).',
  columns: [
    col('year', 'the calendar year'),
    col('name', 'the subcontractor'),
    col('total_ex_tax', 'paid in the year before GST/HST, in dollars'),
    col('total_incl_tax', 'paid in the year including GST/HST, in dollars'),
    col('needs_t5018_slip', '"yes" when total_ex_tax is over $500'),
  ],
};
const HST: FileSpec = {
  name: 'hst-summary.csv',
  about: 'The GST/HST summary for the period, the same numbers as the Reports page.',
  columns: [
    col('from', 'first day of the period'),
    col('to', 'last day of the period'),
    col('sales', 'sales before tax on sent, part paid and paid invoices, in dollars'),
    col('tax_collected', 'GST/HST charged on those invoices, in dollars'),
    col('tax_claimed_back', 'GST/HST paid on expenses that counts as claimed back, in dollars'),
    col('net_tax', 'tax_collected minus tax_claimed_back, in dollars. Below zero means a refund'),
    col('unconfirmed_entries', 'how many counted invoices and expenses were added by AI and not yet confirmed'),
    col('supported', `"no" when ${APP_NAME} cannot work out this summary for your business yet`),
    col('reason', 'why it is not supported (quick_method or exempt_sales), blank otherwise'),
    col('message', 'the plain-words reason, blank otherwise'),
    col('before_books_start', `"yes" when the period starts before your books began in ${APP_NAME}, so totals may be incomplete`),
  ],
};
export const PACK_FILES: FileSpec[] = [INVOICES, PAYMENTS, DEPOSITS, EXPENSES, TRIPS, SUBCONTRACTORS, HST];

const header = (f: FileSpec) => csvHeader(f.columns.map((c) => c.name));
const confirmed = (r: { confirmed_at: string | null }) => yesNo(r.confirmed_at !== null);

async function* csv<T>(spec: FileSpec, rows: T[], map: (r: T) => Cell[]): AsyncIterable<string> {
  yield header(spec);
  for (const r of rows) yield csvRow(map(r));
}

function packReadme(company: CompanyRow, from: string, to: string): string {
  const out = [
    `${APP_NAME} bookkeeper pack`,
    `Business: ${company.name}`,
    `Period: ${from} to ${to}`,
    '',
    NOTICE,
    '',
    'Money is in Canadian dollars with two decimals. Dates are YYYY-MM-DD. Removed entries are left out.',
    'Text that starts with =, +, - or @ has a single quote mark added in front so a spreadsheet does not run it.',
    '',
    'Files:',
    '',
  ];
  for (const f of PACK_FILES) {
    out.push(`${f.name}: ${f.about}`);
    for (const c of f.columns) out.push(`  ${c.name}: ${c.about}`);
    out.push('');
  }
  out.push('receipts/: the receipt photo of each expense in expenses.csv that has one, named by the expense.');
  out.push('README.txt: this file.');
  return out.join(EOL) + EOL;
}

export async function buildPack(
  cdb: CompanyDb,
  env: Env,
  company: CompanyRow,
  from: string,
  to: string,
): Promise<ReadableStream<Uint8Array>> {
  return zipStream(async (zip) => {
    const invoices = await cdb.all<{
      number: string; issue_date: string; client: string; job: string | null; status: string; subtotal_cents: number;
      tax_label: string; tax_bp: number; tax_cents: number; total_cents: number;
    }>(
      `SELECT d.number, d.issue_date, c.name AS client, j.name AS job, d.status, d.subtotal_cents, d.tax_label, d.tax_bp,
         d.tax_cents, d.total_cents
       FROM documents d
       JOIN contacts c ON c.id = d.client_id AND c.company_id = ?1
       LEFT JOIN jobs j ON j.id = d.job_id AND j.company_id = ?1
       WHERE d.company_id = ?1 AND d.kind = 'invoice' AND d.issue_date >= ?2 AND d.issue_date <= ?3
       ORDER BY d.issue_date, d.number`,
      from,
      to,
    );
    await zip.text(INVOICES.name, csv(INVOICES, invoices, (r) => [
      r.number, r.issue_date, r.client, r.job, r.status, money(r.subtotal_cents), r.tax_label, percent(r.tax_bp),
      money(r.tax_cents), money(r.total_cents),
    ]));

    const payments = await cdb.all<{
      paid_date: string; number: string; client: string; amount_cents: number; method: string; entered_by: string;
      confirmed_at: string | null;
    }>(
      `SELECT p.paid_date, d.number, c.name AS client, p.amount_cents, p.method, p.entered_by, p.confirmed_at
       FROM payments p
       JOIN documents d ON d.id = p.document_id AND d.company_id = ?1
       JOIN contacts c ON c.id = d.client_id AND c.company_id = ?1
       WHERE p.company_id = ?1 AND p.removed_at IS NULL AND p.paid_date >= ?2 AND p.paid_date <= ?3
       ORDER BY p.paid_date, p.rowid`,
      from,
      to,
    );
    await zip.text(PAYMENTS.name, csv(PAYMENTS, payments, (r) => [
      r.paid_date, r.number, r.client, money(r.amount_cents), r.method, r.entered_by, confirmed(r),
    ]));

    const deposits = await cdb.all<{
      received_date: string; client: string; job: string | null; amount_cents: number; method: string;
      applied: string | null; entered_by: string; confirmed_at: string | null;
    }>(
      `SELECT x.received_date, c.name AS client, j.name AS job, x.amount_cents, x.method, d.number AS applied,
         x.entered_by, x.confirmed_at
       FROM deposits x
       JOIN contacts c ON c.id = x.client_id AND c.company_id = ?1
       LEFT JOIN jobs j ON j.id = x.job_id AND j.company_id = ?1
       LEFT JOIN documents d ON d.id = x.applied_document_id AND d.company_id = ?1
       WHERE x.company_id = ?1 AND x.removed_at IS NULL AND x.received_date >= ?2 AND x.received_date <= ?3
       ORDER BY x.received_date, x.rowid`,
      from,
      to,
    );
    await zip.text(DEPOSITS.name, csv(DEPOSITS, deposits, (r) => [
      r.received_date, r.client, r.job, money(r.amount_cents), r.method, r.applied, r.entered_by, confirmed(r),
    ]));

    // From January 1 of the first year, so each trip's value knows the km already driven that year.
    const allTrips = await cdb.all<{
      trip_date: string; job: string | null; km_tenths: number; note: string | null; entered_by: string;
      confirmed_at: string | null;
    }>(
      `SELECT t.trip_date, j.name AS job, t.km_tenths, t.note, t.entered_by, t.confirmed_at
       FROM trips t LEFT JOIN jobs j ON j.id = t.job_id AND j.company_id = ?1
       WHERE t.company_id = ?1 AND t.removed_at IS NULL AND t.trip_date >= ?2 AND t.trip_date <= ?3
       ORDER BY t.trip_date, t.rowid`,
      `${from.slice(0, 4)}-01-01`,
      to,
    );
    // A trip's value is the year's value after it minus the value before it, so the values add up
    // to the yearly figure exactly, whichever side of 5,000 km a trip falls.
    const sofar = new Map<number, number>();
    const trips = allTrips.map((r) => {
      const y = Number(r.trip_date.slice(0, 4));
      const before = sofar.get(y) ?? 0;
      sofar.set(y, before + r.km_tenths);
      const value = mileageValueCents(before + r.km_tenths, y, company.province) - mileageValueCents(before, y, company.province);
      return { ...r, value };
    }).filter((r) => r.trip_date >= from);
    await zip.text(TRIPS.name, csv(TRIPS, trips, (r) => [
      r.trip_date, r.job, km(r.km_tenths), money(r.value), r.note, r.entered_by, confirmed(r),
    ]));

    const subRows: { year: number; name: string; ex: number; incl: number; slip: boolean }[] = [];
    for (let y = Number(from.slice(0, 4)); y <= Number(to.slice(0, 4)); y++) {
      for (const s of await subTotals(cdb, y)) {
        subRows.push({ year: y, name: s.name, ex: s.totalExTaxCents, incl: s.totalCents, slip: s.needsSlip });
      }
    }
    await zip.text(SUBCONTRACTORS.name, csv(SUBCONTRACTORS, subRows, (r) => [
      r.year, r.name, money(r.ex), money(r.incl), yesNo(r.slip),
    ]));

    const s = await hstSummary(cdb, company, from, to);
    await zip.text(HST.name, csv(HST, [s], (r) => [
      from, to, money(r.salesCents), money(r.taxCollectedCents), money(r.itcCents), money(r.netCents), r.unconfirmedCount,
      yesNo(r.supported), r.reason ?? '', r.reason ? MESSAGES[r.reason] : '', yesNo(r.beforeBooksStart),
    ]));

    // Receipts before expenses.csv, so the CSV can name each file with the extension it was stored as.
    const expenses = await cdb.all<{
      id: string; expense_date: string; category: string; seller_name: string | null; seller_gst_number: string | null;
      job: string | null; paid_to: string | null; total_cents: number; tax_paid_cents: number; paid_personally: number;
      receipt_key: string | null; entered_by: string; confirmed_at: string | null;
    }>(
      `SELECT e.id, e.expense_date, e.category, e.seller_name, e.seller_gst_number, j.name AS job, c.name AS paid_to,
         e.total_cents, e.tax_paid_cents, e.paid_personally, e.receipt_key, e.entered_by, e.confirmed_at
       FROM expenses e
       LEFT JOIN jobs j ON j.id = e.job_id AND j.company_id = ?1
       LEFT JOIN contacts c ON c.id = e.paid_to_contact_id AND c.company_id = ?1
       WHERE e.company_id = ?1 AND e.removed_at IS NULL AND e.expense_date >= ?2 AND e.expense_date <= ?3
       ORDER BY e.expense_date, e.created_at, e.id`,
      from,
      to,
    );
    const files = await addReceipts(zip, env.RECEIPTS, cdb.companyId, expenses);
    await zip.text(EXPENSES.name, csv(EXPENSES, expenses, (r) => [
      r.expense_date, r.category, r.seller_name, r.seller_gst_number, r.job, r.paid_to, money(r.total_cents),
      money(r.tax_paid_cents),
      money(isExpenseCategory(r.category)
        ? itcCents({ taxPaidCents: r.tax_paid_cents, category: r.category }, taxable(company, r.expense_date))
        : 0),
      yesNo(r.paid_personally === 1), files.get(r.id) ?? '', r.entered_by, confirmed(r),
    ]));

    await zip.text('README.txt', [packReadme(company, from, to)]);
  });
}

// Adds receipts/{expenseId}.{ext} for each row with a receipt, one R2 object at a time.
// Returns the file name used for each expense id.
async function addReceipts(
  zip: ZipWriter,
  bucket: R2Bucket,
  companyId: string,
  rows: { id: string; receipt_key: string | null }[],
): Promise<Map<string, string>> {
  const names = new Map<string, string>();
  for (const r of rows) {
    if (!r.receipt_key || !r.receipt_key.startsWith(receiptPrefix(companyId))) continue;
    const obj = await bucket.get(r.receipt_key);
    if (!obj) continue;
    const name = `receipts/${r.id}.${extOf(obj)}`;
    await zip.stream(name, obj.body);
    names.set(r.id, name);
  }
  return names;
}

// ---- the full download ----

export interface FullTable {
  table: string;
  file: string;
  columns: readonly string[];
  // Columns left out on purpose (a test checks every other column is listed).
  omit?: readonly string[];
}

// companies is read from the company row passed in (it has no company_id column).
const COMPANY_COLUMNS = [
  'id', 'name', 'province', 'gst_number', 'gst_registered', 'hst_filing', 'uses_quick_method', 'all_sales_taxable',
  'logo_key', 'year_end_month', 'country', 'currency', 'distance_unit', 'created_at', 'gst_registered_from',
  'books_start', 'time_zone', 'address_line1', 'address_line2', 'city', 'postal_code', 'phone', 'email', 'payment_note',
  'next_invoice_number', 'next_quote_number',
] as const;

export const FULL_TABLES: readonly FullTable[] = [
  { table: 'companies', file: 'company.csv', columns: COMPANY_COLUMNS },
  {
    table: 'contacts', file: 'contacts.csv',
    columns: ['id', 'company_id', 'name', 'phone', 'email', 'province', 'country', 'business_number', 'type', 'created_at',
      'address_line1', 'address_line2', 'city', 'postal_code'],
  },
  { table: 'jobs', file: 'jobs.csv', columns: ['id', 'company_id', 'name', 'client_id', 'address', 'province', 'status', 'created_at'] },
  {
    table: 'documents', file: 'documents.csv',
    columns: ['id', 'company_id', 'client_id', 'job_id', 'kind', 'number', 'status', 'issue_date', 'due_date', 'tax_province',
      'tax_label', 'tax_bp', 'subtotal_cents', 'tax_cents', 'total_cents', 'notes', 'entered_by', 'confirmed_at', 'created_at'],
    // The client link token works like a password to the document page.
    omit: ['public_token'],
  },
  {
    table: 'document_lines', file: 'document_lines.csv',
    columns: ['id', 'company_id', 'document_id', 'position', 'description', 'qty_hundredths', 'unit_cents', 'line_cents'],
  },
  {
    table: 'payments', file: 'payments.csv',
    columns: ['id', 'company_id', 'document_id', 'amount_cents', 'paid_date', 'method', 'entered_by', 'confirmed_at', 'removed_at'],
  },
  {
    table: 'deposits', file: 'deposits.csv',
    columns: ['id', 'company_id', 'client_id', 'job_id', 'amount_cents', 'received_date', 'method', 'applied_document_id',
      'applied_payment_id', 'entered_by', 'confirmed_at', 'removed_at'],
  },
  {
    table: 'expenses', file: 'expenses.csv',
    columns: ['id', 'company_id', 'job_id', 'paid_to_contact_id', 'expense_date', 'category', 'total_cents', 'tax_paid_cents',
      'seller_name', 'seller_gst_number', 'paid_personally', 'receipt_key', 'receipt_bytes', 'entered_by', 'confirmed_at',
      'created_at', 'removed_at'],
  },
  {
    table: 'trips', file: 'trips.csv',
    columns: ['id', 'company_id', 'job_id', 'trip_date', 'km_tenths', 'note', 'entered_by', 'confirmed_at', 'removed_at'],
  },
  {
    table: 'audit_log', file: 'audit_log.csv',
    columns: ['id', 'company_id', 'at', 'actor', 'user_id', 'entity', 'entity_id', 'action', 'before_json', 'after_json'],
  },
  { table: 'backup_log', file: 'backup_log.csv', columns: ['id', 'company_id', 'sent_at', 'bytes', 'ok'] },
];

// One table's rows for this company, a page at a time, as CSV text.
async function* tableCsv(cdb: CompanyDb, t: FullTable): AsyncIterable<string> {
  yield csvHeader(t.columns);
  // Table and column names come from FULL_TABLES above, never from input.
  const sql = `SELECT ${t.columns.join(', ')} FROM ${t.table} WHERE company_id = ?1 ORDER BY rowid LIMIT ${PAGE} OFFSET ?2`;
  for (let offset = 0; ; offset += PAGE) {
    const rows = await cdb.all<Record<string, Cell>>(sql, offset);
    let chunk = '';
    for (const r of rows) chunk += csvRow(t.columns.map((c) => r[c]));
    if (chunk) yield chunk;
    if (rows.length < PAGE) return;
  }
}

function fullReadme(company: CompanyRow): string {
  return [
    `${APP_NAME}: all records for ${company.name}`,
    '',
    'One CSV file per kind of record, with every column as stored. Money columns ending in _cents are in cents',
    '(11300 is $113.00). Rates ending in _bp are in hundredths of a percent (1300 is 13%). Removed entries are',
    'included, with the time they were removed in removed_at.',
    '',
    ...FULL_TABLES.map((t) => `${t.file}: ${t.columns.join(', ')}`),
    'receipts/: every receipt photo, named by the expense id (removed expenses too, until they are erased).',
    'logo: your logo, if you added one.',
    '',
  ].join(EOL);
}

export async function buildFullDownload(cdb: CompanyDb, env: Env, company: CompanyRow): Promise<ReadableStream<Uint8Array>> {
  if (company.id !== cdb.companyId) throw new Error('company mismatch');
  return zipStream(async (zip) => {
    for (const t of FULL_TABLES) {
      if (t.table === 'companies') {
        const row = company as unknown as Record<string, Cell>;
        await zip.text(t.file, [csvHeader(t.columns), csvRow(t.columns.map((c) => row[c]))]);
      } else await zip.text(t.file, tableCsv(cdb, t));
    }
    for (let offset = 0; ; offset += PAGE) {
      const rows = await cdb.all<{ id: string; receipt_key: string | null }>(
        `SELECT id, receipt_key FROM expenses WHERE company_id = ?1 AND receipt_key IS NOT NULL ORDER BY rowid LIMIT ${PAGE} OFFSET ?2`,
        offset,
      );
      await addReceipts(zip, env.RECEIPTS, cdb.companyId, rows);
      if (rows.length < PAGE) break;
    }
    if (company.logo_key && company.logo_key === logoKey(company.id)) {
      const obj = await env.RECEIPTS.get(company.logo_key);
      if (obj) await zip.stream(`logo.${extOf(obj)}`, obj.body);
    }
    await zip.text('README.txt', [fullReadme(company)]);
  });
}
