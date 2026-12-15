// Province and territory codes, and the tax rate for each on a given date.
export const PROVINCES = ['AB', 'BC', 'MB', 'NB', 'NL', 'NS', 'NT', 'NU', 'ON', 'PE', 'QC', 'SK', 'YT'] as const;

export type Province = (typeof PROVINCES)[number];

export function isProvince(v: unknown): v is Province {
  return typeof v === 'string' && (PROVINCES as readonly string[]).includes(v);
}

/** Provinces where Chalkbook charges and tracks GST only (PST/QST are not handled). */
export const GST_ONLY_NOTICE_PROVINCES: Province[] = ['BC', 'MB', 'QC', 'SK'];

export interface TaxRate {
  label: 'HST' | 'GST';
  bp: number;
}

interface RateRow extends TaxRate {
  province: Province;
  /** First day the rate applies, YYYY-MM-DD, inclusive. */
  from: string;
  /** Last day the rate applies, YYYY-MM-DD, inclusive. Open-ended when missing. */
  to?: string;
}

// Basis points: 1300 = 13%. Sources and check dates are in docs/tax-rules.md.
// A date before a province's first row has no rate here and throws.
const RATES: readonly RateRow[] = [
  { province: 'ON', from: '2010-07-01', label: 'HST', bp: 1300 },
  { province: 'NB', from: '2016-10-01', label: 'HST', bp: 1500 },
  { province: 'NL', from: '2016-07-01', label: 'HST', bp: 1500 },
  { province: 'PE', from: '2016-10-01', label: 'HST', bp: 1500 },
  { province: 'NS', from: '2010-07-01', to: '2025-03-31', label: 'HST', bp: 1500 },
  { province: 'NS', from: '2025-04-01', label: 'HST', bp: 1400 },
  // BC ran HST until 2013-03-31, which is not a pinned value, so its GST row starts after it.
  { province: 'BC', from: '2013-04-01', label: 'GST', bp: 500 },
  ...(['AB', 'MB', 'NT', 'NU', 'QC', 'SK', 'YT'] as const).map(
    (province): RateRow => ({ province, from: '2008-01-01', label: 'GST', bp: 500 }),
  ),
];

const DATE_RE = /^\d{4}-\d{2}-\d{2}$/;

/** The tax rate for a province on a date (YYYY-MM-DD, compared as text). Throws RangeError('no rate for date'). */
export function rateFor(province: Province, onDate: string): TaxRate {
  if (typeof onDate === 'string' && DATE_RE.test(onDate)) {
    for (const r of RATES) {
      if (r.province === province && onDate >= r.from && (r.to === undefined || onDate <= r.to)) {
        return { label: r.label, bp: r.bp };
      }
    }
  }
  throw new RangeError('no rate for date');
}
