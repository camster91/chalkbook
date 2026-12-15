// Money in the web app is integer cents. These two helpers never use float arithmetic on an amount:
// the dollars and cents are split with integer maths and joined as text.

const groupThousands = (digits: string) => digits.replace(/\B(?=(\d{3})+(?!\d))/g, ',');

/** 123450 -> "$1,234.50", -500 -> "-$5.00" (en-CA). */
export function formatCents(cents: number): string {
  if (!Number.isSafeInteger(cents)) throw new RangeError('formatCents needs integer cents');
  const abs = Math.abs(cents);
  const dollars = Math.floor(abs / 100);
  const rest = abs % 100;
  return `${cents < 0 ? '-' : ''}$${groupThousands(String(dollars))}.${String(rest).padStart(2, '0')}`;
}

// Up to 12 whole digits, either plain or grouped with commas, then up to two decimals.
const AMOUNT = /^\$?(\d{1,12}|\d{1,3}(?:,\d{3}){1,3})(?:\.(\d{1,2}))?$/;

/** "12.5" -> 1250, "1,234" -> 123400; anything else (letters, a minus, 3 decimals) -> null. */
export function parseDollars(input: string): number | null {
  // French Canadian style: "1 234,50 $" means 1234.50. Spaces may group thousands, a trailing $
  // is fine, and a comma followed by one or two final digits (with no period) is the decimal mark.
  let t = input.trim().replace(/\s*\$$/, '');
  if (/^\$?\d{1,3}(?:[ \u00a0\u202f]\d{3})+(?:[.,]\d{1,2})?$/.test(t)) t = t.replace(/[ \u00a0\u202f]/g, '');
  if (!t.includes('.') && /^\$?\d+,\d{1,2}$/.test(t)) t = t.replace(',', '.');
  const m = AMOUNT.exec(t);
  if (!m) return null;
  const whole = m[1].replace(/,/g, '');
  if (whole.length > 12) return null;
  return Number(whole) * 100 + Number((m[2] ?? '').padEnd(2, '0'));
}
