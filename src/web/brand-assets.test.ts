import { readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { describe, expect, it } from 'vitest';

const at = (p: string) => fileURLToPath(new URL(p, import.meta.url));
const read = (p: string) => readFileSync(at(p), 'utf8');
const size = (p: string) => {
  const b = readFileSync(at(p));
  return [b.readUInt32BE(16), b.readUInt32BE(20)];
};

describe('Chalkbook brand assets', () => {
  it('index.html and sprig.css use the tally mark, not the Sprig flower', () => {
    for (const f of ['./index.html', './styles/sprig.css']) {
      const s = read(f);
      expect(s).toContain('chalkbook-mark.svg');
      expect(s).not.toContain('sprig-mark');
    }
  });

  it('the mark SVG has the brand colours and the gold stroke', () => {
    const svg = read('./assets/chalkbook-mark.svg');
    for (const s of ['#008364', '#fac55a', 'M10 31L38 17']) expect(svg).toContain(s);
  });

  it('the PNG icons have the right sizes', () => {
    expect(size('./public/icons/icon-192.png')).toEqual([192, 192]);
    expect(size('./public/icons/icon-512.png')).toEqual([512, 512]);
    expect(size('./public/icons/icon-maskable-512.png')).toEqual([512, 512]);
    expect(size('./public/icons/apple-touch-icon.png')).toEqual([180, 180]);
    expect(size('./public/apple-touch-icon.png')).toEqual([180, 180]);
  });
});
