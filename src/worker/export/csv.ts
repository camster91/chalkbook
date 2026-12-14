// CSV writing for the exports. Text goes through escapeCsvCell (always quoted, formula-looking
// text prefixed with '). Numbers we produce ourselves (money, rates, counts) are written bare so
// a spreadsheet reads them as numbers; they never come from user text.
import { escapeCsvCell } from '../csv';

export const EOL = '\n';

// A value written as-is, unquoted. Only for strings this code builds from numbers.
export class Bare {
  constructor(readonly value: string) {}
}

export type Cell = string | number | null | undefined | Bare;

// Integer cents to dollars with exactly two decimals, with integer maths only.
export function dollars(cents: number): string {
  if (!Number.isSafeInteger(cents)) throw new Error('cents must be a safe integer');
  const sign = cents < 0 ? '-' : '';
  const abs = Math.abs(cents);
  return `${sign}${Math.trunc(abs / 100)}.${String(abs % 100).padStart(2, '0')}`;
}

export const money = (cents: number) => new Bare(dollars(cents));
// Basis points as a percent with two decimals (1300 -> 13.00): the same shape as cents.
export const percent = (bp: number) => new Bare(dollars(bp));
// Tenths of a kilometre as km with one decimal (1255 -> 125.5).
export const km = (tenths: number) => new Bare(`${Math.trunc(tenths / 10)}.${tenths % 10}`);
export const yesNo = (v: boolean) => (v ? 'yes' : 'no');

function cell(v: Cell): string {
  if (v instanceof Bare) return v.value;
  if (typeof v === 'number') {
    if (!Number.isFinite(v)) throw new Error('bad number');
    return String(v);
  }
  return escapeCsvCell(v);
}

export function csvRow(cells: Cell[]): string {
  return cells.map(cell).join(',') + EOL;
}

// Header names are fixed identifiers in this code, written unquoted.
export function csvHeader(columns: readonly string[]): string {
  return columns.join(',') + EOL;
}
