// Renders the Chalkbook mark (src/web/assets/sprig-mark.svg) to the PNG icons the web app manifest
// and iOS use. Run: node scripts/make-icons.mjs (needs Chrome at CHROME_PATH or /usr/bin/google-chrome).
import { readFileSync, mkdirSync } from 'node:fs';
import { chromium } from 'playwright-core';

const svg = readFileSync(new URL('../src/web/assets/sprig-mark.svg', import.meta.url), 'utf8');
const out = new URL('../src/web/public/icons/', import.meta.url);
mkdirSync(out, { recursive: true });
// Canvas colour from the design tokens (--sp-canvas, light: --sp-ink-50).
const BG = '#f7f8f4';

// [file, size, mark size as a share of the icon]. Maskable icons keep the mark inside the
// centre 80% safe zone, so it gets more room around it.
const ICONS = [
  ['icon-192.png', 192, 0.72],
  ['icon-512.png', 512, 0.72],
  ['icon-maskable-512.png', 512, 0.56],
  ['apple-touch-icon.png', 180, 0.7],
];

const browser = await chromium.launch({ executablePath: process.env.CHROME_PATH ?? '/usr/bin/google-chrome' });
try {
  for (const [file, size, share] of ICONS) {
    const page = await browser.newPage({ viewport: { width: size, height: size }, deviceScaleFactor: 1 });
    const mark = Math.round(size * share);
    const sized = svg.replace(/width="\d+" height="\d+"/, `width="${mark}" height="${mark}"`);
    await page.setContent(
      `<html><body style="margin:0;width:${size}px;height:${size}px;display:grid;place-items:center;background:${BG}">${sized}</body></html>`,
    );
    await page.screenshot({ path: new URL(file, out).pathname, omitBackground: false });
    await page.close();
    console.log('wrote', file);
  }
} finally {
  await browser.close();
}
