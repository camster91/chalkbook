// Money and quantities at the MCP boundary. An AI sends and reads dollar strings ("113.50");
// the services work in integer cents. Cents never cross the MCP boundary.

// Up to ten digits of dollars, either plain ("1234") or grouped in threes ("1,234"), then an
// optional one or two digit fraction. No sign, symbol, exponent, spaces or leading dot.
const DOLLARS = /^(?:\d{1,10}|\d{1,3}(?:,\d{3}){1,3})(?:\.\d{1,2})?$/;

/** "113" -> 11300, "113.5" -> 11350, "1,234.50" -> 123450. Anything else throws Error('bad_amount'). */
export function parseDollarString(s: string): number {
  if (typeof s !== 'string' || !DOLLARS.test(s)) throw new Error('bad_amount');
  const [whole, frac = ''] = s.replace(/,/g, '').split('.');
  if (whole.length > 10) throw new Error('bad_amount');
  return Number(whole) * 100 + Number(frac.padEnd(2, '0'));
}

/**
 * A decimal string with up to `places` decimals as an integer count of 1/10^places:
 * parseDecimal("1.5", 2) -> 150 (quantity in hundredths), parseDecimal("12.3", 1) -> 123 (km in tenths).
 */
export function parseDecimal(s: string, places: 1 | 2): number {
  if (typeof s !== 'string' || !new RegExp(`^\\d{1,9}(?:\\.\\d{1,${places}})?$`).test(s)) throw new Error('bad_amount');
  const [whole, frac = ''] = s.split('.');
  return Number(whole) * 10 ** places + Number(frac.padEnd(places, '0'));
}

/** 11350 -> "113.50", 7 -> "0.07", -550 -> "-5.50". No symbol and no commas. */
export function formatDollars(cents: number): string {
  const sign = cents < 0 ? '-' : '';
  const s = String(Math.abs(cents)).padStart(3, '0');
  return `${sign}${s.slice(0, -2)}.${s.slice(-2)}`;
}

/** Hundredths without trailing zeros: 150 -> "1.5", 200 -> "2". */
export function formatHundredths(n: number): string {
  const s = String(n).padStart(3, '0');
  const frac = s.slice(-2).replace(/0+$/, '');
  return `${s.slice(0, -2)}${frac ? `.${frac}` : ''}`;
}

/** Tenths with one decimal always: 125 -> "12.5", 0 -> "0.0". */
export function formatTenths(n: number): string {
  const s = String(n).padStart(2, '0');
  return `${s.slice(0, -1)}.${s.slice(-1)}`;
}

// Keys the services use for integer money and measures, and their names at the MCP boundary.
const RENAMES: Record<string, string> = {
  unitCents: 'unitPrice',
  lineCents: 'amount',
  cents: 'amount',
  firstCents: 'firstRatePerKm',
  afterCents: 'afterRatePerKm',
  qtyHundredths: 'quantity',
  kmTenths: 'km',
  taxBp: 'taxRate',
};

function outKey(k: string): string {
  if (k in RENAMES) return RENAMES[k];
  return k.replace(/(Cents|Hundredths|Tenths|Bp)$/, '');
}

function outValue(k: string, v: unknown): unknown {
  if (typeof v !== 'number') return v;
  if (k.endsWith('Cents') || k === 'cents') return formatDollars(v);
  if (k.endsWith('Hundredths')) return formatHundredths(v);
  if (k.endsWith('Tenths')) return formatTenths(v);
  if (k.endsWith('Bp')) return `${formatHundredths(v)}%`;
  return v;
}

/**
 * A service result made ready for an AI: every *Cents number becomes a two-decimal dollar string
 * under the name without "Cents" (totalCents -> total), quantities and km become decimal strings
 * and basis points a percent. Works through nested objects and arrays (history rows included).
 */
export function toAiShape(v: unknown): unknown {
  if (Array.isArray(v)) return v.map(toAiShape);
  if (v && typeof v === 'object') {
    const out: Record<string, unknown> = {};
    for (const [k, x] of Object.entries(v)) {
      const isMeasure = /(Cents|Hundredths|Tenths|Bp)$/.test(k) || k === 'cents';
      out[isMeasure ? outKey(k) : k] = isMeasure ? outValue(k, x) : toAiShape(x);
    }
    return out;
  }
  return v;
}
