// Real-browser smoke test: headless Chrome against `wrangler dev` with a local D1.
//   npm run build:web && npm run e2e
// Signs up by magic link (clicking the server-rendered verify form, which must carry a real
// Origin), creates a company on Setup, sees the Overview, then approves an AI connection on the
// /authorize consent page (another server-rendered form POST).
// Env: CHROME_PATH (default /usr/bin/google-chrome), E2E_PORT (default 8787).
import { execFileSync, spawn } from 'node:child_process';
import { readFileSync } from 'node:fs';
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

const browser = await chromium.launch({ executablePath: CHROME });
try {
  await waitForServer();
  const status = async (path) => (await fetch(BASE + path)).status;
  if ((await status('/api/me')) !== 401) fail('/api/me should be 401 when signed out');
  if ((await status('/')) !== 200) fail('/ should be 200');
  step('worker started; /api/me 401, / 200');

  const page = await browser.newPage();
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
  await page.getByRole('button', { name: /^Start using/ }).click();
  await page.waitForURL(`${BASE}/`);
  await page.getByText('Owed to you').waitFor();
  await page.getByText('Smoke Test Plumbing').first().waitFor();
  step('company created, Overview shown');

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
