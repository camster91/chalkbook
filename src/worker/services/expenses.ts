import { auditStatement } from '../audit';
import { bad, isFail, type Fail } from '../company-fields';
import type { CompanyRow } from '../company';
import { sniffImage } from '../logo';
import { taxable } from '../tax/eligibility';
import { isExpenseCategory, itcCents, receiptFlags, type ExpenseCategory } from '../tax/itc';
import { newId, type CompanyDb } from '../tenant';
import { checkAmount, checkDate } from './ledger';
import { dateFilters, jobFilter, jobProblem, optId, optText, subProblem } from './links';
import { aiClears, conflict, fail, notFound, ok, type Actor, type Result, type WriteHooks } from './types';

const MAX_SELLER = 200;
const GST_NUMBER = /^\d{9}RT\d{4}$/;

export const MAX_RECEIPT_BYTES = 2 * 1024 * 1024;
export const DEFAULT_STORAGE_LIMIT = 1_000_000_000;
export const receiptKey = (companyId: string, expenseId: string) => `receipts/${companyId}/${expenseId}`;

export interface ExpenseRow {
  id: string;
  job_id: string | null;
  paid_to_contact_id: string | null;
  expense_date: string;
  category: ExpenseCategory;
  total_cents: number;
  tax_paid_cents: number;
  seller_name: string | null;
  seller_gst_number: string | null;
  paid_personally: number;
  receipt_key: string | null;
  receipt_bytes: number;
  entered_by: 'user' | 'ai';
  confirmed_at: string | null;
  created_at: string;
  removed_at: string | null;
  duplicate_of: string | null;
}

export function expenseJson(r: ExpenseRow, company: CompanyRow) {
  const flags: ('needs_gst_number' | 'possible_duplicate')[] = receiptFlags({
    totalCents: r.total_cents,
    taxPaidCents: r.tax_paid_cents,
    sellerGstNumber: r.seller_gst_number,
  });
  if (r.duplicate_of) flags.push('possible_duplicate');
  return {
    id: r.id,
    jobId: r.job_id,
    paidToContactId: r.paid_to_contact_id,
    expenseDate: r.expense_date,
    category: r.category,
    totalCents: r.total_cents,
    taxPaidCents: r.tax_paid_cents,
    itcCents: isExpenseCategory(r.category) ? itcCents({ taxPaidCents: r.tax_paid_cents, category: r.category }, taxable(company, r.expense_date)) : 0,
    sellerName: r.seller_name,
    sellerGstNumber: r.seller_gst_number,
    paidPersonally: r.paid_personally === 1,
    hasReceipt: r.receipt_key !== null,
    receiptBytes: r.receipt_bytes,
    flags,
    enteredBy: r.entered_by,
    confirmedAt: r.confirmed_at,
    createdAt: r.created_at,
    removedAt: r.removed_at,
  };
}
export type ExpenseOut = ReturnType<typeof expenseJson>;

// Another non-removed expense of this company with the same seller (trimmed, lower case), date and total.
const DUPLICATE_OF = `(SELECT x.id FROM expenses x
    WHERE x.company_id = ?1 AND x.id <> e.id AND x.removed_at IS NULL AND e.seller_name IS NOT NULL
      AND LOWER(TRIM(x.seller_name)) = LOWER(TRIM(e.seller_name))
      AND x.expense_date = e.expense_date AND x.total_cents = e.total_cents
    ORDER BY x.created_at, x.id LIMIT 1)`;

const SELECT_EXPENSE = `SELECT e.id, e.job_id, e.paid_to_contact_id, e.expense_date, e.category, e.total_cents,
    e.tax_paid_cents, e.seller_name, e.seller_gst_number, e.paid_personally, e.receipt_key, e.receipt_bytes,
    e.entered_by, e.confirmed_at, e.created_at, e.removed_at, ${DUPLICATE_OF} AS duplicate_of
  FROM expenses e`;

function getRow(cdb: CompanyDb, id: string): Promise<ExpenseRow | null> {
  return cdb.first<ExpenseRow>(`${SELECT_EXPENSE} WHERE e.company_id = ?1 AND e.id = ?2`, id);
}

async function view(cdb: CompanyDb, company: CompanyRow, id: string): Promise<ExpenseOut> {
  return expenseJson((await getRow(cdb, id))!, company);
}

export async function getExpense(cdb: CompanyDb, company: CompanyRow, id: string): Promise<Result<ExpenseOut>> {
  const row = await getRow(cdb, id);
  return row ? ok(expenseJson(row, company)) : notFound;
}

export async function listExpenses(
  cdb: CompanyDb,
  company: CompanyRow,
  query: Record<string, string | undefined>,
): Promise<Result<ExpenseOut[]>> {
  const params: unknown[] = [];
  const where = ['e.company_id = ?1', 'e.removed_at IS NULL'];
  const job = jobFilter(query, 'e.job_id', params);
  if (isFail(job)) return fail(job);
  if (job) where.push(job);
  const dates = dateFilters(query, 'e.expense_date', params);
  if (isFail(dates)) return fail(dates);
  where.push(...dates);
  if (query.paidToContactId !== undefined) {
    if (query.paidToContactId === '' || query.paidToContactId.length > 100) return fail(bad('paidToContactId'));
    params.push(query.paidToContactId);
    where.push(`e.paid_to_contact_id = ?${params.length + 1}`);
  }
  if (query.category !== undefined) {
    if (!isExpenseCategory(query.category)) return fail(bad('category'));
    params.push(query.category);
    where.push(`e.category = ?${params.length + 1}`);
  }
  // Optional limit, 1 to 50 (the Overview's recent activity asks for 5). No limit lists them all.
  let limit = '';
  if (query.limit !== undefined) {
    if (!/^\d{1,2}$/.test(query.limit) || Number(query.limit) < 1 || Number(query.limit) > 50) return fail(bad('limit'));
    params.push(Number(query.limit));
    limit = ` LIMIT ?${params.length + 1}`;
  }
  const rows = await cdb.all<ExpenseRow>(
    `${SELECT_EXPENSE} WHERE ${where.join(' AND ')} ORDER BY e.expense_date DESC, e.created_at DESC, e.id${limit}`,
    ...params,
  );
  return ok(rows.map((r) => expenseJson(r, company)));
}

// ---- input ----

interface Checked {
  expenseDate: string;
  category: ExpenseCategory;
  totalCents: number;
  taxPaidCents: number;
  sellerName: string | null;
  sellerGstNumber: string | null;
  jobId: string | null;
  paidToContactId: string | null;
  paidPersonally: boolean;
}

// Validates the whole set of values (for PATCH, the stored values with the body laid over them).
async function check(cdb: CompanyDb, b: Record<string, unknown>): Promise<Checked | Fail> {
  const expenseDate = checkDate(b.expenseDate, 'expenseDate');
  if (isFail(expenseDate)) return expenseDate;
  // The category is checked before itcCents is ever called with it.
  if (!isExpenseCategory(b.category)) return bad('category');
  const totalCents = checkAmount(b.totalCents, 'totalCents');
  if (isFail(totalCents)) return totalCents;
  const taxRaw = b.taxPaidCents === undefined ? 0 : b.taxPaidCents;
  if (typeof taxRaw !== 'number' || !Number.isSafeInteger(taxRaw) || taxRaw < 0 || taxRaw > totalCents) return bad('taxPaidCents');
  const sellerName = optText(b.sellerName, 'sellerName', MAX_SELLER);
  if (isFail(sellerName)) return sellerName;
  let sellerGstNumber: string | null = null;
  if (b.sellerGstNumber !== undefined && b.sellerGstNumber !== null) {
    if (typeof b.sellerGstNumber !== 'string') return bad('sellerGstNumber');
    const n = b.sellerGstNumber.replace(/\s/g, '');
    if (n !== '') {
      if (!GST_NUMBER.test(n)) return bad('sellerGstNumber');
      sellerGstNumber = n;
    }
  }
  const jobId = optId(b.jobId, 'jobId');
  if (isFail(jobId)) return jobId;
  const paidToContactId = optId(b.paidToContactId, 'paidToContactId');
  if (isFail(paidToContactId)) return paidToContactId;
  if (b.paidPersonally !== undefined && typeof b.paidPersonally !== 'boolean') return bad('paidPersonally');
  const problem = (await jobProblem(cdb, jobId)) ?? (await subProblem(cdb, paidToContactId));
  if (problem) return problem;
  return {
    expenseDate, category: b.category, totalCents, taxPaidCents: taxRaw, sellerName, sellerGstNumber, jobId,
    paidToContactId, paidPersonally: b.paidPersonally === true,
  };
}

const isObject = (v: unknown): v is Record<string, unknown> => typeof v === 'object' && v !== null && !Array.isArray(v);

const auditView = (v: Checked) => ({ ...v });

function storedValues(r: ExpenseRow): Record<string, unknown> {
  return {
    expenseDate: r.expense_date, category: r.category, totalCents: r.total_cents, taxPaidCents: r.tax_paid_cents,
    sellerName: r.seller_name, sellerGstNumber: r.seller_gst_number, jobId: r.job_id,
    paidToContactId: r.paid_to_contact_id, paidPersonally: r.paid_personally === 1,
  };
}

const FIELDS = Object.keys({
  expenseDate: 0, category: 0, totalCents: 0, taxPaidCents: 0, sellerName: 0, sellerGstNumber: 0, jobId: 0,
  paidToContactId: 0, paidPersonally: 0,
});

// ---- create ----

export async function createExpense(
  cdb: CompanyDb,
  company: CompanyRow,
  input: unknown,
  actor: Actor,
  now: Date = new Date(),
): Promise<Result<ExpenseOut>> {
  if (!isObject(input)) return fail(bad('body'));
  if (input.confirmDuplicate !== undefined && typeof input.confirmDuplicate !== 'boolean') return fail(bad('confirmDuplicate'));
  const v = await check(cdb, input);
  if (isFail(v)) return fail(v);

  if (actor.actor === 'ai' && input.confirmDuplicate !== true && v.sellerName !== null) {
    const dup = await cdb.first<{ id: string }>(
      `SELECT id FROM expenses WHERE company_id = ?1 AND removed_at IS NULL AND seller_name IS NOT NULL
         AND LOWER(TRIM(seller_name)) = LOWER(?2) AND expense_date = ?3 AND total_cents = ?4
       ORDER BY created_at, id LIMIT 1`,
      v.sellerName,
      v.expenseDate,
      v.totalCents,
    );
    if (dup) return conflict('possible_duplicate', dup.id);
  }

  const id = newId();
  const at = now.toISOString();
  await cdb.batch([
    {
      sql: `INSERT INTO expenses (id, company_id, job_id, paid_to_contact_id, expense_date, category, total_cents,
          tax_paid_cents, seller_name, seller_gst_number, paid_personally, entered_by, confirmed_at, created_at)
        VALUES (?2, ?1, ?3, ?4, ?5, ?6, ?7, ?8, ?9, ?10, ?11, ?12, ?13, ?14)`,
      params: [
        id, v.jobId, v.paidToContactId, v.expenseDate, v.category, v.totalCents, v.taxPaidCents, v.sellerName,
        v.sellerGstNumber, v.paidPersonally ? 1 : 0, actor.actor, actor.actor === 'user' ? at : null, at,
      ],
    },
    auditStatement({ ...actor, entity: 'expense', entityId: id, action: 'create', after: auditView(v) }),
  ]);
  return ok(await view(cdb, company, id));
}

// ---- update, remove, restore ----

// The write's guard fails (NOT NULL) when the expense was removed after it was read.
const isRemovedGuard = (e: unknown) =>
  e instanceof Error && /NOT NULL constraint failed: expenses\.(expense_date|receipt_bytes)\b/.test(e.message);

export async function updateExpense(
  cdb: CompanyDb,
  company: CompanyRow,
  id: string,
  input: unknown,
  actor: Actor,
  hooks: WriteHooks = {},
): Promise<Result<ExpenseOut>> {
  const row = await getRow(cdb, id);
  if (!row) return notFound;
  if (!isObject(input)) return fail(bad('body'));
  if (row.removed_at) return conflict('removed');
  const merged = storedValues(row);
  for (const k of FIELDS) if (Object.prototype.hasOwnProperty.call(input, k)) merged[k] = input[k];
  const v = await check(cdb, merged);
  if (isFail(v)) return fail(v);
  await hooks.beforeWrite?.();
  try {
    await cdb.batch([
      {
        // Guard: a removed expense makes the whole batch fail, so no audit row says "update".
        sql: `UPDATE expenses SET job_id = ?3, paid_to_contact_id = ?4,
            expense_date = CASE WHEN removed_at IS NULL THEN ?5 ELSE NULL END, category = ?6,
            total_cents = ?7, tax_paid_cents = ?8, seller_name = ?9, seller_gst_number = ?10, paid_personally = ?11${aiClears(actor)}
          WHERE company_id = ?1 AND id = ?2`,
        params: [
          id, v.jobId, v.paidToContactId, v.expenseDate, v.category, v.totalCents, v.taxPaidCents, v.sellerName,
          v.sellerGstNumber, v.paidPersonally ? 1 : 0,
        ],
      },
      auditStatement({
        ...actor, entity: 'expense', entityId: id, action: 'update', before: storedValues(row), after: auditView(v),
      }),
    ]);
  } catch (e) {
    if (isRemovedGuard(e)) return conflict('removed');
    throw e;
  }
  return ok(await view(cdb, company, id));
}

// DELETE marks the expense removed. Its receipt stays in R2 until a later purge.
export async function removeExpense(cdb: CompanyDb, company: CompanyRow, id: string, actor: Actor, now: Date = new Date()): Promise<Result<ExpenseOut>> {
  const row = await getRow(cdb, id);
  if (!row) return notFound;
  if (row.removed_at) return conflict('already_removed');
  await cdb.batch([
    { sql: `UPDATE expenses SET removed_at = ?3 WHERE company_id = ?1 AND id = ?2 AND removed_at IS NULL`, params: [id, now.toISOString()] },
    auditStatement({ ...actor, entity: 'expense', entityId: id, action: 'delete', before: expenseJson(row, company) }),
  ]);
  return ok(await view(cdb, company, id));
}

export async function restoreExpense(cdb: CompanyDb, company: CompanyRow, id: string, actor: Actor): Promise<Result<ExpenseOut>> {
  const row = await getRow(cdb, id);
  if (!row) return notFound;
  if (!row.removed_at) return conflict('not_removed');
  await cdb.batch([
    { sql: `UPDATE expenses SET removed_at = NULL WHERE company_id = ?1 AND id = ?2 AND removed_at IS NOT NULL`, params: [id] },
    auditStatement({ ...actor, entity: 'expense', entityId: id, action: 'restore', after: { removedAt: null } }),
  ]);
  return ok(await view(cdb, company, id));
}

// ---- receipts ----

export interface ReceiptOptions extends WriteHooks {
  bucket: R2Bucket;
  limitBytes?: number;
}

// PUT /api/expenses/:id/receipt. `read` returns the body's bytes, or null when it is over the cap.
// The object is written only after every check passes; if the database write then fails the
// new object is removed again (or the old one put back) and the error goes on up.
export async function attachReceipt(
  cdb: CompanyDb,
  company: CompanyRow,
  id: string,
  input: { read: () => Promise<Uint8Array | null> },
  actor: Actor,
  opts: ReceiptOptions,
): Promise<Result<ExpenseOut>> {
  const row = await getRow(cdb, id);
  if (!row) return notFound;
  if (row.removed_at) return conflict('removed');
  const bytes = await input.read();
  if (!bytes) return fail({ status: 413, error: 'too_large' });
  if (bytes.length > MAX_RECEIPT_BYTES) return fail({ status: 413, error: 'too_large' });
  const type = sniffImage(bytes);
  if (!type) return fail({ status: 415, error: 'unsupported_type' });

  // Removed expenses are counted: their receipts still use space until they are purged.
  const used = await cdb.first<{ n: number }>(`SELECT COALESCE(SUM(receipt_bytes), 0) AS n FROM expenses WHERE company_id = ?1`);
  if ((used?.n ?? 0) - row.receipt_bytes + bytes.length > (opts.limitBytes ?? DEFAULT_STORAGE_LIMIT)) {
    return fail({ status: 413, error: 'storage_full' });
  }

  const key = receiptKey(cdb.companyId, id);
  const old = row.receipt_key ? await opts.bucket.get(row.receipt_key) : null;
  const oldBytes = old ? new Uint8Array(await old.arrayBuffer()) : null;
  const oldType = old?.httpMetadata?.contentType;
  await opts.beforeWrite?.();
  await opts.bucket.put(key, bytes, { httpMetadata: { contentType: type } });
  try {
    await cdb.batch([
      {
        // Guard: a removed expense fails the batch; the old object is put back below.
        sql: `UPDATE expenses SET receipt_key = ?3, receipt_bytes = CASE WHEN removed_at IS NULL THEN ?4 ELSE NULL END
          WHERE company_id = ?1 AND id = ?2`,
        params: [id, key, bytes.length],
      },
      auditStatement({
        ...actor, entity: 'expense', entityId: id, action: 'update',
        before: { receiptBytes: row.receipt_bytes }, after: { receiptType: type, receiptBytes: bytes.length },
      }),
    ]);
  } catch (e) {
    if (oldBytes) await opts.bucket.put(key, oldBytes, { httpMetadata: { contentType: oldType } });
    else await opts.bucket.delete(key);
    if (isRemovedGuard(e)) return conflict('removed');
    throw e;
  }
  return ok(await view(cdb, company, id));
}

// GET /api/expenses/:id/receipt. A removed expense's receipt stays readable so restoring loses nothing.
export async function readReceipt(cdb: CompanyDb, id: string, bucket: R2Bucket): Promise<Result<R2ObjectBody>> {
  const row = await cdb.first<{ receipt_key: string | null }>(`SELECT receipt_key FROM expenses WHERE company_id = ?1 AND id = ?2`, id);
  if (!row?.receipt_key) return notFound;
  const obj = await bucket.get(row.receipt_key);
  return obj ? ok(obj) : notFound;
}
