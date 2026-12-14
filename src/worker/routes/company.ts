import { Hono } from 'hono';
import type { AppEnv } from '../auth/session';
import { companyJson, createCompany, loadCompany, updateCompany } from '../company';

// Behind requireUser; works for a user who has no company yet.
export const companyRoutes = new Hono<AppEnv>();

companyRoutes.post('/company', async (c) => {
  const body = await c.req.json().catch(() => null);
  const res = await createCompany(c.env.DB, c.var.user, body);
  if (res === 'exists') return c.json({ error: 'company_exists' }, 409);
  if ('status' in res) return c.json({ error: res.error, field: res.field }, res.status);
  return c.json(companyJson(res), 201);
});

companyRoutes.get('/company', async (c) => {
  const id = c.var.user.companyId;
  const row = id ? await loadCompany(c.env.DB, id) : null;
  if (!row) return c.json({ error: 'no_company' }, 404);
  return c.json(companyJson(row));
});

companyRoutes.patch('/company', async (c) => {
  const id = c.var.user.companyId;
  const before = id ? await loadCompany(c.env.DB, id) : null;
  if (!before) return c.json({ error: 'no_company' }, 404);
  const body = await c.req.json().catch(() => null);
  const res = await updateCompany(c.env.DB, c.var.user, before, body);
  if ('status' in res) return c.json({ error: res.error, field: res.field }, res.status);
  return c.json(companyJson(res));
});
