// CRA per-km automobile rates. Distances are in tenths of a km, money in cents.
import { assertCount } from './calc';
import type { Province } from './rates';

interface KmRate {
  firstCents: number;
  afterCents: number;
}

// First 5,000 km, then after. Territories get 4 cents more. Sources in docs/tax-rules.md.
const RATES_BY_YEAR: Record<number, { standard: KmRate; territory: KmRate }> = {
  2025: { standard: { firstCents: 72, afterCents: 66 }, territory: { firstCents: 76, afterCents: 70 } },
  2026: { standard: { firstCents: 73, afterCents: 67 }, territory: { firstCents: 77, afterCents: 71 } },
};

const LATEST_YEAR = Math.max(...Object.keys(RATES_BY_YEAR).map(Number));
const TERRITORIES: readonly Province[] = ['NT', 'NU', 'YT'];
const FIRST_TIER_TENTHS = 50000; // 5,000 km

/** The rate for a year and province. A year not in the table uses the latest year and says so in rateYear. */
export function kmRate(year: number, province: Province): { firstCents: number; afterCents: number; rateYear: number } {
  if (typeof year !== 'number' || !Number.isInteger(year)) throw new RangeError('year must be an integer');
  const rateYear = year in RATES_BY_YEAR ? year : LATEST_YEAR;
  const row = RATES_BY_YEAR[rateYear]!;
  const r = TERRITORIES.includes(province) ? row.territory : row.standard;
  return { firstCents: r.firstCents, afterCents: r.afterCents, rateYear };
}

/** Value of the year's km (in tenths) at CRA rates, rounded half up to the cent once at the end. */
export function mileageValueCents(kmTenthsInYear: number, year: number, province: Province): number {
  assertCount(kmTenthsInYear, 'kmTenthsInYear');
  const { firstCents, afterCents } = kmRate(year, province);
  const first = Math.min(kmTenthsInYear, FIRST_TIER_TENTHS);
  const rest = kmTenthsInYear - first;
  // tenths of a km x cents per km = tenths of a cent; divide by 10, half up.
  return Math.floor((first * firstCents + rest * afterCents + 5) / 10);
}
