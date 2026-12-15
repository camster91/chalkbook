import { existsSync, readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { describe, expect, it } from 'vitest';
import { APP_NAME } from '../shared/brand';

const at = (p: string) => fileURLToPath(new URL(p, import.meta.url));
const read = (p: string) => readFileSync(at(p), 'utf8');

describe('install to home screen', () => {
  it('the manifest uses APP_NAME, opens standalone, and its icons exist', () => {
    const m = JSON.parse(read('./public/manifest.webmanifest')) as {
      name: string;
      short_name: string;
      display: string;
      start_url: string;
      icons: { src: string; sizes: string; purpose: string }[];
    };
    expect(m.name).toBe(APP_NAME);
    expect(m.short_name).toBe(APP_NAME);
    expect(m.display).toBe('standalone');
    expect(m.start_url).toBe('/');
    expect(m.icons.map((i) => `${i.sizes} ${i.purpose}`)).toEqual(['192x192 any', '512x512 any', '512x512 maskable']);
    for (const i of m.icons) expect(existsSync(at(`./public${i.src}`))).toBe(true);
    expect(existsSync(at('./public/icons/apple-touch-icon.png'))).toBe(true);
  });

  it('index.html links the manifest and the Apple icon, and has no service worker', () => {
    const html = read('./index.html');
    expect(html).toContain('<link rel="manifest" href="/manifest.webmanifest" />');
    expect(html).toContain('<link rel="apple-touch-icon" href="/icons/apple-touch-icon.png" />');
    expect(html).not.toMatch(/serviceWorker/);
  });
});
