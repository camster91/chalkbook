// GET /api/overview?range=1|3|6: the Overview screen's numbers.
// - owedToYouCents: balance on invoices that are sent or partial.
// - overdueCents: the part of that on invoices shown as Overdue (due date before today).
// - depositsHeldCents: deposits not yet applied to an invoice.
// - income / expenses: payments by paid date and expenses by expense date, from the first day of
//   the month range-1 months back through today; prevCents is the range whole months before.
// - hstSetAsideCents: net GST/HST for the current filing period (see reports.ts).
// - unconfirmedCount: the length of the list to confirm (GET /api/unconfirmed).
// - smallSupplier: only for a company that is not registered.
// Removed rows never count. "Today" is in the company time zone.
import { bad } from '../company-fields';
import type { CompanyRow } from '../company';
import type { SmallSupplier } from '../tax/threshold';
import type { CompanyDb } from '../tenant';
import { listUnconfirmed } from './confirm';
import { companyToday } from './ledger';
import { firstOfMonth, hstSetAsideCents, lastOfMonth, monthIndex } from './reports';
import { smallSupplierFor } from './sales';
import { fail, ok, type Result } from './types';

const RANGES = ['1', '3', '6'];

export interface Overview {
  owedToYouCents: number;
  overdueCents: number;
  depositsHeldCents: number;
  income: { cents: number; prevCents: number };
  expenses: { cents: number; prevCents: number };
  hstSetAsideCents: number;
  unconfirmedCount: number;
  smallSupplier?: SmallSupplier;
}

const BALANCE = `(d.total_cents - (SELECT COALESCE(SUM(p.amount_cents), 0) FROM payments p
    WHERE p.company_id = ?1 AND p.document_id = d.id AND p.removed_at IS NULL))`;

async function sumBetween(cdb: CompanyDb, table: 'payments' | 'expenses', from: string, to: string): Promise<number> {
  const [col, amount] = table === 'payments' ? ['paid_date', 'amount_cents'] : ['expense_date', 'total_cents'];
  const r = await cdb.first<{ n: number }>(
    `SELECT COALESCE(SUM(${amount}), 0) AS n FROM ${table}
     WHERE company_id = ?1 AND removed_at IS NULL AND ${col} >= ?2 AND ${col} <= ?3`,
    from,
    to,
  );
  return r?.n ?? 0;
}

export async function getOverview(
  cdb: CompanyDb,
  company: CompanyRow,
  query: Record<string, string | undefined>,
  now: Date = new Date(),
): Promise<Result<Overview>> {
  const range = query.range ?? '1';
  if (!RANGES.includes(range)) return fail(bad('range'));
  const n = Number(range);
  const today = companyToday(company, now);
  const m = monthIndex(today);
  const from = firstOfMonth(m - n + 1);
  const prevFrom = firstOfMonth(m - 2 * n + 1);
  const prevTo = lastOfMonth(m - n);

  const owed = await cdb.first<{ owed: number; overdue: number }>(
    `SELECT COALESCE(SUM(${BALANCE}), 0) AS owed,
       COALESCE(SUM(CASE WHEN d.due_date IS NOT NULL AND d.due_date < ?2 THEN ${BALANCE} ELSE 0 END), 0) AS overdue
     FROM documents d WHERE d.company_id = ?1 AND d.kind = 'invoice' AND d.status IN ('sent', 'partial')`,
    today,
  );
  const deposits = await cdb.first<{ n: number }>(
    `SELECT COALESCE(SUM(amount_cents), 0) AS n FROM deposits
     WHERE company_id = ?1 AND removed_at IS NULL AND applied_payment_id IS NULL`,
  );
  const [income, prevIncome, spent, prevSpent, setAside, unconfirmed, smallSupplier] = await Promise.all([
    sumBetween(cdb, 'payments', from, today),
    sumBetween(cdb, 'payments', prevFrom, prevTo),
    sumBetween(cdb, 'expenses', from, today),
    sumBetween(cdb, 'expenses', prevFrom, prevTo),
    hstSetAsideCents(cdb, company, now),
    listUnconfirmed(cdb),
    smallSupplierFor(cdb, company, now),
  ]);
  const out: Overview = {
    owedToYouCents: owed?.owed ?? 0,
    overdueCents: owed?.overdue ?? 0,
    depositsHeldCents: deposits?.n ?? 0,
    income: { cents: income, prevCents: prevIncome },
    expenses: { cents: spent, prevCents: prevSpent },
    hstSetAsideCents: setAside,
    unconfirmedCount: unconfirmed.length,
  };
  if (smallSupplier) out.smallSupplier = smallSupplier;
  return ok(out);
}
