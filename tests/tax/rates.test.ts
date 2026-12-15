import { describe, expect, it } from 'vitest';
import { GST_ONLY_NOTICE_PROVINCES, PROVINCES, isProvince, rateFor, type Province } from '../../src/worker/tax/rates';

describe('rateFor', () => {
  it('pinned values from the brief', () => {
    expect(rateFor('ON', '2026-12-14')).toEqual({ label: 'HST', bp: 1300 });
    expect(rateFor('NS', '2025-03-31').bp).toBe(1500);
    expect(rateFor('NS', '2025-04-01').bp).toBe(1400);
    expect(rateFor('AB', '2026-01-01')).toEqual({ label: 'GST', bp: 500 });
    expect(rateFor('BC', '2026-01-01')).toEqual({ label: 'GST', bp: 500 });
    expect(() => rateFor('ON', '2009-01-01')).toThrow('no rate for date');
  });

  it('every province on 2026-12-14', () => {
    const expected: Record<Province, { label: 'HST' | 'GST'; bp: number }> = {
      AB: { label: 'GST', bp: 500 },
      BC: { label: 'GST', bp: 500 },
      MB: { label: 'GST', bp: 500 },
      NB: { label: 'HST', bp: 1500 },
      NL: { label: 'HST', bp: 1500 },
      NS: { label: 'HST', bp: 1400 },
      NT: { label: 'GST', bp: 500 },
      NU: { label: 'GST', bp: 500 },
      ON: { label: 'HST', bp: 1300 },
      PE: { label: 'HST', bp: 1500 },
      QC: { label: 'GST', bp: 500 },
      SK: { label: 'GST', bp: 500 },
      YT: { label: 'GST', bp: 500 },
    };
    for (const p of PROVINCES) expect(rateFor(p, '2026-12-14')).toEqual(expected[p]);
  });

  it('the three territories are GST 5%', () => {
    for (const p of ['NT', 'NU', 'YT'] as const) expect(rateFor(p, '2026-12-14')).toEqual({ label: 'GST', bp: 500 });
  });

  it('day before and day of each rate start date', () => {
    expect(() => rateFor('ON', '2010-06-30')).toThrow('no rate for date');
    expect(rateFor('ON', '2010-07-01').bp).toBe(1300);
    for (const p of ['NB', 'PE'] as const) {
      expect(() => rateFor(p, '2016-09-30')).toThrow('no rate for date');
      expect(rateFor(p, '2016-10-01')).toEqual({ label: 'HST', bp: 1500 });
    }
    // CRA rates page (checked 2026-12-14): NL went to 15% on 2016-07-01, not 2016-10-01.
    // Its earlier 13% row has no start date in the research, so earlier dates still throw.
    expect(() => rateFor('NL', '2016-06-30')).toThrow('no rate for date');
    expect(rateFor('NL', '2016-07-01')).toEqual({ label: 'HST', bp: 1500 });
    expect(rateFor('NL', '2016-09-30')).toEqual({ label: 'HST', bp: 1500 });
    expect(() => rateFor('NS', '2010-06-30')).toThrow('no rate for date');
    expect(rateFor('NS', '2010-07-01')).toEqual({ label: 'HST', bp: 1500 });
    expect(rateFor('NS', '2025-03-31').bp).toBe(1500);
    expect(rateFor('NS', '2025-04-01').bp).toBe(1400);
    for (const p of ['AB', 'MB', 'NT', 'NU', 'QC', 'SK', 'YT'] as const) {
      expect(() => rateFor(p, '2007-12-31')).toThrow('no rate for date');
      expect(rateFor(p, '2008-01-01').bp).toBe(500);
    }
    // BC had HST until 2013-03-31, which is not a pinned value, so it throws rather than guess.
    expect(() => rateFor('BC', '2013-03-31')).toThrow('no rate for date');
    expect(rateFor('BC', '2013-04-01').bp).toBe(500);
  });

  it('a NS invoice issued before the change keeps 15% for good', () => {
    expect(rateFor('NS', '2024-12-31').bp).toBe(1500);
    expect(rateFor('NS', '2030-01-01').bp).toBe(1400);
  });

  it('throws for a malformed date', () => {
    for (const d of ['', '2026-1-1', '2026/12/14', 'tomorrow', '2026-12-14T00:00:00Z', '20261214']) {
      expect(() => rateFor('ON', d)).toThrow('no rate for date');
    }
  });

  it('GST-only notice provinces and isProvince', () => {
    expect([...GST_ONLY_NOTICE_PROVINCES]).toEqual(['BC', 'MB', 'QC', 'SK']);
    expect(isProvince('ON')).toBe(true);
    expect(isProvince('XX')).toBe(false);
  });
});
