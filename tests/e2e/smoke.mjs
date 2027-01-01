// Real-browser smoke test: headless Chrome against `wrangler dev` with a local D1.
//   npm run build:web && npm run e2e
// Signs up by magic link (clicking the server-rendered verify form, which must carry a real
// Origin), creates a company on Setup, sees the Overview, then approves an AI connection on the
// /authorize consent page (another server-rendered form POST).
// Then it walks the working screens: a client and a quote from the editor, convert, send, the
// client link, a payment, an expense with a receipt photo, and a trip; then a job, the GST/HST
// summary, the bookkeeper pack download, OK on an AI entry, the connect page and Admin.
// Before signing in it opens Privacy and Terms and checks the install manifest.
// Env: CHROME_PATH (default /usr/bin/google-chrome), E2E_PORT (default 8787),
//   SCREENS_DIR (optional: save screenshots of every screen there: light at 1440, 768 and 375 px,
//   dark at 1440 and 375 px; motion is turned off so each shot shows the settled screen).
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
const sql = (command) => wrangler('d1', 'execute', 'chalkbook', '--local', '--command', command);

async function walkScreens(page, email) {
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
  await page.getByRole('button', { name: 'Send to client' }).click();
  await dialog().getByText('$1,356.00').waitFor(); // the final total, from the server's send preview
  await dialog().getByRole('button', { name: 'Send to client' }).click();
  await dialog().getByText(/Copy the link or download the PDF and send it to your client/).waitFor();
  await dialog().getByRole('link', { name: 'Download PDF' }).waitFor();
  await dialog().getByRole('button', { name: 'Done' }).click();
  await page.locator('.sp-badge', { hasText: 'Pending' }).waitFor();
  step('quote converted to INV-0001 and sent with Send to client (final total shown, link and PDF offered)');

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

  await page.getByRole('button', { name: 'Record payment' }).click();
  await dialog().getByRole('button', { name: 'Record payment' }).click();
  await page.locator('.sp-badge', { hasText: 'Paid' }).waitFor();
  step('payment recorded; invoice Paid');

  await page.goto(`${BASE}/expenses`);
  await page.getByRole('button', { name: 'Snap receipt' }).click();
  await dialog().getByLabel('Receipt photo').setInputFiles({ name: 'receipt.png', mimeType: 'image/png', buffer: pngBytes() });
  await dialog().getByAltText('The receipt you chose').waitFor();
  await dialog().getByLabel('Total paid (CAD)').fill('45.20');
  await dialog().getByLabel('GST/HST paid').fill('5.20');
  await dialog().getByRole('button', { name: /More details/ }).click();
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
  // The edit is unsaved, so Cancel asks before throwing it away.
  let asked = '';
  page.once('dialog', (d) => {
    asked = d.message();
    void d.accept();
  });
  await form.getByRole('button', { name: 'Cancel' }).click();
  await form.waitFor({ state: 'detached' });
  if (!/Discard your changes/.test(asked)) fail(`Cancel with typed changes did not ask first (got "${asked}")`);
  step('Escape in the nested confirm closed only the confirm; edit kept, focus back on Remove; Cancel asked before discarding');

  await page.getByRole('tab', { name: 'Trips' }).click();
  await page.getByRole('button', { name: 'Log trip' }).click();
  await dialog().getByLabel('Distance (km)').fill('42.5');
  await dialog().getByLabel('Note (optional)').fill('Supplier run');
  await dialog().getByRole('button', { name: 'Save trip' }).click();
  await page.getByText('42.5 km').first().waitFor();
  step('trip logged');

  await page.goto(`${BASE}/jobs`);
  await page.getByRole('button', { name: 'New job' }).click();
  await dialog().getByLabel('Job name').fill('Basement bathroom');
  await dialog().getByLabel('Client').selectOption({ label: 'Maple Homes' });
  await dialog().getByRole('button', { name: 'Save job' }).click();
  await page.getByRole('link', { name: /Basement bathroom/ }).click();
  await page.getByRole('heading', { name: 'Basement bathroom' }).waitFor();
  await page.getByText('Nothing on this job yet.').waitFor();
  const jobUrl = page.url();
  await page.goto(`${BASE}/expenses?tab=trips`);
  await page.getByRole('button', { name: /Supplier run/ }).click();
  await dialog().getByLabel('Job (optional)').selectOption({ label: 'Basement bathroom' });
  await dialog().getByRole('button', { name: 'Save trip' }).click();
  await dialog().waitFor({ state: 'detached' });
  await page.goto(jobUrl);
  await page.getByRole('region', { name: 'Trips' }).getByText('42.5 km').waitFor();
  step('job added; the trip moved onto it shows on the job');

  // GST/HST for the current filing period: INV-0001 is $1,200 plus $156 HST, from the server.
  await page.goto(`${BASE}/reports?tab=hst`);
  const hst = page.getByRole('region', { name: 'GST/HST summary' });
  await hst.getByText('$1,200.00').waitFor();
  await hst.getByText('$156.00').waitFor();
  await hst.getByText('Check these numbers before you file. Chalkbook is a tool, not a licensed accountant.').waitFor();
  step('GST/HST summary for the current period shows the server figures and the notice');

  const [download] = await Promise.all([page.waitForEvent('download'), page.getByRole('link', { name: 'Download bookkeeper pack' }).click()]);
  const zip = readFileSync(await download.path());
  if (zip.subarray(0, 2).toString() !== 'PK' || !download.suggestedFilename().endsWith('.zip')) fail(`pack is not a zip: ${download.suggestedFilename()}`);
  step(`bookkeeper pack downloaded (${download.suggestedFilename()}, ${zip.length} bytes)`);

  // An AI entry: mark the trip and the expense as added by AI (no AI app in this test), then OK the trip.
  const scope = `company_id = (SELECT company_id FROM users WHERE email = '${email}')`;
  sql(`UPDATE trips SET entered_by = 'ai', confirmed_at = NULL WHERE ${scope}; UPDATE expenses SET entered_by = 'ai', confirmed_at = NULL WHERE ${scope};`);
  await page.goto(`${BASE}/to-confirm`);
  await page.getByRole('heading', { name: 'AI entries to check' }).waitFor();
  await page.getByRole('button', { name: 'OK Supplier run' }).click();
  await dialog().getByRole('button', { name: 'OK it' }).click();
  await page.getByRole('button', { name: 'OK Supplier run' }).waitFor({ state: 'detached' });
  await page.getByRole('link', { name: 'Home Depot' }).waitFor();
  const left = await getJson('/api/unconfirmed');
  if (left.length !== 1 || left[0].kind !== 'expense') fail(`unexpected unconfirmed list: ${JSON.stringify(left)}`);
  step('AI-added trip checked and OK’d; the expense still waits');

  await page.goto(`${BASE}/settings`);
  await page.getByRole('heading', { name: 'Connect Claude or ChatGPT' }).waitFor();
  await page.getByText(`${BASE}/mcp`, { exact: true }).waitFor();
  step('connect section shows the MCP address');

  // Admin: the first user of a fresh database is the admin; a reused local database may have older
  // users, so make sure this one is.
  const me = await getJson('/api/me');
  if (!me.isAdmin) sql(`UPDATE users SET is_admin = 1 WHERE email = '${email}'`);
  await page.goto(`${BASE}/admin`);
  await page.getByRole('heading', { name: 'Admin', exact: true }).waitFor();
  await page.locator('#sidebar').getByRole('link', { name: 'Admin' }).waitFor();
  await page.getByRole('region', { name: 'Usage by company' }).getByText('Smoke Test Plumbing').first().waitFor();
  await page.getByText('Send email from').waitFor();
  step(`Admin opened${me.isAdmin ? ' (first user)' : ' (made admin for this run)'}; usage lists the company`);
}

const SHOT_SIZES = [
  ['light', 1440, 900],
  ['light', 768, 1024],
  ['light', 375, 812],
  ['dark', 1440, 900],
  ['dark', 375, 812],
];

async function shoot(page, dir, shots) {
  mkdirSync(dir, { recursive: true });
  await page.emulateMedia({ reducedMotion: 'reduce' });
  for (const [scheme, width, height] of SHOT_SIZES) {
    await page.emulateMedia({ colorScheme: scheme });
    await page.setViewportSize({ width, height });
    for (const [name, path] of shots) {
      await page.goto(BASE + path);
      await page.waitForLoadState('networkidle');
      await page.screenshot({ path: `${dir}/${name}-${width}-${scheme}.png`, fullPage: true });
    }
  }
  await page.emulateMedia({ colorScheme: 'light', reducedMotion: 'no-preference' });
  await page.setViewportSize({ width: 1280, height: 720 });
}

async function screenshots(page, dir) {
  const [expense] = await page.evaluate(async () => (await fetch('/api/expenses')).json());
  const expenseId = expense.id;
  mkdirSync(dir, { recursive: true });
  const [inv] = await page.evaluate(async () => (await fetch('/api/documents?kind=invoice')).json());
  const [job] = await page.evaluate(async () => (await fetch('/api/jobs')).json());
  const [client] = await page.evaluate(async () => (await fetch('/api/contacts?type=client')).json());
  const shots = [
    ['overview', '/'],
    ['jobs', '/jobs'],
    ['job-detail', `/jobs/${job.id}`],
    ['clients', '/clients'],
    ['subcontractors', '/clients?type=sub'],
    ['client-detail', `/clients/${client.id}`],
    ['reports-hst', '/reports?tab=hst'],
    ['reports-year', '/reports?tab=year'],
    ['settings', '/settings'],
    ['to-confirm', '/to-confirm'],
    ['admin', '/admin'],
    ['invoices', '/invoices'],
    ['quotes', '/invoices?tab=quotes'],
    ['deposits', '/invoices?tab=deposits'],
    ['invoice-view', `/invoices/${inv.id}`],
    ['editor', '/invoices/new'],
    ['expenses', '/expenses'],
    ['expense-form', `/expenses/${expenseId}`],
    ['trips', '/expenses?tab=trips'],
  ];
  await shoot(page, dir, shots);
  step(`screenshots saved to ${dir}`);
}

const browser = await chromium.launch({ executablePath: CHROME });
try {
  await waitForServer();
  const status = async (path) => (await fetch(BASE + path)).status;
  const signedOut = await (await fetch(`${BASE}/api/me`)).json();
  if (signedOut.signedIn !== false) fail('/api/me should say signedIn: false when signed out');
  if ((await status('/api/company')) !== 401) fail('/api/company should be 401 when signed out');
  if ((await status('/favicon.ico')) !== 200) fail('/favicon.ico should exist');
  if ((await status('/nope.png')) !== 404) fail('/nope.png should be 404');
  if ((await status('/')) !== 200) fail('/ should be 200');
  step('worker started; signed-out /api/me says so (no 401), /api/company 401, favicon 200, /nope.png 404, / 200');

  const context = await browser.newContext({ permissions: ['clipboard-read', 'clipboard-write'] });
  const page = await context.newPage();
  const errors = [];
  page.on('pageerror', (e) => errors.push(String(e)));

  // Signed out: Privacy and Terms open, the manifest is linked and served with its icons.
  await page.goto(`${BASE}/privacy`);
  await page.getByRole('heading', { name: 'Privacy', level: 1 }).waitFor();
  await page.getByText('to be reviewed by a lawyer').first().waitFor();
  await page.goto(`${BASE}/terms`);
  await page.getByRole('heading', { name: 'Terms of use', level: 1 }).waitFor();
  const manifestHref = await page.locator('link[rel="manifest"]').getAttribute('href');
  if (manifestHref !== '/manifest.webmanifest') fail(`manifest link is ${manifestHref}`);
  const manifest = await (await fetch(BASE + manifestHref)).json();
  if (manifest.display !== 'standalone' || !manifest.icons?.length) fail('manifest is missing display or icons');
  for (const i of manifest.icons) if ((await status(i.src)) !== 200) fail(`icon ${i.src} not served`);
  step('Privacy and Terms open signed out; manifest linked with its icons');

  const email = `smoke-${Date.now()}@example.com`;
  // The home page: signed out, / is the marketing page; Start free goes to sign-in, which shows the tally mark.
  await page.goto(`${BASE}/`);
  await page.getByRole('heading', { level: 1, name: 'Free bookkeeping for Canadian trades and studios.' }).waitFor();
  const startHref = await page.getByRole('link', { name: 'Start free' }).first().getAttribute('href');
  if (startHref !== '/signin?new=1') fail(`Start free links to ${startHref}`);
  const homeImages = await page.evaluate(async () => {
    for (const i of document.images) i.loading = 'eager';
    await Promise.all([...document.images].map((i) => i.decode().catch(() => {})));
    return [...document.images].filter((i) => !i.naturalWidth).map((i) => i.src);
  });
  if (homeImages.length) fail(`home page images did not load: ${homeImages.join(', ')}`);
  await page.setViewportSize({ width: 375, height: 812 });
  const homeWidth = await page.evaluate(() => document.documentElement.scrollWidth);
  if (homeWidth > 375) fail(`home page scrolls sideways at 375 px (${homeWidth})`);
  await page.setViewportSize({ width: 1280, height: 720 });
  await page.getByRole('link', { name: 'Start free' }).first().click();
  await page.waitForURL('**/signin?new=1');
  await page.getByRole('heading', { name: 'Start free with your email' }).waitFor();
  const markBg = await page.locator('.sp-mark').first().evaluate((el) => getComputedStyle(el).backgroundImage);
  if (!markBg.includes('chalkbook-mark')) fail(`sign-in mark background is ${markBg}`);
  step('signed-out / shows the home page (h1, Start free to /signin, images load, no sideways scroll at 375 px); sign-in shows the tally mark');
  if (process.env.SCREENS_DIR) {
    await shoot(page, process.env.SCREENS_DIR, [['home', '/'], ['signin', '/signin'], ['signin-new', '/signin?new=1'], ['privacy', '/privacy'], ['terms', '/terms']]);
  }
  await page.goto(`${BASE}/signin`);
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
  if (process.env.SCREENS_DIR) {
    await shoot(page, process.env.SCREENS_DIR, [['setup', '/setup']]);
    await page.goto(`${BASE}/setup`);
  }

  await page.getByLabel('Business name').fill('Smoke Test Plumbing');
  await page.getByLabel('Province or territory').selectOption('ON');
  await page.getByRole('switch', { name: 'Registered for GST/HST' }).check();
  await page.getByLabel('GST/HST number').fill('123456789RT0001');
  await page.getByLabel('Registered from').fill('2025-01-01');
  await page.getByRole('button', { name: /^Start using/ }).click();
  await page.waitForURL(`${BASE}/`);
  await page.getByText('Owed to you').waitFor();
  await page.getByText('Smoke Test Plumbing').first().waitFor();
  await page.goto(`${BASE}/`);
  await page.getByText('Owed to you').waitFor(); // signed in, / is the app overview, not the home page
  step('company created, Overview shown (and / still shows it when signed in)');

  // An open tab after a deploy: the Settings code file from the old build is gone (404). The app
  // reloads once and shows Settings, never the router's raw error.
  let settingsChunk = 0;
  const oldChunk = /\/assets\/Settings-[^/]+\.js$/;
  await page.route(oldChunk, (route) => (settingsChunk++ === 0 ? route.fulfill({ status: 404, body: 'Not found' }) : route.continue()));
  await page.getByRole('link', { name: 'Settings' }).first().click();
  await page.getByRole('heading', { name: 'Settings', level: 1 }).waitFor();
  if (settingsChunk < 2) fail(`expected the page to reload and fetch Settings again (fetched ${settingsChunk} times)`);
  if (/Unexpected Application Error/.test(await page.content())) fail('raw router error shown');
  await page.unroute(oldChunk);
  step('a missing code file after a deploy reloads the page once and Settings opens');

  await walkScreens(page, email);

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

  await page.goto(`${BASE}/settings`);
  await page.getByRole('button', { name: 'Disconnect Smoke AI' }).waitFor();
  step('the new connection is listed in Settings with Disconnect');

  if (process.env.SCREENS_DIR) await screenshots(page, process.env.SCREENS_DIR);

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
