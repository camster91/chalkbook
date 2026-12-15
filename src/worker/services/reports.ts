// Reports: the GST/HST summary for a period, filing periods, subcontractor totals and cash flow.
import { bad, isFail, type Fail } from '../company-fields';
import type { CompanyRow } from '../company';
import { APP_NAME } from '../../shared/brand';
import { hstPeriods, type HstPeriod } from '../tax/periods';
import { firstTaxedInvoiceDate, hstSummary, type HstSummary, type UnsupportedReason } from '../tax/summary';
import { subTotals, type SubTotal } from '../tax/t5018';
import type { CompanyDb } from '../tenant';
import { listUnconfirmed } from './confirm';
import { costsBetween, incomeBetween } from './income';
import { checkDate, companyToday } from './ledger';
import { tripsSummary, type TripSummary } from './trips';
import { fail, ok, type Result } from './types';

type Query = Record<string, string | undefined>;

export const MESSAGES: Record<UnsupportedReason, string> = {
  quick_method: `${APP_NAME} does not support the Quick Method yet.`,
  exempt_sales: `${APP_NAME} does not support sales with no GST/HST yet.`,
};

// ---- month arithmetic on YYYY-MM-DD strings ----

const pad = (n: number, w = 2) => String(n).padStart(w, '0');
const monthIndex = (date: string) => Number(date.slice(0, 4)) * 12 + Number(date.slice(5, 7)) - 1;
const monthKey = (m: number) => `${pad(Math.floor(m / 12), 4)}-${pad((m % 12) + 1)}`;
export const firstOfMonth = (m: number) => `${monthKey(m)}-01`;
export function lastOfMonth(m: number): string {
  const days = new Date(Date.UTC(Math.floor(m / 12), (m % 12) + 1, 0)).getUTCDate();
  return `${monthKey(m)}-${pad(days)}`;
}
export { monthIndex };

// ---- GST/HST ----

export function checkPeriod(q: Query): { from: string; to: string } | Fail {
  const from = checkDate(q.from, 'from');
  if (isFail(from)) return from;
  const to = checkDate(q.to, 'to');
  if (isFail(to)) return to;
  if (from > to) return bad('to', 'before_from');
  return { from, to };
}

export type HstReport = HstSummary & { from: string; to: string; message: string | null };

// GET /api/reports/hst?from=&to=
export async function hstReport(cdb: CompanyDb, company: CompanyRow, query: Query): Promise<Result<HstReport>> {
  const p = checkPeriod(query);
  if (isFail(p)) return fail(p);
  const s = await hstSummary(cdb, company, p.from, p.to);
  return ok({ from: p.from, to: p.to, ...s, message: s.reason ? MESSAGES[s.reason] : null });
}

// GET /api/reports/hst/periods: newest first, "today" in the company time zone.
export async function listHstPeriods(cdb: CompanyDb, company: CompanyRow, now: Date = new Date()): Promise<HstPeriod[]> {
  return hstPeriods(company, companyToday(company, now), await firstTaxedInvoiceDate(cdb));
}

// Tax to set aside: the net for the current filing period, never below zero. Zero when there is
// no period or the method is not supported (hstSummary returns zeros then).
export async function hstSetAsideCents(cdb: CompanyDb, company: CompanyRow, now: Date = new Date()): Promise<number> {
  const current = (await listHstPeriods(cdb, company, now))[0];
  if (!current) return 0;
  const s = await hstSummary(cdb, company, current.from, current.to);
  return Math.max(0, s.netCents);
}

// ---- subcontractors ----

// GET /api/reports/subs?year=YYYY
export async function subsReport(cdb: CompanyDb, _company: CompanyRow, query: Query): Promise<Result<SubTotal[]>> {
  const y = query.year;
  if (typeof y !== 'string' || !/^\d{4}$/.test(y) || Number(y) < 2000 || Number(y) > 2099) return fail(bad('year'));
  return ok(await subTotals(cdb, Number(y)));
}

// ---- year end ----

export interface YearReport {
  year: number;
  from: string;
  to: string;
  // Before tax (income.ts).
  incomeCents: number;
  // The GST/HST part of payments received in the year (cash basis). Not the GST/HST summary's
  // taxCollectedCents, which counts tax on invoices by issue date.
  taxInPaymentsCents: number;
  expensesCents: number;
  profitCents: number;
  mileage: TripSummary;
  subs: SubTotal[];
  unconfirmedCount: number;
  beforeBooksStart: boolean;
}

// GET /api/reports/year?year=YYYY: one calendar year (sole proprietors always use the calendar
// year; mileage rates and T5018 slips go by it too).
export async function yearReport(cdb: CompanyDb, company: CompanyRow, query: Query): Promise<Result<YearReport>> {
  const y = query.year;
  if (typeof y !== 'string' || !/^\d{4}$/.test(y) || Number(y) < 2000 || Number(y) > 2099) return fail(bad('year'));
  const from = `${y}-01-01`;
  const to = `${y}-12-31`;
  const [income, expensesCents, mileage, subs, unconfirmed] = await Promise.all([
    incomeBetween(cdb, from, to),
    costsBetween(cdb, company, from, to),
    tripsSummary(cdb, company, { year: y }),
    subTotals(cdb, Number(y)),
    listUnconfirmed(cdb),
  ]);
  if (!mileage.ok) return mileage;
  return ok({
    year: Number(y), from, to,
    incomeCents: income.incomeCents,
    taxInPaymentsCents: income.taxCollectedCents,
    expensesCents,
    profitCents: income.incomeCents - expensesCents,
    mileage: mileage.value,
    subs,
    unconfirmedCount: unconfirmed.length,
    beforeBooksStart: company.books_start !== null && from < company.books_start,
  });
}

// ---- cash flow ----

const CASHFLOW_MONTHS = ['3', '6', '12'];

export interface CashflowRow {
  month: string;
  inCents: number;
  outCents: number;
}

// GET /api/cashflow?months=3|6|12 (default 6): exactly that many months, oldest first, ending with
// this month. In is payments by paid date, out is expenses by expense date; removed rows never count.
export async function cashflow(cdb: CompanyDb, company: CompanyRow, query: Query, now: Date = new Date()): Promise<Result<CashflowRow[]>> {
  const months = query.months ?? '6';
  if (!CASHFLOW_MONTHS.includes(months)) return fail(bad('months'));
  const n = Number(months);
  const end = monthIndex(companyToday(company, now));
  const start = end - n + 1;
  const from = firstOfMonth(start);
  const to = lastOfMonth(end);
  const [ins, outs] = await Promise.all([
    cdb.all<{ m: string; cents: number }>(
      `SELECT substr(paid_date, 1, 7) AS m, SUM(amount_cents) AS cents FROM payments
       WHERE company_id = ?1 AND removed_at IS NULL AND paid_date >= ?2 AND paid_date <= ?3 GROUP BY m`,
      from,
      to,
    ),
    cdb.all<{ m: string; cents: number }>(
      `SELECT substr(expense_date, 1, 7) AS m, SUM(total_cents) AS cents FROM expenses
       WHERE company_id = ?1 AND removed_at IS NULL AND expense_date >= ?2 AND expense_date <= ?3 GROUP BY m`,
      from,
      to,
    ),
  ]);
  const inBy = new Map(ins.map((r) => [r.m, r.cents]));
  const outBy = new Map(outs.map((r) => [r.m, r.cents]));
  const rows: CashflowRow[] = [];
  for (let m = start; m <= end; m++) {
    const key = monthKey(m);
    rows.push({ month: key, inCents: inBy.get(key) ?? 0, outCents: outBy.get(key) ?? 0 });
  }
  return ok(rows);
}
