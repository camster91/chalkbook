// Display formats for money, rates and quantities, shared by the client page and the PDF.

const group = (digits: string) => digits.replace(/\B(?=(\d{3})+(?!\d))/g, ',');

/** 123456 -> "$1,234.56" (integer cents, no floats). */
export function formatCents(cents: number): string {
  const sign = cents < 0 ? '-' : '';
  const s = String(Math.abs(cents)).padStart(3, '0');
  return `${sign}$${group(s.slice(0, -2))}.${s.slice(-2)}`;
}

// Hundredths without trailing zeros: 150 -> "1.5", 100 -> "1", 1234 -> "12.34".
function hundredths(n: number): string {
  const s = String(n).padStart(3, '0');
  const frac = s.slice(-2).replace(/0+$/, '');
  return `${group(s.slice(0, -2))}${frac ? `.${frac}` : ''}`;
}

/** Basis points as a percent: 1300 -> "13%", 1475 -> "14.75%". */
export const formatRate = (bp: number) => `${hundredths(bp)}%`;

/** Quantity in hundredths: 150 -> "1.5". */
export const formatQty = (qtyHundredths: number) => hundredths(qtyHundredths);

/** Address lines with blanks left out. */
export function addressLines(a: {
  addressLine1: string | null;
  addressLine2: string | null;
  city: string | null;
  province: string | null;
  postalCode: string | null;
}): string[] {
  const cityLine = [a.city, a.province].filter(Boolean).join(', ');
  const last = [cityLine, a.postalCode].filter(Boolean).join('  ');
  return [a.addressLine1, a.addressLine2, last].filter((x): x is string => !!x);
}

const FULL_MONTHS = [
  'January', 'February', 'March', 'April', 'May', 'June',
  'July', 'August', 'September', 'October', 'November', 'December',
];

/** "2027-02-10" -> "February 10, 2027", split from the string so no time zone can move the day. */
export const humanDate = (d: string) => `${FULL_MONTHS[Number(d.slice(5, 7)) - 1]} ${Number(d.slice(8, 10))}, ${d.slice(0, 4)}`;
