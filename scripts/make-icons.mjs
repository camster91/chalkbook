// Renders the Chalkbook mark (src/web/assets/chalkbook-mark.svg) to the PNG and ICO icons the web
// app manifest, iOS and browsers use. Run: node scripts/make-icons.mjs
// (needs Chrome at CHROME_PATH or /usr/bin/google-chrome).
import { readFileSync, writeFileSync, mkdirSync } from 'node:fs';
import { chromium } from 'playwright-core';

const svg = readFileSync(new URL('../src/web/assets/chalkbook-mark.svg', import.meta.url), 'utf8').trim();
const pub = new URL('../src/web/public/', import.meta.url);
const icons = new URL('icons/', pub);
mkdirSync(icons, { recursive: true });

const sized = (s, px) => s.replace(/width="\d+" height="\d+"/, `width="${px}" height="${px}"`);
// Full-bleed square (no rounded corners), strokes scaled around the centre.
const fullBleed = (scale) => {
  const m = svg.replace(/>\s+</g, "><").trim().match(/^(<svg[^>]*>)<rect[^>]*\/>(.*)<\/svg>$/s);
  const g = `<g transform="translate(24 24) scale(${scale}) translate(-24 -24)">${m[2]}</g>`;
  return `${m[1]}<rect width="48" height="48" fill="#008364"/>${g}</svg>`;
};
// 16 px variant: fewer, thicker strokes so it stays readable.
const small = `<svg xmlns="http://www.w3.org/2000/svg" width="16" height="16" viewBox="0 0 48 48"><rect width="48" height="48" rx="10" fill="#008364"/><path d="M15 13v22M24 13v22M33 13v22" stroke="#fff" stroke-width="5" stroke-linecap="round" fill="none"/><path d="M10 31L38 17" stroke="#fac55a" stroke-width="5" stroke-linecap="round" fill="none"/></svg>`;

// [url, size, svg markup, transparent corners]
const JOBS = [
  [new URL('icon-192.png', icons), 192, svg, true],
  [new URL('icon-512.png', icons), 512, svg, true],
  // Maskable: full-bleed, mark kept inside the centre 80% safe zone.
  [new URL('icon-maskable-512.png', icons), 512, fullBleed(0.8), false],
  [new URL('apple-touch-icon.png', icons), 180, fullBleed(1), false],
  [new URL('apple-touch-icon.png', pub), 180, fullBleed(1), false],
];

const browser = await chromium.launch({ executablePath: process.env.CHROME_PATH ?? '/usr/bin/google-chrome' });
async function render(markup, px, transparent) {
  const page = await browser.newPage({ viewport: { width: px, height: px }, deviceScaleFactor: 1 });
  await page.setContent(`<html><body style="margin:0;background:transparent;line-height:0">${sized(markup, px)}</body></html>`);
  const buf = await page.screenshot({ omitBackground: transparent });
  await page.close();
  return buf;
}
try {
  for (const [url, px, markup, transparent] of JOBS) {
    writeFileSync(url, await render(markup, px, transparent));
    console.log('wrote', url.pathname.split('/public/')[1]);
  }
  // favicon.ico: PNG-compressed 16 (small variant) and 32 entries.
  const png = [await render(small, 16, true), await render(svg, 32, true)];
  const head = Buffer.alloc(6);
  head.writeUInt16LE(1, 2);
  head.writeUInt16LE(png.length, 4);
  let offset = 6 + 16 * png.length;
  const dirs = png.map((p, i) => {
    const d = Buffer.alloc(16);
    const px = i === 0 ? 16 : 32;
    d[0] = px; d[1] = px;
    d.writeUInt16LE(1, 4); d.writeUInt16LE(32, 6);
    d.writeUInt32LE(p.length, 8); d.writeUInt32LE(offset, 12);
    offset += p.length;
    return d;
  });
  writeFileSync(new URL('favicon.ico', pub), Buffer.concat([head, ...dirs, ...png]));
  console.log('wrote favicon.ico');
} finally {
  await browser.close();
}
