import { describe, expect, it } from 'vitest';
import { formatDollars, parseDecimal, parseDollarString } from '../../src/worker/mcp/dollars';

describe('parseDollarString', () => {
  it('reads dollar strings as cents', () => {
    expect(parseDollarString('113')).toBe(11300);
    expect(parseDollarString('113.5')).toBe(11350);
    expect(parseDollarString('113.50')).toBe(11350);
    expect(parseDollarString('1,234.50')).toBe(123450);
    expect(parseDollarString('0.07')).toBe(7);
    expect(parseDollarString('0')).toBe(0);
  });

  it('refuses everything else with bad_amount', () => {
    for (const bad of ['113.505', '-5', '$5', 'abc', '', '1e3', ' 5', '5 ', '1,23', '12,34.00', '.5', '5.', '+5', '0x10', '99999999999999999']) {
      expect(() => parseDollarString(bad), bad).toThrow('bad_amount');
    }
  });

  it('refuses JSON numbers and other non-strings', () => {
    for (const bad of [113, 11350, 1.5, null, undefined, true, {}, ['5']]) {
      expect(() => parseDollarString(bad as unknown as string)).toThrow('bad_amount');
    }
  });
});

describe('parseDecimal', () => {
  it('reads quantities in hundredths and km in tenths', () => {
    expect(parseDecimal('1.5', 2)).toBe(150);
    expect(parseDecimal('2', 2)).toBe(200);
    expect(parseDecimal('12.3', 1)).toBe(123);
    expect(() => parseDecimal('1.234', 2)).toThrow('bad_amount');
    expect(() => parseDecimal('12.34', 1)).toThrow('bad_amount');
    expect(() => parseDecimal(2 as unknown as string, 2)).toThrow('bad_amount');
  });
});

describe('formatDollars', () => {
  it('writes cents as a two-decimal dollar string with no symbol or commas', () => {
    expect(formatDollars(11350)).toBe('113.50');
    expect(formatDollars(7)).toBe('0.07');
    expect(formatDollars(0)).toBe('0.00');
    expect(formatDollars(123456789)).toBe('1234567.89');
    expect(formatDollars(-550)).toBe('-5.50');
  });
});
