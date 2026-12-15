// The Hono app: every route except what the OAuth provider answers itself (see index.ts).
// Kept apart from index.ts so the Worker entry exports only its default handler: the Workers
// runtime refuses to start when the entry module has other named exports.
import { Hono } from 'hono';
import { getCookie } from 'hono/cookie';
import { requireUser, SESSION_COOKIE, type AppEnv } from './auth/session';
import { accountRoutes } from './routes/account';
import { adminRoutes } from './routes/admin';
import { authRoutes, meRoutes } from './routes/auth';
import { companyRoutes } from './routes/company';
import { contactRoutes } from './routes/contacts';
import { depositRoutes } from './routes/deposits';
import { documentRoutes } from './routes/documents';
import { expenseRoutes } from './routes/expenses';
import { exportRoutes } from './routes/export';
import { historyRoutes } from './routes/history';
import { jobRoutes } from './routes/jobs';
import { overviewRoutes } from './routes/overview';
import { paymentRoutes } from './routes/payments';
import { publicRoutes } from './routes/public';
import { publicInfoRoutes } from './routes/public-info';
import { reportRoutes } from './routes/reports';
import { tripRoutes } from './routes/trips';
import { uploadRoutes } from './routes/upload';
import { connectionRoutes, oauthRoutes } from './mcp/oauth';
import { HTML_SECURITY_HEADERS, htmlHeaders, originCheck } from './security';
import { limitWrites } from './write-limit';

export const app = new Hono<AppEnv>();

app.use('*', htmlHeaders);
app.use('*', originCheck);

app.get('/api/health', (c) => c.json({ ok: true }));
app.route('/api/auth', authRoutes);
// Support and privacy contact addresses for the signed-out pages.
app.route('/api/public-info', publicInfoRoutes);

// The client's link to a quote or invoice: no sign-in, found by its random token.
app.route('/d', publicRoutes);

// No-login receipt upload page, found by its random token (see services/upload-links.ts).
app.route('/u', uploadRoutes);

// The OAuth consent page for connecting an AI app (/authorize). Needs a signed-in session.
app.route('/', oauthRoutes);

// Signed in or not (see routes/auth.ts).
app.route('/api', meRoutes);

// Everything below needs a signed-in user (and a company, except /api/company).
app.use('/api/*', requireUser);
// After the Origin check (above) and sign-in; sign-in routes are mounted earlier and never counted.
app.use('/api/*', limitWrites);
app.route('/api', companyRoutes);
app.route('/api/contacts', contactRoutes);
app.route('/api/jobs', jobRoutes);
app.route('/api/documents', documentRoutes);
app.route('/api/payments', paymentRoutes);
app.route('/api/deposits', depositRoutes);
app.route('/api/expenses', expenseRoutes);
app.route('/api/trips', tripRoutes);
app.route('/api/reports', reportRoutes);
app.route('/api', overviewRoutes);
app.route('/api/admin', adminRoutes);
app.route('/api/export', exportRoutes);
app.route('/api/history', historyRoutes);
app.route('/api', accountRoutes);
app.route('/api/connections', connectionRoutes);

// An unexpected error: plain JSON on /api (never Hono's text page), logged without record
// contents. Other paths get a plain 500.
app.onError((err, c) => {
  console.error('unhandled error', new URL(c.req.url).pathname, err instanceof Error ? err.message : 'error');
  if (new URL(c.req.url).pathname.startsWith('/api/')) return c.json({ error: 'server_error' }, 500);
  return new Response('Something went wrong', {
    status: 500,
    headers: { 'content-type': 'text/plain; charset=utf-8', 'cache-control': 'no-store', ...HTML_SECURITY_HEADERS },
  });
});

// The front door: a visitor with no session cookie gets the static marketing page (built from
// src/web/home.html; assets serve home.html at /home), anyone with a cookie gets the app. A stale
// cookie still gets the app, which sends them to /signin itself. HEAD is answered by this route too.
app.get('/', async (c) => {
  if (getCookie(c, SESSION_COOKIE)) {
    const res = await c.env.ASSETS.fetch(new Request(new URL('/', c.req.url), c.req.raw));
    const out = new Response(res.body, res);
    out.headers.append('vary', 'Cookie');
    return out;
  }
  // A fresh request without the client's conditional headers, so the page is never a 304 that
  // a cache could reuse for a signed-in visitor; and never cached, whatever the status.
  const method = c.req.method === 'HEAD' ? 'HEAD' : 'GET';
  const res = await c.env.ASSETS.fetch(new Request(new URL('/home', c.req.url), { method }));
  const out = new Response(res.body, res);
  out.headers.set('cache-control', 'no-store');
  return out;
});

// Unknown /api paths are JSON 404s, and so is a missing file (a path whose last part has an
// extension, like /favicon.png): a browser asking for an icon or script must not get the app's
// HTML. Anything else is a screen of the React single-page app.
app.notFound((c) => {
  const path = new URL(c.req.url).pathname;
  if (path.startsWith('/api/')) return c.json({ error: 'not_found' }, 404);
  if (/\.[a-z0-9]+$/i.test(path.split('/').pop() ?? '')) {
    return new Response('Not found', {
      status: 404,
      headers: { 'content-type': 'text/plain; charset=utf-8', 'cache-control': 'no-store', ...HTML_SECURITY_HEADERS },
    });
  }
  return c.env.ASSETS.fetch(new Request(new URL('/', c.req.url), c.req.raw));
});
