import { Hono } from 'hono';
import type { AppEnv } from '../auth/session';
import { companyJson, createCompany, loadCompany, updateCompany, type CompanyRow } from '../company';
import { removeLogo, saveLogo } from '../logo';
import { firstTaxedInvoiceDate } from '../tax/summary';
import { companyDb } from '../tenant';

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
  return c.json(await withFirstTaxed(c.env.DB, row));
});

companyRoutes.patch('/company', async (c) => {
  const id = c.var.user.companyId;
  const before = id ? await loadCompany(c.env.DB, id) : null;
  if (!before) return c.json({ error: 'no_company' }, 404);
  const body = await c.req.json().catch(() => null);
  const res = await updateCompany(c.env.DB, c.var.user, before, body);
  if ('status' in res) return c.json({ error: res.error, field: res.field }, res.status);
  return c.json(await withFirstTaxed(c.env.DB, res));
});

// Settings warns before a registration change would leave invoices sent with tax outside it.
async function withFirstTaxed(db: D1Database, row: CompanyRow) {
  return { ...companyJson(row), firstTaxedInvoiceDate: await firstTaxedInvoiceDate(companyDb(db, row.id)) };
}

// The logo lives in R2 at logos/{companyId}. Only the owning company can read it for now.
companyRoutes.put('/company/logo', async (c) => {
  const { companyId, id } = c.var.user;
  if (!companyId) return c.json({ error: 'no_company' }, 404);
  const res = await saveLogo(c.env, companyId, id, c.req.raw);
  if (res === 'too_large') return c.json({ error: 'too_large' }, 413);
  if (res === 'bad_type') return c.json({ error: 'unsupported_type' }, 415);
  return c.json({ ok: true });
});

companyRoutes.get('/company/logo', async (c) => {
  const companyId = c.var.user.companyId;
  const row = companyId ? await loadCompany(c.env.DB, companyId) : null;
  const obj = row?.logo_key ? await c.env.RECEIPTS.get(row.logo_key) : null;
  if (!obj) return c.json({ error: 'not_found' }, 404);
  return new Response(obj.body, {
    headers: {
      'content-type': obj.httpMetadata?.contentType ?? 'application/octet-stream',
      'x-content-type-options': 'nosniff',
      'cache-control': 'private, no-cache',
    },
  });
});

companyRoutes.delete('/company/logo', async (c) => {
  const { companyId, id } = c.var.user;
  if (!companyId || !(await removeLogo(c.env, companyId, id))) return c.json({ error: 'not_found' }, 404);
  return c.json({ ok: true });
});
