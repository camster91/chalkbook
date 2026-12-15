// The small supplier check for a company that is not registered for GST/HST.
// Sales are invoice subtotals (sent, partial, paid) by issue date, in integer cents. Calendar quarters.
// - over_quarter: sales inside one calendar quarter pass $30,000; GST/HST is charged from the
//   sale that crossed.
// - over_four_quarters: the total of four consecutive calendar quarters ending at or before the
//   current one passes $30,000; GST/HST is charged from the day after the end of the month that
//   follows that quarter.
// When both have happened, the one with the earlier charge date is reported (on a tie,
// over_quarter): the duty to charge starts at the first crossing.
// - near: $25,000 or more in the last four quarters (this one included).
// registerBy is chargeFrom + 29 days. CRA counts the 29 days from the effective registration
// date; for over_four_quarters that can be the first sale after chargeFrom, so this date is the
// same or earlier (the safe side). Sources: docs/tax-rules.md.

export const SMALL_SUPPLIER_LIMIT_CENTS = 3_000_000;
export const NEAR_LIMIT_CENTS = 2_500_000;
const REGISTER_WITHIN_DAYS = 29;

export type SmallSupplierStatus = 'under' | 'near' | 'over_quarter' | 'over_four_quarters';

export interface SmallSupplier {
  thisQuarterCents: number;
  lastFourQuartersCents: number;
  status: SmallSupplierStatus;
  chargeFrom: string | null; // first date GST/HST must be charged
  registerBy: string | null; // chargeFrom + 29 days
}

const addDays = (date: string, days: number) =>
  new Date(Date.parse(`${date}T00:00:00Z`) + days * 86_400_000).toISOString().slice(0, 10);

// Quarter number counted from year 0: 4 * year + (0..3).
const quarterOf = (date: string) => Number(date.slice(0, 4)) * 4 + Math.floor((Number(date.slice(5, 7)) - 1) / 3);

// The first day of the second month after quarter q ends, i.e. the day after the end of the
// month that follows the quarter.
function dayAfterMonthAfter(q: number): string {
  const year = Math.floor(q / 4);
  const lastMonth = (q % 4) * 3 + 3; // 3, 6, 9 or 12
  const m = lastMonth + 2; // month after the following month, 1-based, may pass 12
  const y = year + Math.floor((m - 1) / 12);
  const mm = ((m - 1) % 12) + 1;
  return `${String(y).padStart(4, '0')}-${String(mm).padStart(2, '0')}-01`;
}

export function smallSupplierCheck(sales: { date: string; cents: number }[], asOf: string): SmallSupplier {
  const counted = sales.filter((s) => s.date <= asOf).sort((a, b) => (a.date < b.date ? -1 : a.date > b.date ? 1 : 0));
  const current = quarterOf(asOf);

  const byQuarter = new Map<number, number>();
  for (const s of counted) {
    const q = quarterOf(s.date);
    byQuarter.set(q, (byQuarter.get(q) ?? 0) + s.cents);
  }
  const inQuarter = (q: number) => byQuarter.get(q) ?? 0;
  const window = (end: number) => inQuarter(end - 3) + inQuarter(end - 2) + inQuarter(end - 1) + inQuarter(end);

  // Single quarter: the first sale whose quarter's running total passes the limit.
  let quarterCrossing: string | null = null;
  const running = new Map<number, number>();
  for (const s of counted) {
    const q = quarterOf(s.date);
    const total = (running.get(q) ?? 0) + s.cents;
    running.set(q, total);
    if (total > SMALL_SUPPLIER_LIMIT_CENTS) {
      quarterCrossing = s.date;
      break;
    }
  }

  // Four quarters: the earliest window (by its last quarter) whose total passes the limit.
  let fourCrossing: string | null = null;
  if (counted.length > 0) {
    for (let end = quarterOf(counted[0].date); end <= current; end++) {
      if (window(end) > SMALL_SUPPLIER_LIMIT_CENTS) {
        fourCrossing = dayAfterMonthAfter(end);
        break;
      }
    }
  }

  const thisQuarterCents = inQuarter(current);
  const lastFourQuartersCents = window(current);
  let status: SmallSupplierStatus;
  let chargeFrom: string | null = null;
  if (quarterCrossing !== null && (fourCrossing === null || quarterCrossing <= fourCrossing)) {
    status = 'over_quarter';
    chargeFrom = quarterCrossing;
  } else if (fourCrossing !== null) {
    status = 'over_four_quarters';
    chargeFrom = fourCrossing;
  } else {
    status = lastFourQuartersCents >= NEAR_LIMIT_CENTS ? 'near' : 'under';
  }
  return {
    thisQuarterCents,
    lastFourQuartersCents,
    status,
    chargeFrom,
    registerBy: chargeFrom === null ? null : addDays(chargeFrom, REGISTER_WITHIN_DAYS),
  };
}
