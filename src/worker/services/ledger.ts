// Pieces shared by documents, payments and deposits: money and date checks, the payment shape,
// and the one statement that sets an invoice's status from its payments.
import { MAX_AMOUNT_CENTS } from '../../shared/limits';
import { bad, type Fail } from '../company-fields';
import type { CompanyRow } from '../company';
import type { CompanyDb } from '../tenant';
import { isDate, timeZoneFor, todayIn } from '../timezone';

export const METHODS = ['etransfer', 'cash', 'cheque', 'card'] as const;
export type Method = (typeof METHODS)[number];

// Dates outside this range are refused: no rate history before it, and nothing sensible after.
const MIN_DATE = '2000-01-01';
const MAX_DATE = '2099-12-31';

export function checkDate(v: unknown, field: string): string | Fail {
  if (!isDate(v) || v < MIN_DATE || v > MAX_DATE) return bad(field);
  return v;
}

// $10 million (src/shared/limits.ts). Keeps the pre-tax income sums (income.ts) inside SQLite's
// 64-bit integers.
export { MAX_AMOUNT_CENTS };

export function checkAmount(v: unknown, field = 'amountCents'): number | Fail {
  if (typeof v !== 'number' || !Number.isSafeInteger(v) || v <= 0) return bad(field);
  if (v > MAX_AMOUNT_CENTS) return bad(field, 'too_large');
  return v;
}

export function checkMethod(v: unknown): Method | Fail {
  return (METHODS as readonly unknown[]).includes(v) ? (v as Method) : bad('method');
}

export function addDays(date: string, days: number): string {
  return new Date(Date.parse(`${date}T00:00:00Z`) + days * 86_400_000).toISOString().slice(0, 10);
}

export const companyToday = (company: CompanyRow, now: Date = new Date()) =>
  todayIn(company.time_zone ?? timeZoneFor(company.province), now);

// Writes that depend on a row's current state make the batch fail when that state has changed
// since it was read, by setting a NOT NULL column to NULL. D1 runs a batch as one transaction,
// so the whole batch rolls back. The service then re-reads and reports what changed.
// Only the guard columns count, so any other NOT NULL failure still surfaces as an error.
export function isGuardError(e: unknown): boolean {
  return (
    e instanceof Error &&
    /NOT NULL constraint failed: (documents\.status|payments\.amount_cents|deposits\.amount_cents)\b/.test(e.message)
  );
}

const PAID = `(SELECT COALESCE(SUM(amount_cents), 0) FROM payments
   WHERE company_id = ?1 AND document_id = ?2 AND removed_at IS NULL)`;

// Sets an invoice's status from its non-removed payments: none is sent, some is partial, all is
// paid. Fails the batch (guard) when the payments exceed the total or the document is not an
// open or paid invoice, so a concurrent payment, void or restore can never overpay.
export function statusStatement(documentId: string): { sql: string; params: unknown[] } {
  return {
    sql: `UPDATE documents SET status = CASE
        WHEN kind <> 'invoice' THEN NULL
        WHEN status NOT IN ('sent', 'partial', 'paid') THEN NULL
        WHEN ${PAID} > total_cents THEN NULL
        WHEN ${PAID} = 0 THEN 'sent'
        WHEN ${PAID} < total_cents THEN 'partial'
        ELSE 'paid' END
      WHERE company_id = ?1 AND id = ?2`,
    params: [documentId],
  };
}

export interface PaymentRow {
  id: string;
  document_id: string;
  amount_cents: number;
  paid_date: string;
  method: Method;
  entered_by: 'user' | 'ai';
  confirmed_at: string | null;
  removed_at: string | null;
  from_deposit: number;
}

export function paymentJson(r: PaymentRow) {
  return {
    id: r.id,
    documentId: r.document_id,
    amountCents: r.amount_cents,
    paidDate: r.paid_date,
    method: r.method,
    enteredBy: r.entered_by,
    confirmedAt: r.confirmed_at,
    removedAt: r.removed_at,
    fromDeposit: r.from_deposit > 0,
  };
}
export type PaymentOut = ReturnType<typeof paymentJson>;

const SELECT_PAYMENT = `SELECT p.id, p.document_id, p.amount_cents, p.paid_date, p.method, p.entered_by, p.confirmed_at,
    p.removed_at,
    (SELECT COUNT(*) FROM deposits dp WHERE dp.company_id = ?1 AND dp.applied_payment_id = p.id) AS from_deposit
  FROM payments p`;

export function getPaymentRow(cdb: CompanyDb, id: string): Promise<PaymentRow | null> {
  return cdb.first<PaymentRow>(`${SELECT_PAYMENT} WHERE p.company_id = ?1 AND p.id = ?2`, id);
}

// Non-removed payments on one document, oldest first.
export function listPaymentRows(cdb: CompanyDb, documentId: string): Promise<PaymentRow[]> {
  return cdb.all<PaymentRow>(
    `${SELECT_PAYMENT} WHERE p.company_id = ?1 AND p.document_id = ?2 AND p.removed_at IS NULL ORDER BY p.paid_date, p.rowid`,
    documentId,
  );
}

// The fields a payment check needs from its invoice.
export interface InvoiceBalance {
  id: string;
  kind: 'quote' | 'invoice';
  status: string;
  client_id: string;
  issue_date: string;
  total_cents: number;
  paid_cents: number;
}

export function getBalance(cdb: CompanyDb, documentId: string): Promise<InvoiceBalance | null> {
  return cdb.first<InvoiceBalance>(
    `SELECT d.id, d.kind, d.status, d.client_id, d.issue_date, d.total_cents,
       (SELECT COALESCE(SUM(p.amount_cents), 0) FROM payments p
          WHERE p.company_id = ?1 AND p.document_id = d.id AND p.removed_at IS NULL) AS paid_cents
     FROM documents d WHERE d.company_id = ?1 AND d.id = ?2`,
    documentId,
  );
}

export const acceptsPayments = (d: InvoiceBalance) => d.kind === 'invoice' && (d.status === 'sent' || d.status === 'partial');

// Why a payment of `amount` cannot go on this document, or null if it can.
export function paymentProblem(d: InvoiceBalance, amount: number): Fail | null {
  if (!acceptsPayments(d)) return { status: 422, error: 'invalid_status' };
  if (amount > d.total_cents - d.paid_cents) return { status: 422, error: 'over_balance' };
  return null;
}

export function insertPayment(
  p: { id: string; documentId: string; amountCents: number; paidDate: string; method: Method },
  actor: { actor: 'user' | 'ai' },
  at: string,
): { sql: string; params: unknown[] } {
  return {
    sql: `INSERT INTO payments (id, company_id, document_id, amount_cents, paid_date, method, entered_by, confirmed_at)
     VALUES (?2, ?1, ?3, ?4, ?5, ?6, ?7, ?8)`,
    params: [p.id, p.documentId, p.amountCents, p.paidDate, p.method, actor.actor, actor.actor === 'user' ? at : null],
  };
}
