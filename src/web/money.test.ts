import { describe, expect, it } from 'vitest';
import { formatCents, parseDollars } from './money';

describe('formatCents', () => {
  it('formats integer cents as Canadian dollars', () => {
    expect(formatCents(123450)).toBe('$1,234.50');
    expect(formatCents(0)).toBe('$0.00');
    expect(formatCents(5)).toBe('$0.05');
    expect(formatCents(100)).toBe('$1.00');
    expect(formatCents(123456789012)).toBe('$1,234,567,890.12');
  });

  it('puts the minus sign before the dollar sign', () => {
    expect(formatCents(-123450)).toBe('-$1,234.50');
  });

  it('matches en-CA currency formatting', () => {
    for (const c of [1, 99, 1000, 100000, 98765432]) {
      expect(formatCents(c)).toBe(new Intl.NumberFormat('en-CA', { style: 'currency', currency: 'CAD' }).format(c / 100));
    }
  });
});

describe('parseDollars', () => {
  it('takes a comma as the decimal mark and spaces between thousands (French Canadian style)', () => {
    expect(parseDollars('56,50')).toBe(5650);
    expect(parseDollars('56,5')).toBe(5650);
    expect(parseDollars('1 234.50')).toBe(123450);
    expect(parseDollars('1 234,50')).toBe(123450);
    expect(parseDollars('1\u00a0234,50 $')).toBe(123450);
    expect(parseDollars('1,234')).toBe(123400);
    expect(parseDollars('1,234,50')).toBeNull();
    expect(parseDollars('12 34')).toBeNull();
  });

  it('reads dollars into integer cents', () => {
    expect(parseDollars('12.5')).toBe(1250);
    expect(parseDollars('1,234')).toBe(123400);
    expect(parseDollars('0.07')).toBe(7);
    expect(parseDollars(' 19.99 ')).toBe(1999);
    expect(parseDollars('$1,234.56')).toBe(123456);
    expect(parseDollars('1234567.89')).toBe(123456789);
  });

  it('never loses a cent to float rounding', () => {
    expect(parseDollars('0.29')).toBe(29);
    expect(parseDollars('1.15')).toBe(115);
    expect(parseDollars('4.35')).toBe(435);
  });

  it('refuses anything that is not a plain amount', () => {
    expect(parseDollars('abc')).toBeNull();
    expect(parseDollars('12.345')).toBeNull();
    expect(parseDollars('')).toBeNull();
    expect(parseDollars('-5')).toBeNull();
    expect(parseDollars('1,23')).toBe(123); // a comma before two final digits is the decimal mark
    expect(parseDollars('12.')).toBeNull();
    expect(parseDollars('1e3')).toBeNull();
    expect(parseDollars('1234567890123')).toBeNull();
  });
});
