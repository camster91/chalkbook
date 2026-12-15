import { describe, expect, it } from 'vitest';
import { localDay } from './company';

describe('localDay', () => {
  it('a timestamp becomes the date in the company time zone; a date stays as it is', () => {
    const toronto = { timeZone: 'America/Toronto' };
    // 9 pm in Toronto on Dec 14 is 02:00 UTC on Dec 15.
    expect(localDay('2026-12-15T02:00:00.000Z', toronto)).toBe('2026-12-14');
    expect(localDay('2026-12-15', toronto)).toBe('2026-12-15');
  });
});
