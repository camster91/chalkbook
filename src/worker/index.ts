import { Hono } from 'hono';
import { requireUser, type AppEnv } from './auth/session';
import { sendMonthlyBackups } from './backup';
import type { Env } from './env';
import { purgeRemovedReceipts } from './purge';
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
import { reportRoutes } from './routes/reports';
import { tripRoutes } from './routes/trips';
import { htmlHeaders, originCheck } from './security';
import { limitWrites } from './write-limit';

export const app = new Hono<AppEnv>();

app.use('*', htmlHeaders);
app.use('*', originCheck);

app.get('/api/health', (c) => c.json({ ok: true }));
app.route('/api/auth', authRoutes);

// The client's link to a quote or invoice: no sign-in, found by its random token.
app.route('/d', publicRoutes);

// Everything below needs a signed-in user (and a company, except /api/company and /api/me).
app.use('/api/*', requireUser);
// After the Origin check (above) and sign-in; sign-in routes are mounted earlier and never counted.
app.use('/api/*', limitWrites);
app.route('/api', meRoutes);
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

// Unknown /api paths are JSON 404s; anything else is the React single-page app.
app.notFound((c) => {
  if (new URL(c.req.url).pathname.startsWith('/api/')) return c.json({ error: 'not_found' }, 404);
  return c.env.ASSETS.fetch(c.req.raw);
});

export const CRON_BACKUP = '0 13 1 * *';
export const CRON_PURGE = '0 8 * * *';

export default {
  fetch: app.fetch,
  async scheduled(controller, env, ctx) {
    if (controller.cron === CRON_BACKUP) ctx.waitUntil(sendMonthlyBackups(env));
    else if (controller.cron === CRON_PURGE) ctx.waitUntil(purgeRemovedReceipts(env));
    else console.error('unknown cron', controller.cron);
  },
} satisfies ExportedHandler<Env>;
