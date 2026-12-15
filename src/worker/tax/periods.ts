// GST/HST filing periods. Monthly periods are calendar months; quarterly and annual periods line
// up with the fiscal year end (year_end_month, default December). A return is due on the last
// day of the month after the period (monthly, quarterly) or of the third month after (annual).
// Periods run from the later of books_start and the registration date through today; the first
// one may start before books_start (reports flag that with beforeBooksStart). They also start
// early enough to hold the first invoice sent with tax (`firstTaxed`), and a company that is not
// registered any more still has periods from that invoice on: that tax is still owed.

export interface PeriodCompany {
  gst_registered: number;
  gst_registered_from: string | null;
  books_start: string | null;
  hst_filing: 'monthly' | 'quarterly' | 'annual';
  year_end_month: number | null;
  created_at: string;
}

export interface HstPeriod {
  from: string;
  to: string;
  dueDate: string;
}

const LENGTH = { monthly: 1, quarterly: 3, annual: 12 } as const;

// Months counted from year 0: 12 * year + (0..11).
const monthIndex = (date: string) => Number(date.slice(0, 4)) * 12 + Number(date.slice(5, 7)) - 1;
const pad = (n: number, w = 2) => String(n).padStart(w, '0');

const firstDay = (m: number) => `${pad(Math.floor(m / 12), 4)}-${pad((m % 12) + 1)}-01`;
function lastDay(m: number): string {
  const y = Math.floor(m / 12);
  const mm = (m % 12) + 1;
  const days = new Date(Date.UTC(y, mm, 0)).getUTCDate();
  return `${pad(y, 4)}-${pad(mm)}-${pad(days)}`;
}

export function hstPeriods(company: PeriodCompany, today: string, firstTaxed: string | null = null): HstPeriod[] {
  let start: string | null = null;
  if (company.gst_registered === 1) {
    const dates = [company.books_start, company.gst_registered_from].filter((d): d is string => !!d);
    start = dates.length > 0 ? dates.reduce((a, b) => (a > b ? a : b)) : company.created_at.slice(0, 10);
  }
  if (firstTaxed !== null && (start === null || firstTaxed < start)) start = firstTaxed;
  if (start === null || start > today) return [];

  const len = LENGTH[company.hst_filing];
  const yearEnd = (company.year_end_month ?? 12) - 1; // 0-based month index within the year
  const dueAfter = company.hst_filing === 'annual' ? 3 : 1;

  // The end month of the period that holds `start`: the first month at or after it that is a
  // whole number of periods away from the year end.
  const s = monthIndex(start);
  let end = s + ((((yearEnd - s) % len) + len) % len);
  const last = monthIndex(today);
  const out: HstPeriod[] = [];
  for (; end - len + 1 <= last; end += len) {
    out.push({ from: firstDay(end - len + 1), to: lastDay(end), dueDate: lastDay(end + dueAfter) });
  }
  return out.reverse();
}
