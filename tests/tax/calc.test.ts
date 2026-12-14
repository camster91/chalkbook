import { describe, expect, it } from 'vitest';
import { documentTotals, lineCents, taxOn } from '../../src/worker/tax/calc';

describe('taxOn', () => {
  it('brief values', () => {
    expect(taxOn(50, 1300)).toBe(7); // 6.5 rounds up
    expect(taxOn(3333, 1300)).toBe(433); // 433.29
  });

  it('half-cent boundaries round up, one cent below rounds down', () => {
    // 500 bp: x * 5% hits .5 at x = 10, 30, 50 ... (odd multiples of 10)
    expect(taxOn(10, 500)).toBe(1); // 0.5
    expect(taxOn(9, 500)).toBe(0); // 0.45
    expect(taxOn(30, 500)).toBe(2); // 1.5
    expect(taxOn(29, 500)).toBe(1); // 1.45
    // 1300 bp: 13x/100 hits .5 when 13x = 50 mod 100 -> x = 50
    expect(taxOn(50, 1300)).toBe(7);
    expect(taxOn(49, 1300)).toBe(6); // 6.37
    expect(taxOn(150, 1300)).toBe(20); // 19.5
    expect(taxOn(149, 1300)).toBe(19); // 19.37
    // 1400 bp: 14x/100 hits .5 when x = 25 (3.5)
    expect(taxOn(25, 1400)).toBe(4);
    expect(taxOn(24, 1400)).toBe(3); // 3.36
    expect(taxOn(75, 1400)).toBe(11); // 10.5
    expect(taxOn(74, 1400)).toBe(10); // 10.36
    // 1500 bp: 15x/100 hits .5 when x = 10 (1.5)
    expect(taxOn(10, 1500)).toBe(2);
    expect(taxOn(9, 1500)).toBe(1); // 1.35
    expect(taxOn(30, 1500)).toBe(5); // 4.5
    expect(taxOn(29, 1500)).toBe(4); // 4.35
  });

  it('zero in, zero out', () => {
    expect(taxOn(0, 1300)).toBe(0);
    expect(taxOn(12345, 0)).toBe(0);
  });

  it('is exact on large amounts (no float drift)', () => {
    expect(taxOn(100_000_000_00, 1300)).toBe(13_000_000_00);
    expect(taxOn(1_000_000_000_001, 1500)).toBe(150_000_000_000); // .15 -> down
  });

  it('rejects negative, fractional and non-finite input', () => {
    expect(() => taxOn(-1, 1300)).toThrow(RangeError);
    expect(() => taxOn(1.5, 1300)).toThrow(RangeError);
    expect(() => taxOn(NaN, 1300)).toThrow(RangeError);
    expect(() => taxOn(Infinity, 1300)).toThrow(RangeError);
    expect(() => taxOn(100, -1)).toThrow(RangeError);
    expect(() => taxOn(100, 13.5)).toThrow(RangeError);
    expect(() => taxOn(Number.MAX_SAFE_INTEGER, 1300)).toThrow(RangeError); // product not safe
  });
});

describe('lineCents', () => {
  it('brief value', () => {
    expect(lineCents(150, 4567)).toBe(6851); // 68.505
  });
  it('rounds half up and handles zero', () => {
    expect(lineCents(50, 1)).toBe(1); // 0.5
    expect(lineCents(49, 1)).toBe(0);
    expect(lineCents(0, 4567)).toBe(0);
    expect(lineCents(100, 4567)).toBe(4567);
  });
  it('rejects bad input', () => {
    expect(() => lineCents(-1, 100)).toThrow(RangeError);
    expect(() => lineCents(100, -1)).toThrow(RangeError);
    expect(() => lineCents(1.5, 100)).toThrow(RangeError);
    expect(() => lineCents(100, NaN)).toThrow(RangeError);
  });
});

describe('documentTotals', () => {
  it('taxed once on the subtotal, not per line', () => {
    expect(
      documentTotals(
        [
          { qtyHundredths: 100, unitCents: 3333 },
          { qtyHundredths: 100, unitCents: 3333 },
          { qtyHundredths: 100, unitCents: 3334 },
        ],
        1300,
      ),
    ).toEqual({ subtotalCents: 10000, taxCents: 1300, totalCents: 11300 });
  });
  it('zero lines', () => {
    expect(documentTotals([], 1300)).toEqual({ subtotalCents: 0, taxCents: 0, totalCents: 0 });
  });
  it('one line', () => {
    expect(documentTotals([{ qtyHundredths: 100, unitCents: 50 }], 1300)).toEqual({
      subtotalCents: 50,
      taxCents: 7,
      totalCents: 57,
    });
  });
  it('many lines with rounded line amounts', () => {
    // 1.5 x 45.67 = 6851, 0.5 x 0.01 = 1 (0.5 up), 2 x 10.00 = 2000
    const t = documentTotals(
      [
        { qtyHundredths: 150, unitCents: 4567 },
        { qtyHundredths: 50, unitCents: 1 },
        { qtyHundredths: 200, unitCents: 1000 },
      ],
      1500,
    );
    expect(t).toEqual({ subtotalCents: 8852, taxCents: 1328, totalCents: 10180 }); // 1327.8 -> 1328
  });
  it('zero rate means no tax', () => {
    expect(documentTotals([{ qtyHundredths: 100, unitCents: 999 }], 0)).toEqual({
      subtotalCents: 999,
      taxCents: 0,
      totalCents: 999,
    });
  });
  it('rejects a bad line', () => {
    expect(() => documentTotals([{ qtyHundredths: -100, unitCents: 100 }], 1300)).toThrow(RangeError);
  });
});
