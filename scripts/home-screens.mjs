// Makes the screenshots and share image on the marketing home page (src/web/public/home/).
//   npm run build:web && node scripts/home-screens.mjs [outDir]
// Runs `wrangler dev` against a throwaway local database, signs in as a demo painter company
// (example.com emails only, no real data) and saves overview.png, invoice.png, receipt.png and
// og.png. Needs Chrome at CHROME_PATH or /usr/bin/google-chrome. PNGs are palette-compressed with
// sharp when it is installed (it comes with wrangler); each should end up under 300 KB.
import { execFileSync, spawn } from 'node:child_process';
import { mkdirSync, mkdtempSync, readFileSync, readdirSync, rmSync, statSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { chromium } from 'playwright-core';

const OUT = process.argv[2] ?? 'src/web/public/home';
const PORT = process.env.HOME_SCREENS_PORT ?? '8791';
const BASE = `http://127.0.0.1:${PORT}`;
const CHROME = process.env.CHROME_PATH ?? '/usr/bin/google-chrome';
const state = mkdtempSync(join(tmpdir(), 'chalkbook-home-'));
const env = { ...process.env, WRANGLER_SEND_METRICS: 'false', CI: process.env.CI ?? '1' };
const wrangler = (...args) => execFileSync('npx', ['wrangler', ...args], { env, stdio: 'pipe' }).toString();
const fail = (m) => {
  throw new Error(m);
};

wrangler('d1', 'migrations', 'apply', 'chalkbook', '--local', '--persist-to', state);
wrangler('d1', 'execute', 'chalkbook', '--local', '--persist-to', state, '--command',
  "INSERT OR REPLACE INTO settings (key, value) VALUES ('email_from', 'demo@example.com');");

let log = '';
const server = spawn('npx', ['wrangler', 'dev', '--port', PORT, '--ip', '127.0.0.1', '--persist-to', state], { env, stdio: ['ignore', 'pipe', 'pipe'], detached: true });
server.stdout.on('data', (d) => (log += d));
server.stderr.on('data', (d) => (log += d));

async function waitForServer() {
  for (let i = 0; i < 90; i++) {
    try {
      if ((await fetch(`${BASE}/api/health`)).ok) return;
    } catch {}
    await new Promise((r) => setTimeout(r, 1000));
  }
  fail(`wrangler dev did not start:\n${log.slice(-2000)}`);
}

async function signInLink(email) {
  for (let i = 0; i < 20; i++) {
    for (const path of (log.match(/\/\S+email-text\/\S+\.txt/g) ?? []).reverse()) {
      const text = readFileSync(path, 'utf8');
      if (!text.includes(email) && !log.includes(`To: ${email}`)) continue;
      const link = /https?:\/\/\S*\/api\/auth\/verify\?token=[A-Za-z0-9_-]+/.exec(text)?.[0];
      if (link) return link;
    }
    await new Promise((r) => setTimeout(r, 250));
  }
  fail('no sign-in email found');
}

// A subcontractor's invoice drawn in HTML, used as the "photo" in the Snap receipt form.
const RECEIPT_HTML = `<body style="margin:0;background:#d9d6cf;display:flex;justify-content:center;padding:30px 0">
<div style="width:520px;background:#fff;padding:36px 34px;font:22px/1.5 'Courier New',monospace;color:#222;transform:rotate(-1.2deg);box-shadow:0 8px 24px rgba(0,0,0,.25)">
<div style="text-align:center;font-weight:700;font-size:28px">MARCO ROSSI DRYWALL</div>
<div style="text-align:center">Invoice 0147</div><div style="text-align:center;margin-bottom:14px">Dec 9, 2026</div>
<div style="display:flex;justify-content:space-between"><span>Drywall repair, patch</span><span>$520.00</span></div>
<div style="display:flex;justify-content:space-between"><span>Sand, prime ceiling</span><span>$280.00</span></div>
<hr style="border:0;border-top:2px dashed #999;margin:14px 0">
<div style="display:flex;justify-content:space-between"><span>Subtotal</span><span>$800.00</span></div>
<div style="display:flex;justify-content:space-between"><span>HST 13%</span><span>$104.00</span></div>
<div style="display:flex;justify-content:space-between;font-weight:700"><span>TOTAL</span><span>$904.00</span></div>
<div style="text-align:center;margin-top:16px">THANK YOU</div></div></body>`;

const dialog = (page) => page.getByRole('dialog');
const save = async (path, buf) => writeFileSync(join(OUT, path), await buf);
// No focus ring in any shot.
const unfocus = (page) => page.evaluate(() => document.activeElement instanceof HTMLElement && document.activeElement.blur());

const browser = await chromium.launch({ executablePath: CHROME });
try {
  await waitForServer();
  mkdirSync(OUT, { recursive: true });

  const shot = await browser.newPage({ viewport: { width: 520, height: 900 }, deviceScaleFactor: 1 });
  await shot.setContent(RECEIPT_HTML);
  const receiptJpg = await shot.screenshot({ type: 'jpeg', quality: 80, fullPage: true });
  await shot.close();

  const context = await browser.newContext({ viewport: { width: 1440, height: 900 }, deviceScaleFactor: 2, permissions: ['clipboard-read', 'clipboard-write'] });
  const page = await context.newPage();
  await page.emulateMedia({ colorScheme: 'light' });
  const email = 'dana@example.com';
  await page.goto(`${BASE}/signin`);
  await page.getByLabel('Email').fill(email);
  await page.getByRole('button', { name: 'Email me a sign-in link' }).click();
  await page.getByText('Check your email').waitFor();
  await page.goto((await signInLink(email)).replace(/^https?:\/\/[^/]+/, BASE));
  await page.getByRole('button', { name: 'Sign in' }).click();
  await page.waitForURL('**/setup', { timeout: 15000 });
  await page.getByLabel('Business name').fill('Northline Painting');
  await page.getByLabel('Province or territory').selectOption('ON');
  await page.getByRole('switch', { name: 'Registered for GST/HST' }).check();
  await page.getByLabel('GST/HST number').fill('123456789RT0001');
  await page.getByLabel('Registered from').fill('2025-01-01');
  await page.getByRole('button', { name: /^Start using/ }).click();
  await page.waitForURL(`${BASE}/`);

  // The client and the job.
  await page.goto(`${BASE}/clients`);
  await page.getByRole('button', { name: /New client|Add client/ }).first().click();
  await dialog(page).getByLabel('Name').fill('Sarah Thompson');
  await dialog(page).getByLabel('Email (optional)').fill('sarah.thompson@example.com');
  await dialog(page).getByRole('button', { name: /^Save|^Add client/ }).click();
  await dialog(page).waitFor({ state: 'detached' });
  await page.goto(`${BASE}/jobs`);
  await page.getByRole('button', { name: 'New job' }).first().click();
  await dialog(page).getByLabel('Job name').fill('Thompson living room');
  await dialog(page).getByLabel('Client').selectOption({ label: 'Sarah Thompson' });
  await dialog(page).getByRole('button', { name: 'Save job' }).click();
  await dialog(page).waitFor({ state: 'detached' });

  // The invoice: $1,200 plus 13% HST, sent.
  await page.goto(`${BASE}/invoices`);
  await page.getByRole('button', { name: 'New invoice' }).first().click();
  const d = dialog(page);
  await d.getByLabel('Client', { exact: true }).selectOption({ label: 'Sarah Thompson' });
  await d.getByLabel('Job (optional)').selectOption({ label: 'Thompson living room' });
  await d.getByLabel('Description').fill('Paint living room: walls, ceiling and trim');
  await d.getByLabel('Unit price').fill('1200');
  await unfocus(page);
  await page.waitForTimeout(600);
  // The line items and totals part of the dialog: landscape, reads well beside the phone shot.
  const box = await d.boundingBox();
  const items = await d.getByRole('group', { name: 'Line items' }).boundingBox();
  const totals = await d.getByText('Total · CAD').boundingBox();
  const top = items.y - 12;
  await save('invoice.png', await page.screenshot({ clip: { x: box.x + 2, y: top, width: box.width - 4, height: totals.y + totals.height + 8 - top } }));
  await d.getByRole('button', { name: 'Save draft' }).click();
  await d.getByRole('link', { name: /Open invoice/ }).click();
  await page.getByRole('heading', { name: /^Invoice INV-/ }).waitFor();
  await page.getByRole('button', { name: 'Send to client' }).click();
  await dialog(page).getByRole('button', { name: 'Send to client' }).click();
  await dialog(page).getByRole('button', { name: 'Done' }).click();
  // A part payment (half), so the overview shows income next to what is still owed.
  await page.getByRole('button', { name: 'Record payment' }).click();
  await dialog(page).getByLabel('Amount (CAD)').fill('678.00');
  await dialog(page).getByRole('button', { name: 'Record payment' }).click();
  await page.locator('.sp-badge', { hasText: 'Part paid' }).waitFor();

  // An $800 subcontractor expense.
  await page.goto(`${BASE}/expenses`);
  await page.getByRole('button', { name: 'Snap receipt' }).click();
  await dialog(page).getByLabel('Receipt photo').setInputFiles({ name: 'receipt.jpg', mimeType: 'image/jpeg', buffer: receiptJpg });
  await dialog(page).getByAltText('The receipt you chose').waitFor();
  await dialog(page).getByLabel('Total paid (CAD)').fill('904.00');
  await dialog(page).getByLabel('GST/HST paid').fill('104.00');
  await dialog(page).getByLabel('Category').selectOption('subcontractors');
  await dialog(page).getByRole('button', { name: 'Add a subcontractor' }).click();
  await dialog(page).getByLabel('Subcontractor name').fill('Marco Rossi Drywall');
  await dialog(page).getByRole('button', { name: 'Add', exact: true }).click();
  await page.waitForTimeout(500);
  await dialog(page).getByRole('button', { name: 'Save expense' }).click();
  await dialog(page).waitFor({ state: 'detached' });

  // Overview: the content area without the sidebar.
  await page.goto(`${BASE}/`);
  await page.getByText('Owed to you').waitFor();
  await page.getByText('$678.00').first().waitFor();
  await page.waitForLoadState('networkidle');
  await unfocus(page);
  const m = await page.locator('#main').boundingBox();
  await save('overview.png', await page.screenshot({ clip: { x: m.x - 12, y: m.y + 20, width: m.width + 24, height: 664 } }));

  // Snap receipt on a phone, filled in but not saved.
  const phone = await browser.newContext({ viewport: { width: 390, height: 844 }, deviceScaleFactor: 2, isMobile: true, hasTouch: true, storageState: await context.storageState() });
  const p = await phone.newPage();
  await p.emulateMedia({ colorScheme: 'light' });
  await p.goto(`${BASE}/expenses`);
  await p.getByRole('button', { name: 'Snap receipt' }).click();
  const f = dialog(p);
  await f.getByLabel('Receipt photo').setInputFiles({ name: 'receipt.jpg', mimeType: 'image/jpeg', buffer: receiptJpg });
  await f.getByAltText('The receipt you chose').waitFor();
  await f.getByLabel('Total paid (CAD)').fill('904.00');
  await f.getByLabel('GST/HST paid').fill('104.00');
  await f.getByLabel('Category').selectOption('subcontractors');
  await f.getByLabel('Paid to (subcontractor)').selectOption({ label: 'Marco Rossi Drywall' });
  // First-time wording: the label only turns to "Replace" once a photo is picked, which reads oddly in a promo shot.
  await p.evaluate(() => document.querySelectorAll('label, span').forEach((n) => n.children.length === 0 && n.textContent === 'Replace receipt photo' && (n.textContent = 'Receipt photo')));
  await unfocus(p);
  await p.waitForTimeout(500);
  await save('receipt.png', await p.screenshot({ clip: { x: 0, y: 0, width: 390, height: 745 } }));
  await phone.close();

  // Share image, 1200 x 630.
  const og = await browser.newPage({ viewport: { width: 1200, height: 630 } });
  const mark = readFileSync(new URL('../src/web/assets/chalkbook-mark.svg', import.meta.url), 'utf8');
  const font = (w) => `data:font/woff;base64,${readFileSync(new URL(`../src/web/fonts/dm-sans-${w}.woff`, import.meta.url)).toString('base64')}`;
  await og.setContent(`<style>@font-face{font-family:D;font-weight:400;src:url(${font(400)})}@font-face{font-family:D;font-weight:700;src:url(${font(700)})}
  body{margin:0;width:1200px;height:630px;background:#f7f8f4;font-family:D,sans-serif;color:#132e29;display:flex;flex-direction:column;justify-content:center;padding:0 90px;box-sizing:border-box;gap:36px}
  .b{display:flex;align-items:center;gap:20px}.b svg{width:84px;height:84px}.b span{font-size:64px;font-weight:700;letter-spacing:-.03em}
  h1{margin:0;font-size:76px;line-height:1.05;letter-spacing:-.03em;max-width:980px}p{margin:0;font-size:34px;font-weight:700;color:#006b53}</style>
  <div class="b">${mark}<span>chalkbook</span></div><h1>Free bookkeeping for Canadian trades and studios.</h1><p>Does your HST. Works with Claude.</p>`);
  await og.evaluate(() => document.fonts.ready);
  await save('og.png', await og.screenshot());
  await og.close();

  try {
    const sharp = (await import('sharp')).default;
    for (const f of readdirSync(OUT).filter((n) => n.endsWith('.png'))) {
      const buf = await sharp(join(OUT, f)).png({ palette: true, quality: 90, effort: 10, colours: 128 }).toBuffer();
      writeFileSync(join(OUT, f), buf);
    }
  } catch (e) {
    console.warn(`sharp not available, PNGs left uncompressed (${e.message})`);
  }
  for (const f of readdirSync(OUT).filter((n) => n.endsWith('.png'))) {
    const kb = Math.round(statSync(join(OUT, f)).size / 1024);
    console.log(`${f}: ${kb} KB${kb > 300 ? ' (over 300 KB!)' : ''}`);
  }
} catch (e) {
  console.error(`home-screens: FAILED\n${e.message ?? e}`);
  process.exitCode = 1;
} finally {
  await browser.close();
  try {
    process.kill(-server.pid, 'SIGTERM');
  } catch {}
  rmSync(state, { recursive: true, force: true });
}
process.exit(process.exitCode ?? 0);
