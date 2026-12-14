import { Hono } from 'hono';
import { requireUser, type AppEnv } from './auth/session';
import { adminRoutes } from './routes/admin';
import { authRoutes, meRoutes } from './routes/auth';
import { companyRoutes } from './routes/company';
import { contactRoutes } from './routes/contacts';
import { jobRoutes } from './routes/jobs';
import { htmlHeaders, originCheck } from './security';

const app = new Hono<AppEnv>();

app.use('*', htmlHeaders);
app.use('*', originCheck);

app.get('/api/health', (c) => c.json({ ok: true }));
app.route('/api/auth', authRoutes);

// Everything below needs a signed-in user (and a company, except /api/company and /api/me).
app.use('/api/*', requireUser);
app.route('/api', meRoutes);
app.route('/api', companyRoutes);
app.route('/api/contacts', contactRoutes);
app.route('/api/jobs', jobRoutes);
app.route('/api/admin', adminRoutes);

// Unknown /api paths are JSON 404s; anything else is the React single-page app.
app.notFound((c) => {
  if (new URL(c.req.url).pathname.startsWith('/api/')) return c.json({ error: 'not_found' }, 404);
  return c.env.ASSETS.fetch(c.req.raw);
});

export default app;
