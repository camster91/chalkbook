import { describe, expect, it } from 'vitest';
import { decodeCsv, readCsvText } from './readCsvText';

const utf8 = (s: string) => new TextEncoder().encode(s);

describe('decodeCsv', () => {
  it('reads UTF-8 with accents', () => {
    expect(decodeCsv(utf8('name\nCafé Montréal\n'))).toBe('name\nCafé Montréal\n');
  });

  it('drops a UTF-8 byte order mark', () => {
    expect(decodeCsv(new Uint8Array([0xef, 0xbb, 0xbf, ...utf8('name\nÉlise')]))).toBe('name\nÉlise');
  });

  it('reads Windows-1252 bytes (Excel "CSV (Comma delimited)") without replacement characters', () => {
    // "Café Montréal" in Windows-1252: é is the single byte 0xE9.
    const bytes = new Uint8Array([0x43, 0x61, 0x66, 0xe9, 0x20, 0x4d, 0x6f, 0x6e, 0x74, 0x72, 0xe9, 0x61, 0x6c]);
    const text = decodeCsv(bytes);
    expect(text).toBe('Café Montréal');
    expect(text).not.toContain('�');
  });

  it('reads plain ASCII', () => {
    expect(decodeCsv(utf8('name,email\nAspen Law,a@b.ca\n'))).toBe('name,email\nAspen Law,a@b.ca\n');
  });
});

describe('readCsvText', () => {
  it('reads a file as bytes and decodes it', async () => {
    const file = new File([new Uint8Array([0x43, 0x61, 0x66, 0xe9])], 'c.csv', { type: 'text/csv' });
    expect(await readCsvText(file)).toBe('Café');
  });
});
