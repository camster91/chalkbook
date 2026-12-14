import { GST_ONLY_NOTICE_PROVINCES, PROVINCES, type Province } from '../worker/tax/rates';

export const PROVINCE_NAMES: Record<Province, string> = {
  AB: 'Alberta',
  BC: 'British Columbia',
  MB: 'Manitoba',
  NB: 'New Brunswick',
  NL: 'Newfoundland and Labrador',
  NS: 'Nova Scotia',
  NT: 'Northwest Territories',
  NU: 'Nunavut',
  ON: 'Ontario',
  PE: 'Prince Edward Island',
  QC: 'Quebec',
  SK: 'Saskatchewan',
  YT: 'Yukon',
};

/** Provinces a company can sign up in: every one except Quebec, sorted by name. */
export const SIGNUP_PROVINCES = PROVINCES.filter((p) => p !== 'QC').sort((a, b) =>
  PROVINCE_NAMES[a].localeCompare(PROVINCE_NAMES[b], 'en-CA'),
);

/** BC, SK and MB (and QC, which cannot sign up): GST only, with the notice. */
export const isGstOnly = (p: string) => (GST_ONLY_NOTICE_PROVINCES as string[]).includes(p);
