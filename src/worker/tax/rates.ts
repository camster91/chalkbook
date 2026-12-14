// Province and territory codes. Rate logic is added in Task 4; this file holds the one definition.
export const PROVINCES = ['AB', 'BC', 'MB', 'NB', 'NL', 'NS', 'NT', 'NU', 'ON', 'PE', 'QC', 'SK', 'YT'] as const;

export type Province = (typeof PROVINCES)[number];

export function isProvince(v: unknown): v is Province {
  return typeof v === 'string' && (PROVINCES as readonly string[]).includes(v);
}
