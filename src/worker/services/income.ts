// Income and costs before tax, for job profit and the Overview tiles.
//
// - Income before tax: each payment counts for the share of it that is not GST/HST, worked out on
//   the invoice it pays: amount x subtotal / total, in integer cents rounded half up. A deposit
//   counts once it is applied (it is then a payment on an invoice); a held deposit counts nowhere.
//   A $0 invoice has no payments, so a total of 0 adds nothing.
// - GST/HST collected: payment amount minus that share.
// - Costs before tax: the expense total minus the GST/HST that can be claimed back on it (the
//   company is registered on the expense date; meals: half the tax, rounded half up, as itcCents).
//   The rest of the tax is a real cost and counts.
// - Profit: income before tax minus costs before tax.
//
// Removed payments and expenses never count. Values stay far inside SQLite's 64-bit integers:
// documents and payments are capped at $10 million (ledger.ts MAX_AMOUNT_CENTS), and
// amount x subtotal x 2 stays below 9.2e18 for anything under about $30 million.
import type { CompanyRow } from '../company';
import type { CompanyDb } from '../tenant';

/** SQL: the pre-tax part of payment `p` on document `d`, rounded half up. */
export const preTaxPayment = (p: string, d: string) =>
  `(CASE WHEN ${d}.total_cents <= 0 THEN 0
     ELSE (${p}.amount_cents * ${d}.subtotal_cents * 2 + ${d}.total_cents) / (2 * ${d}.total_cents) END)`;

/** SQL: the pre-tax cost of expense `e`; `fromParam` is the ?N holding claimableFrom(company). */
export const preTaxExpense = (e: string, fromParam: string) =>
  `(${e}.total_cents - CASE WHEN ${e}.expense_date < ${fromParam} THEN 0
     WHEN ${e}.category = 'meals' THEN (${e}.tax_paid_cents + 1) / 2 ELSE ${e}.tax_paid_cents END)`;

/** The first date tax paid on expenses can be claimed back; a date no expense reaches when not
 * registered. A registered company with no date on file is taxed throughout (as taxable() says). */
export const claimableFrom = (company: Pick<CompanyRow, 'gst_registered' | 'gst_registered_from'>) =>
  company.gst_registered !== 1 ? '9999-12-31' : (company.gst_registered_from ?? '0000-01-01');

/** The same rule in TypeScript, for tests and one-off sums: round half up of amount x subtotal / total. */
export function preTaxShare(amountCents: number, subtotalCents: number, totalCents: number): number {
  if (totalCents <= 0) return 0;
  const t = BigInt(totalCents);
  return Number((BigInt(amountCents) * BigInt(subtotalCents) * 2n + t) / (2n * t));
}

/** Payments by paid date, from and to inclusive: income before tax and the GST/HST in them. */
export async function incomeBetween(cdb: CompanyDb, from: string, to: string): Promise<{ incomeCents: number; taxCollectedCents: number }> {
  const r = await cdb.first<{ income: number; paid: number }>(
    `SELECT COALESCE(SUM(${preTaxPayment('p', 'd')}), 0) AS income, COALESCE(SUM(p.amount_cents), 0) AS paid
     FROM payments p JOIN documents d ON d.id = p.document_id AND d.company_id = ?1
     WHERE p.company_id = ?1 AND p.removed_at IS NULL AND p.paid_date >= ?2 AND p.paid_date <= ?3`,
    from,
    to,
  );
  const income = r?.income ?? 0;
  return { incomeCents: income, taxCollectedCents: (r?.paid ?? 0) - income };
}

/** Expenses by expense date, from and to inclusive, before tax. */
export async function costsBetween(cdb: CompanyDb, company: CompanyRow, from: string, to: string): Promise<number> {
  const r = await cdb.first<{ n: number }>(
    `SELECT COALESCE(SUM(${preTaxExpense('e', '?4')}), 0) AS n FROM expenses e
     WHERE e.company_id = ?1 AND e.removed_at IS NULL AND e.expense_date >= ?2 AND e.expense_date <= ?3`,
    from,
    to,
    claimableFrom(company),
  );
  return r?.n ?? 0;
}
