// Real-browser smoke test: headless Chrome against `wrangler dev` with a local D1.
//   npm run build:web && npm run e2e
// Signs up by magic link (clicking the server-rendered verify form, which must carry a real
// Origin), creates a company on Setup, sees the Overview, then approves an AI connection on the
// /authorize consent page (another server-rendered form POST).
// Then it walks the working screens: a client and a quote from the editor, convert, send, the
// client link, a payment, an expense with a receipt photo, and a trip.
// Env: CHROME_PATH (default /usr/bin/google-chrome), E2E_PORT (default 8787),
//   SCREENS_DIR (optional: save screenshots at 1440 and 375 px, light and dark, there).
import { execFileSync, spawn } from 'node:child_process';
import { mkdirSync, readFileSync } from 'node:fs';
import { crc32, deflateSync } from 'node:zlib';
import { chromium } from 'playwright-core';

const PORT = process.env.E2E_PORT ?? '8787';
// 127.0.0.1, not localhost: Node may resolve localhost to ::1 while wrangler listens on IPv4.
const BASE = `http://127.0.0.1:${PORT}`;
const CHROME = process.env.CHROME_PATH ?? '/usr/bin/google-chrome';
const env = { ...process.env, WRANGLER_SEND_METRICS: 'false', CI: process.env.CI ?? '1' };
const wrangler = (...args) => execFileSync('npx', ['wrangler', ...args], { env, stdio: 'pipe' }).toString();
const step = (msg) => console.log(`- ${msg}`);

function fail(msg) {
  throw new Error(msg);
}

// A real 1200 x 900 PNG (a soft gradient) for the receipt upload.
function pngBytes(w = 1200, h = 900) {
  const chunk = (type, data) => {
    const len = Buffer.alloc(4);
    len.writeUInt32BE(data.length);
    const td = Buffer.concat([Buffer.from(type), data]);
    const crc = Buffer.alloc(4);
    crc.writeUInt32BE(crc32(td));
    return Buffer.concat([len, td, crc]);
  };
  const ihdr = Buffer.alloc(13);
  ihdr.writeUInt32BE(w, 0);
  ihdr.writeUInt32BE(h, 4);
  ihdr.set([8, 2, 0, 0, 0], 8);
  const raw = Buffer.alloc((w * 3 + 1) * h);
  for (let y = 0; y < h; y++) {
    for (let x = 0; x < w; x++) raw.set([240 - (y % 60), 235, 220 + (x % 30)], y * (w * 3 + 1) + 1 + x * 3);
  }
  return Buffer.concat([Buffer.from([137, 80, 78, 71, 13, 10, 26, 10]), chunk('IHDR', ihdr), chunk('IDAT', deflateSync(raw)), chunk('IEND', Buffer.alloc(0))]);
}

// Local database: migrations, an email "from" address (sign-in mail needs one), no leftover limits.
wrangler('d1', 'migrations', 'apply', 'chalkbook', '--local');
wrangler('d1', 'execute', 'chalkbook', '--local', '--command',
  "INSERT OR REPLACE INTO settings (key, value) VALUES ('email_from', 'smoke@example.com'); DELETE FROM rate_limits;");

let log = '';
const server = spawn('npx', ['wrangler', 'dev', '--port', PORT, '--ip', '127.0.0.1'], { env, stdio: ['ignore', 'pipe', 'pipe'], detached: true });
server.stdout.on('data', (d) => (log += d));
server.stderr.on('data', (d) => (log += d));

async function waitForServer() {
  for (let i = 0; i < 90; i++) {
    try {
      if ((await fetch(`${BASE}/api/health`)).ok) return;
    } catch {}
    await new Promise((r) => setTimeout(r, 1000));
  }
  fail(`wrangler dev did not start:\n${log.slice(-3000)}`);
}

// Local dev writes each sent email's text to a file and logs "Text: <path>".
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
  fail(`no sign-in email found in the wrangler log:\n${log.slice(-3000)}`);
}

// Client, quote, convert, send, client link, payment, expense with a receipt, trip.
async function walkScreens(page) {
  const dialog = () => page.getByRole('dialog');
  const getJson = (path) => page.evaluate(async (p) => (await fetch(p)).json(), path);

  await page.goto(`${BASE}/invoices`);
  await page.getByRole('button', { name: 'New quote' }).click();
  await dialog().getByRole('button', { name: 'Add new client' }).click();
  await dialog().getByLabel('Client name').fill('Maple Homes');
  await dialog().getByRole('button', { name: 'Add client' }).click();
  await dialog().getByLabel('Client', { exact: true }).locator('option:checked', { hasText: 'Maple Homes' }).waitFor({ state: 'attached' });
  await dialog().getByLabel('Description').fill('Replace water heater');
  await dialog().getByLabel('Unit price').fill('1200');
  await dialog().getByRole('button', { name: 'Save draft' }).click();
  await dialog().getByText('Saved as a draft: Q-0001').waitFor();
  await dialog().getByRole('link', { name: 'Open quote' }).click();
  await page.getByRole('heading', { name: 'Quote Q-0001' }).waitFor();
  step('client added and quote saved from the editor');

  await page.getByRole('button', { name: 'Turn into invoice' }).click();
  await page.getByRole('heading', { name: 'Invoice INV-0001' }).waitFor();
  await page.getByText('$1,356.00').first().waitFor(); // $1,200 + 13% HST, from the server
  await page.getByRole('button', { name: 'Mark as sent' }).click();
  await dialog().getByRole('button', { name: 'Mark as sent' }).click();
  await page.locator('.sp-badge', { hasText: 'Pending' }).waitFor();
  step('quote converted to INV-0001 and sent');

  await page.getByRole('button', { name: 'Copy client link' }).click();
  await page.getByText('Client link copied.').waitFor();
  const link = await page.evaluate(() => navigator.clipboard.readText());
  if (!/\/d\/[A-Za-z0-9_-]{20,}$/.test(link)) fail(`odd client link: ${link}`);
  const client = await page.context().newPage();
  await client.goto(link);
  await client.getByText('INV-0001').first().waitFor();
  await client.getByText('Maple Homes').first().waitFor();
  await client.close();
  step('client link copied and opened');

  await page.getByRole('button', { name: 'Mark paid' }).click();
  await dialog().getByRole('button', { name: 'Record payment' }).click();
  await page.locator('.sp-badge', { hasText: 'Paid' }).waitFor();
  step('payment recorded; invoice Paid');

  await page.goto(`${BASE}/expenses`);
  await page.getByRole('button', { name: 'Snap receipt' }).click();
  await dialog().getByLabel('Receipt photo').setInputFiles({ name: 'receipt.png', mimeType: 'image/png', buffer: pngBytes() });
  await dialog().getByAltText('The receipt you chose').waitFor();
  await dialog().getByLabel('Total paid (CAD)').fill('45.20');
  await dialog().getByLabel('GST/HST paid').fill('5.20');
  await dialog().getByLabel('Seller (optional)').fill('Home Depot');
  await dialog().getByLabel('Category').selectOption('materials');
  await dialog().getByRole('button', { name: 'Save expense' }).click();
  await page.getByRole('button', { name: /Home Depot/ }).waitFor();
  const [exp] = await getJson('/api/expenses');
  if (!exp?.hasReceipt) fail('the expense has no receipt after upload');
  const type = await page.evaluate(async (id) => (await fetch(`/api/expenses/${id}/receipt`)).headers.get('content-type'), exp.id);
  if (type !== 'image/jpeg') fail(`receipt stored as ${type}, expected image/jpeg`);
  step('expense saved with a shrunk JPEG receipt');

  // Escape in a nested confirm closes only the confirm: the edit survives, focus returns to Remove.
  await page.getByRole('button', { name: /Home Depot/ }).click();
  const form = page.getByRole('dialog', { name: 'Expense', exact: true });
  await form.getByLabel('Total paid (CAD)').fill('46.00');
  await form.getByRole('button', { name: 'Remove', exact: true }).click();
  const confirm = page.getByRole('dialog', { name: 'Remove this expense?' });
  await confirm.waitFor();
  await page.keyboard.press('Escape');
  await confirm.waitFor({ state: 'detached' });
  if (!(await form.isVisible())) fail('Escape in the confirm also closed the expense form');
  if ((await form.getByLabel('Total paid (CAD)').inputValue()) !== '46.00') fail('the edited total was lost');
  const focused = await page.evaluate(() => document.activeElement?.textContent?.trim());
  if (focused !== 'Remove') fail(`focus went to "${focused}", not back to Remove`);
  await form.getByRole('button', { name: 'Cancel' }).click();
  await form.waitFor({ state: 'detached' });
  step('Escape in the nested confirm closed only the confirm; edit kept, focus back on Remove');

  await page.getByRole('tab', { name: 'Trips' }).click();
  await page.getByRole('button', { name: 'Log trip' }).click();
  await dialog().getByLabel('Distance (km)').fill('42.5');
  await dialog().getByLabel('Note (optional)').fill('Supplier run');
  await dialog().getByRole('button', { name: 'Save trip' }).click();
  await page.getByText('42.5 km').first().waitFor();
  step('trip logged');

  if (process.env.SCREENS_DIR) await screenshots(page, process.env.SCREENS_DIR, exp.id);
}

async function screenshots(page, dir, expenseId) {
  mkdirSync(dir, { recursive: true });
  const [inv] = await page.evaluate(async () => (await fetch('/api/documents?kind=invoice')).json());
  const shots = [
    ['invoices', '/invoices'],
    ['quotes', '/invoices?tab=quotes'],
    ['deposits', '/invoices?tab=deposits'],
    ['invoice-view', `/invoices/${inv.id}`],
    ['editor', '/invoices/new'],
    ['expenses', '/expenses'],
    ['expense-form', `/expenses/${expenseId}`],
    ['trips', '/expenses?tab=trips'],
  ];
  for (const scheme of ['light', 'dark']) {
    await page.emulateMedia({ colorScheme: scheme });
    for (const width of [1440, 375]) {
      await page.setViewportSize({ width, height: width === 375 ? 812 : 900 });
      for (const [name, path] of shots) {
        await page.goto(BASE + path);
        await page.waitForLoadState('networkidle');
        await page.screenshot({ path: `${dir}/${name}-${width}-${scheme}.png`, fullPage: true });
      }
    }
  }
  await page.emulateMedia({ colorScheme: 'light' });
  await page.setViewportSize({ width: 1280, height: 720 });
  step(`screenshots saved to ${dir}`);
}

const browser = await chromium.launch({ executablePath: CHROME });
try {
  await waitForServer();
  const status = async (path) => (await fetch(BASE + path)).status;
  if ((await status('/api/me')) !== 401) fail('/api/me should be 401 when signed out');
  if ((await status('/')) !== 200) fail('/ should be 200');
  step('worker started; /api/me 401, / 200');

  const context = await browser.newContext({ permissions: ['clipboard-read', 'clipboard-write'] });
  const page = await context.newPage();
  const errors = [];
  page.on('pageerror', (e) => errors.push(String(e)));

  const email = `smoke-${Date.now()}@example.com`;
  await page.goto(`${BASE}/`);
  await page.waitForURL('**/signin');
  await page.getByLabel('Email').fill(email);
  await page.getByRole('button', { name: 'Email me a sign-in link' }).click();
  await page.getByText('Check your email').waitFor();
  step('sign-in link requested');

  const link = (await signInLink(email)).replace(/^https?:\/\/[^/]+/, BASE);
  await page.goto(link);
  await page.getByRole('button', { name: 'Sign in' }).click(); // server-rendered form POST
  await page.waitForURL('**/setup', { timeout: 15000 })
    .catch(async () => fail(`verify form did not sign in; at ${page.url()}: ${(await page.content()).slice(0, 300)}`));
  step('verify form POST accepted (real Origin), landed on Setup');

  await page.getByLabel('Business name').fill('Smoke Test Plumbing');
  await page.getByLabel('Province or territory').selectOption('ON');
  await page.getByRole('switch', { name: 'Registered for GST/HST' }).check();
  await page.getByLabel('Registered from').fill('2025-01-01');
  await page.getByRole('button', { name: /^Start using/ }).click();
  await page.waitForURL(`${BASE}/`);
  await page.getByText('Owed to you').waitFor();
  await page.getByText('Smoke Test Plumbing').first().waitFor();
  step('company created, Overview shown');

  await walkScreens(page);

  // Consent page: register a client, open /authorize signed in, press Approve.
  const REDIRECT = 'https://client.example/cb';
  const reg = await fetch(`${BASE}/register`, {
    method: 'POST',
    headers: { 'content-type': 'application/json' },
    body: JSON.stringify({ client_name: 'Smoke AI', redirect_uris: [REDIRECT], token_endpoint_auth_method: 'none',
      grant_types: ['authorization_code'], response_types: ['code'] }),
  });
  if (reg.status !== 201) fail(`client registration failed: ${reg.status} ${await reg.text()}`);
  const { client_id } = await reg.json();
  const q = new URLSearchParams({ response_type: 'code', client_id, redirect_uri: REDIRECT, state: 'smoke',
    code_challenge: 'E9Melhoa2OwvFrEMTJguCHaoeK1t8URWbuGJSstw-cM', code_challenge_method: 'S256', resource: `${BASE}/mcp` });
  let landed = '';
  await page.route(`${REDIRECT}**`, (route) => {
    landed = route.request().url();
    return route.fulfill({ status: 200, body: 'ok' });
  });
  await page.goto(`${BASE}/authorize?${q}`);
  await page.getByRole('button', { name: 'Approve' }).click(); // server-rendered form POST
  await page.waitForURL(`${REDIRECT}**`, { timeout: 15000 }).catch(() => fail(`consent POST failed; at ${page.url()}`));
  const back = new URL(landed);
  if (!back.searchParams.get('code') || back.searchParams.get('state') !== 'smoke') fail(`no code in ${landed}`);
  step('consent form POST accepted, redirected back with a code');

  if (errors.length) fail(`page errors: ${errors.join('; ')}`);
  console.log('smoke: OK');
} catch (e) {
  console.error(`smoke: FAILED\n${e.message ?? e}`);
  process.exitCode = 1;
} finally {
  await browser.close();
  // npx starts wrangler as a child: stop the whole process group.
  try {
    process.kill(-server.pid, 'SIGTERM');
  } catch {}
}
process.exit(process.exitCode ?? 0);
