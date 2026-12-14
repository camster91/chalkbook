import { describe, expect, it } from 'vitest';
import { EXPENSE_CATEGORIES, isExpenseCategory, itcCents, receiptFlags } from '../../src/worker/tax/itc';

describe('itcCents', () => {
  it('brief values', () => {
    expect(itcCents({ taxPaidCents: 1301, category: 'meals' }, true)).toBe(651);
    expect(itcCents({ taxPaidCents: 1300, category: 'materials' }, true)).toBe(1300);
    expect(itcCents({ taxPaidCents: 1300, category: 'materials' }, false)).toBe(0);
  });
  it('meals at 50% rounds half up; even amounts are exact', () => {
    expect(itcCents({ taxPaidCents: 1300, category: 'meals' }, true)).toBe(650);
    expect(itcCents({ taxPaidCents: 1, category: 'meals' }, true)).toBe(1);
    expect(itcCents({ taxPaidCents: 0, category: 'meals' }, true)).toBe(0);
    expect(itcCents({ taxPaidCents: 1301, category: 'meals' }, false)).toBe(0);
  });
  it('every other category returns the full tax paid', () => {
    for (const c of EXPENSE_CATEGORIES.filter((x) => x !== 'meals')) {
      expect(itcCents({ taxPaidCents: 777, category: c }, true)).toBe(777);
      expect(itcCents({ taxPaidCents: 777, category: c }, false)).toBe(0);
    }
  });
  it('rejects negative, fractional and non-finite tax', () => {
    expect(() => itcCents({ taxPaidCents: -1, category: 'fuel' }, true)).toThrow(RangeError);
    expect(() => itcCents({ taxPaidCents: 1.5, category: 'fuel' }, true)).toThrow(RangeError);
    expect(() => itcCents({ taxPaidCents: NaN, category: 'fuel' }, true)).toThrow(RangeError);
  });
});

describe('receiptFlags', () => {
  it('brief values', () => {
    expect(receiptFlags({ totalCents: 10000, taxPaidCents: 1150, sellerGstNumber: null })).toEqual(['needs_gst_number']);
    expect(receiptFlags({ totalCents: 9999, taxPaidCents: 1150, sellerGstNumber: null })).toEqual([]);
    expect(receiptFlags({ totalCents: 50000, taxPaidCents: 0, sellerGstNumber: null })).toEqual([]);
  });
  it('no flag when a seller number is present; blank counts as missing', () => {
    expect(receiptFlags({ totalCents: 20000, taxPaidCents: 100, sellerGstNumber: '123456789RT0001' })).toEqual([]);
    expect(receiptFlags({ totalCents: 20000, taxPaidCents: 100, sellerGstNumber: '' })).toEqual(['needs_gst_number']);
    expect(receiptFlags({ totalCents: 20000, taxPaidCents: 100, sellerGstNumber: '   ' })).toEqual(['needs_gst_number']);
  });
  it('rejects bad money input', () => {
    expect(() => receiptFlags({ totalCents: -1, taxPaidCents: 0, sellerGstNumber: null })).toThrow(RangeError);
    expect(() => receiptFlags({ totalCents: 100, taxPaidCents: 0.5, sellerGstNumber: null })).toThrow(RangeError);
  });
});

describe('expense categories', () => {
  it('fixed list in order', () => {
    expect([...EXPENSE_CATEGORIES]).toEqual([
      'materials', 'tools', 'fuel', 'vehicle', 'subcontractors', 'insurance', 'office',
      'software', 'advertising', 'rent', 'professional_fees', 'meals', 'other',
    ]);
  });
  it('guard', () => {
    expect(isExpenseCategory('meals')).toBe(true);
    expect(isExpenseCategory('professional_fees')).toBe(true);
    expect(isExpenseCategory('travel')).toBe(false);
    expect(isExpenseCategory(null)).toBe(false);
  });
});
