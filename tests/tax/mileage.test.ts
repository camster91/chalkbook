import { describe, expect, it } from 'vitest';
import { kmRate, mileageValueCents } from '../../src/worker/tax/mileage';

describe('kmRate', () => {
  it('pinned rates', () => {
    expect(kmRate(2026, 'ON')).toEqual({ firstCents: 73, afterCents: 67, rateYear: 2026 });
    expect(kmRate(2025, 'ON')).toEqual({ firstCents: 72, afterCents: 66, rateYear: 2025 });
    for (const p of ['NT', 'NU', 'YT'] as const) {
      expect(kmRate(2026, p)).toEqual({ firstCents: 77, afterCents: 71, rateYear: 2026 });
      expect(kmRate(2025, p)).toEqual({ firstCents: 76, afterCents: 70, rateYear: 2025 });
    }
  });
  it('other years fall back to the latest year in the table', () => {
    expect(kmRate(2030, 'ON').rateYear).toBe(2026);
    expect(kmRate(2030, 'YT')).toEqual({ firstCents: 77, afterCents: 71, rateYear: 2026 });
    expect(kmRate(2020, 'ON').rateYear).toBe(2026); // a year before the table
  });
  it('rejects a bad year', () => {
    expect(() => kmRate(2026.5, 'ON')).toThrow(RangeError);
    expect(() => kmRate(NaN, 'ON')).toThrow(RangeError);
  });
});

describe('mileageValueCents', () => {
  it('brief values', () => {
    expect(mileageValueCents(50000, 2026, 'ON')).toBe(365000);
    expect(mileageValueCents(60000, 2026, 'ON')).toBe(365000 + 67000);
    expect(mileageValueCents(10000, 2026, 'YT')).toBe(77000);
    expect(kmRate(2030, 'ON').rateYear).toBe(2026);
  });
  it('zero km', () => {
    expect(mileageValueCents(0, 2026, 'ON')).toBe(0);
  });
  it('exactly 5,000 km and one tenth either side', () => {
    expect(mileageValueCents(50000, 2026, 'ON')).toBe(365000);
    expect(mileageValueCents(49999, 2026, 'ON')).toBe(364993); // 364992.7
    expect(mileageValueCents(50001, 2026, 'ON')).toBe(365007); // 365006.7
  });
  it('tenths of a km round half up to the cent', () => {
    expect(mileageValueCents(1, 2026, 'ON')).toBe(7); // 7.3
    expect(mileageValueCents(5, 2026, 'ON')).toBe(37); // 36.5 -> 37
    expect(mileageValueCents(1, 2025, 'ON')).toBe(7); // 7.2
    expect(mileageValueCents(5, 2025, 'ON')).toBe(36); // 36.0
  });
  it('territory split at 5,000 km', () => {
    expect(mileageValueCents(60000, 2026, 'NU')).toBe(385000 + 71000);
    expect(mileageValueCents(60000, 2026, 'NT')).toBe(385000 + 71000);
  });
  it('year before and after the table use the latest year', () => {
    expect(mileageValueCents(10000, 2030, 'ON')).toBe(73000);
    expect(mileageValueCents(10000, 2020, 'ON')).toBe(73000);
  });
  it('2025 rates', () => {
    expect(mileageValueCents(60000, 2025, 'ON')).toBe(360000 + 66000);
  });
  it('rejects bad input', () => {
    expect(() => mileageValueCents(-1, 2026, 'ON')).toThrow(RangeError);
    expect(() => mileageValueCents(1.5, 2026, 'ON')).toThrow(RangeError);
    expect(() => mileageValueCents(Infinity, 2026, 'ON')).toThrow(RangeError);
  });
});
