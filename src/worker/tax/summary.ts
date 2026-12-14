// GST/HST summary for a period: what the owner files.
// - Sales and tax collected: invoices sent, partial or paid whose issue date is in the period and
//   on or after the registration date (owed by invoice date, paid or not). Tax collected is the tax stored on each invoice, never
//   worked out again from rates. Drafts, voids and quotes never count.
// - Tax claimed back: itcCents() on each non-removed expense dated in the period, only where tax
//   applied on its date (see eligibility.ts).
// - Not registered: zeros, supported. Quick Method or sales with no GST/HST: zeros, not supported.
// - unconfirmedCount: how many of the counted invoices and expenses an AI added and no person
//   has confirmed yet. It is reported in every case.
import type { CompanyRow } from '../company';
import type { CompanyDb } from '../tenant';
import { taxable } from './eligibility';
import { isExpenseCategory, itcCents } from './itc';

// The invoices that count as sales, for SQL on the documents table (no alias).
export const COUNTED_INVOICE = `kind = 'invoice' AND status IN ('sent', 'partial', 'paid')`;

export type UnsupportedReason = 'quick_method' | 'exempt_sales';

export interface HstSummary {
  salesCents: number;
  taxCollectedCents: number;
  itcCents: number;
  netCents: number;
  unconfirmedCount: number;
  supported: boolean;
  reason: UnsupportedReason | null;
  beforeBooksStart: boolean;
}

export function unsupportedReason(company: CompanyRow): UnsupportedReason | null {
  if (company.uses_quick_method === 1) return 'quick_method';
  if (company.all_sales_taxable === 0) return 'exempt_sales';
  return null;
}

// `from` and `to` are checked YYYY-MM-DD dates, from <= to.
export async function hstSummary(cdb: CompanyDb, company: CompanyRow, from: string, to: string): Promise<HstSummary> {
  const beforeBooksStart = company.books_start !== null && from < company.books_start;
  const counts = await cdb.first<{ n: number }>(
    `SELECT (SELECT COUNT(*) FROM documents WHERE company_id = ?1 AND ${COUNTED_INVOICE}
               AND issue_date >= ?2 AND issue_date <= ?3 AND confirmed_at IS NULL)
          + (SELECT COUNT(*) FROM expenses WHERE company_id = ?1 AND removed_at IS NULL
               AND expense_date >= ?2 AND expense_date <= ?3 AND confirmed_at IS NULL) AS n`,
    from,
    to,
  );
  const unconfirmedCount = counts?.n ?? 0;
  const zeros = { salesCents: 0, taxCollectedCents: 0, itcCents: 0, netCents: 0, unconfirmedCount, beforeBooksStart };
  if (company.gst_registered !== 1) return { ...zeros, supported: true, reason: null };
  const reason = unsupportedReason(company);
  if (reason) return { ...zeros, supported: false, reason };

  // Sales count only from the registration date: invoices before it carry no tax and belong to no
  // return. A period that straddles the date starts there (later than `to` gives no rows).
  const reg = company.gst_registered_from;
  const salesFrom = reg !== null && reg > from ? reg : from;
  const sales = await cdb.first<{ sales: number; tax: number }>(
    `SELECT COALESCE(SUM(subtotal_cents), 0) AS sales, COALESCE(SUM(tax_cents), 0) AS tax FROM documents
     WHERE company_id = ?1 AND ${COUNTED_INVOICE} AND issue_date >= ?2 AND issue_date <= ?3`,
    salesFrom,
    to,
  );
  const expenses = await cdb.all<{ expense_date: string; category: string; tax_paid_cents: number }>(
    `SELECT expense_date, category, tax_paid_cents FROM expenses
     WHERE company_id = ?1 AND removed_at IS NULL AND expense_date >= ?2 AND expense_date <= ?3 AND tax_paid_cents > 0`,
    from,
    to,
  );
  let itc = 0;
  for (const e of expenses) {
    if (!isExpenseCategory(e.category)) continue;
    itc += itcCents({ taxPaidCents: e.tax_paid_cents, category: e.category }, taxable(company, e.expense_date));
  }
  const salesCents = sales?.sales ?? 0;
  const taxCollectedCents = sales?.tax ?? 0;
  return {
    salesCents,
    taxCollectedCents,
    itcCents: itc,
    netCents: taxCollectedCents - itc,
    unconfirmedCount,
    supported: true,
    reason: null,
    beforeBooksStart,
  };
}
