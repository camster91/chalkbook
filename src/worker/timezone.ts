import type { Province } from './tax/rates';

// Default IANA time zone for a company, from its province.
const ZONES: Record<Province, string> = {
  NL: 'America/St_Johns',
  NS: 'America/Halifax',
  NB: 'America/Halifax',
  PE: 'America/Halifax',
  ON: 'America/Toronto',
  QC: 'America/Toronto',
  MB: 'America/Winnipeg',
  SK: 'America/Regina',
  AB: 'America/Edmonton',
  NT: 'America/Edmonton',
  BC: 'America/Vancouver',
  YT: 'America/Vancouver',
  NU: 'America/Iqaluit',
};

export const timeZoneFor = (province: Province): string => ZONES[province];

export function isTimeZone(v: unknown): v is string {
  if (typeof v !== 'string' || !v) return false;
  try {
    new Intl.DateTimeFormat('en-CA', { timeZone: v });
    return true;
  } catch {
    return false;
  }
}

// "Today" as YYYY-MM-DD on the wall clock of the given zone.
export function todayIn(timeZone: string, now: Date = new Date()): string {
  return new Intl.DateTimeFormat('en-CA', { timeZone, year: 'numeric', month: '2-digit', day: '2-digit' }).format(now);
}

// A real calendar date written YYYY-MM-DD.
export function isDate(v: unknown): v is string {
  if (typeof v !== 'string' || !/^\d{4}-\d{2}-\d{2}$/.test(v)) return false;
  const d = new Date(`${v}T00:00:00Z`);
  return !Number.isNaN(d.getTime()) && d.toISOString().slice(0, 10) === v;
}
