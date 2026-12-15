import { normalizeEmail } from './auth/magic';
import { isProvince, type Province } from './tax/rates';
import { isDate, isTimeZone } from './timezone';

// `message` is a plain sentence for the person (the app shows it as is; MCP tools pass it on).
export type Fail = { status: 422; error: string; field?: string; message?: string };

export const bad = (field: string, error = 'invalid_input'): Fail => ({ status: 422, error, field });
// A Fail has a numeric status and a string error; a record with its own `status` field
// (a job's 'quoted') has no `error`, so it is not mistaken for one.
export const isFail = (v: unknown): v is Fail =>
  typeof v === 'object' &&
  v !== null &&
  typeof (v as { status?: unknown }).status === 'number' &&
  typeof (v as { error?: unknown }).error === 'string';

export interface Fields {
  name: string;
  province: Province;
  gstRegistered: boolean;
  gstRegisteredFrom: string | null;
  gstNumber: string | null;
  hstFiling: 'monthly' | 'quarterly' | 'annual';
  usesQuickMethod: boolean;
  allSalesTaxable: boolean;
  yearEndMonth: number;
  timeZone: string;
  booksStart: string;
  addressLine1: string | null;
  addressLine2: string | null;
  city: string | null;
  postalCode: string | null;
  phone: string | null;
  email: string | null;
  paymentNote: string | null;
  nextInvoiceNumber: number;
  nextQuoteNumber: number;
}

// Optional text fields: field name -> longest allowed value. Blank or null clears the field.
const TEXT_LIMITS = {
  addressLine1: 200,
  addressLine2: 200,
  city: 200,
  postalCode: 12,
  phone: 40,
  paymentNote: 1000,
} as const;

const MAX_NUMBER = 999_999_999;

const tidyPostal = (t: string) => {
  const c = t.replace(/\s+/g, '').toUpperCase();
  return /^[A-Z]\d[A-Z]\d[A-Z]\d$/.test(c) ? `${c.slice(0, 3)} ${c.slice(3)}` : t;
};

// Validates the fields present in `body`. For setup (`partial` false) name, province and
// gstRegistered are required and the rest take defaults (the year end stays unset until Settings). The rule that
// registering needs a date depends on stored state, so the caller checks it.
export function parseFields(body: unknown, partial: boolean): Partial<Fields> | Fail {
  if (typeof body !== 'object' || body === null || Array.isArray(body)) return bad('body');
  const b = body as Record<string, unknown>;
  const out: Partial<Fields> = {};
  const has = (k: string) => b[k] !== undefined;

  if (has('province')) {
    if (b.province === 'QC') return { status: 422, error: 'quebec_unsupported', field: 'province' };
    if (!isProvince(b.province)) return bad('province');
    out.province = b.province;
  } else if (!partial) return bad('province');

  if (has('name')) {
    if (typeof b.name !== 'string' || !b.name.trim() || b.name.trim().length > 200) return bad('name');
    out.name = b.name.trim();
  } else if (!partial) return bad('name');

  if (has('gstRegistered')) {
    if (typeof b.gstRegistered !== 'boolean') return bad('gstRegistered');
    out.gstRegistered = b.gstRegistered;
  } else if (!partial) return bad('gstRegistered');

  if (has('gstRegisteredFrom')) {
    if (b.gstRegisteredFrom !== null && !isDate(b.gstRegisteredFrom)) return bad('gstRegisteredFrom');
    out.gstRegisteredFrom = b.gstRegisteredFrom;
  }

  if (has('gstNumber') && b.gstNumber !== null) {
    // GST/HST program account format only (e.g. 123456789RT0001). A bare 9-digit number is
    // refused, which also keeps social insurance numbers out.
    if (typeof b.gstNumber !== 'string') return bad('gstNumber');
    const compact = b.gstNumber.replace(/[\s-]+/g, '').toUpperCase();
    if (compact && !/^\d{9}RT\d{4}$/.test(compact)) return bad('gstNumber');
    out.gstNumber = compact || null;
  } else if (b.gstNumber === null) out.gstNumber = null;

  if (has('yearEndMonth')) {
    const m = b.yearEndMonth;
    if (typeof m !== 'number' || !Number.isInteger(m) || m < 1 || m > 12) return bad('yearEndMonth');
    out.yearEndMonth = m;
  }

  if (has('hstFiling')) {
    if (b.hstFiling !== 'monthly' && b.hstFiling !== 'quarterly' && b.hstFiling !== 'annual') return bad('hstFiling');
    out.hstFiling = b.hstFiling;
  }
  for (const k of ['usesQuickMethod', 'allSalesTaxable'] as const) {
    if (has(k)) {
      if (typeof b[k] !== 'boolean') return bad(k);
      out[k] = b[k];
    }
  }

  if (has('timeZone')) {
    if (!isTimeZone(b.timeZone)) return bad('timeZone');
    out.timeZone = b.timeZone;
  }
  if (has('booksStart')) {
    if (!isDate(b.booksStart)) return bad('booksStart');
    out.booksStart = b.booksStart;
  }

  for (const [k, max] of Object.entries(TEXT_LIMITS) as [keyof typeof TEXT_LIMITS, number][]) {
    if (!has(k)) continue;
    const v = b[k];
    if (v !== null && typeof v !== 'string') return bad(k);
    const t = typeof v === 'string' ? v.trim() : '';
    if (t.length > max) return bad(k);
    // Postal codes are kept tidy: "m4k1n2" is stored as "M4K 1N2".
    const tidy = k === 'postalCode' ? tidyPostal(t) : t;
    out[k] = tidy || null;
  }
  if (has('email')) {
    if (b.email !== null && typeof b.email !== 'string') return bad('email');
    const t = typeof b.email === 'string' ? b.email.trim() : '';
    const e = t ? normalizeEmail(t) : null;
    if (t && !e) return bad('email');
    out.email = e;
  }

  for (const k of ['nextInvoiceNumber', 'nextQuoteNumber'] as const) {
    if (!has(k)) continue;
    const n = b[k];
    if (typeof n !== 'number' || !Number.isInteger(n) || n < 1 || n > MAX_NUMBER) return bad(k);
    out[k] = n;
  }
  return out;
}
