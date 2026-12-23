import { Hono } from 'hono';
import { createMiddleware } from 'hono/factory';
import type { AppEnv } from '../auth/session';
import { normalizeEmail } from '../auth/magic';
import { getSetting, setSetting } from '../settings';
import { makeReviewLink, reviewLink, stopReviewLink } from '../auth/review';

// Behind requireUser. Admin settings are app-wide (not per company), so they use env.DB directly.
export const adminRoutes = new Hono<AppEnv>();

const requireAdmin = createMiddleware<AppEnv>(async (c, next) => {
  if (!c.var.user.isAdmin) return c.json({ error: 'forbidden' }, 403);
  await next();
});
adminRoutes.use('*', requireAdmin);

const PLAIN_KEYS = ['google_client_id', 'turnstile_site_key'] as const;
// The app's own address (https://...), used for links in emails sent outside a request (backups).
const URL_KEYS = ['app_url'] as const;
// Whole numbers above zero. Blank clears the setting (the default applies).
const NUMBER_KEYS = ['write_limit_per_hour'] as const;
// admin_email: who becomes admin on sign-in (auth/magic.ts findOrCreateUser).
const EMAIL_KEYS = ['email_from', 'support_email', 'privacy_contact_email', 'admin_email'] as const;
// Write-only: saved, never sent back. GET says only whether each is set.
const SECRET_KEYS = ['google_client_secret', 'turnstile_secret'] as const;
const MAX_LEN = 500;

// Read-only: written by sendEmail when a send fails ({ at, message }). Not accepted by PUT.
function lastEmailError(raw: string | null): { at: string; message: string } | null {
  if (!raw) return null;
  try {
    const v = JSON.parse(raw) as { at?: unknown; message?: unknown };
    return typeof v.at === 'string' && typeof v.message === 'string' ? { at: v.at, message: v.message } : null;
  } catch {
    return null;
  }
}

adminRoutes.get('/settings', async (c) => {
  const out: Record<string, string | boolean | null> = {};
  for (const k of [...PLAIN_KEYS, ...URL_KEYS, ...NUMBER_KEYS, ...EMAIL_KEYS]) out[k] = (await getSetting(c.env.DB, k)) || null;
  for (const k of SECRET_KEYS) out[`${k}_set`] = Boolean(await getSetting(c.env.DB, k));
  return c.json({ ...out, last_email_error: lastEmailError(await getSetting(c.env.DB, 'last_email_error')) });
});

adminRoutes.put('/settings', async (c) => {
  const body = await c.req.json().catch(() => null);
  if (typeof body !== 'object' || body === null || Array.isArray(body)) return c.json({ error: 'invalid_input' }, 422);
  const b = body as Record<string, unknown>;
  const writes: [string, string][] = [];
  for (const [k, v] of Object.entries(b)) {
    const isEmail = (EMAIL_KEYS as readonly string[]).includes(k);
    const isUrl = (URL_KEYS as readonly string[]).includes(k);
    const isNumber = (NUMBER_KEYS as readonly string[]).includes(k);
    const known =
      isEmail || isUrl || isNumber || (PLAIN_KEYS as readonly string[]).includes(k) || (SECRET_KEYS as readonly string[]).includes(k);
    if (!known || typeof v !== 'string' || v.length > MAX_LEN) return c.json({ error: 'invalid_input', field: k }, 422);
    const value = v.trim();
    if (isNumber && value) {
      if (!/^\d{1,7}$/.test(value) || Number(value) < 1) return c.json({ error: 'invalid_input', field: k }, 422);
      writes.push([k, String(Number(value))]);
    } else if (isUrl && value) {
      const u = URL.canParse(value) ? new URL(value) : null;
      if (!u || u.protocol !== 'https:' || u.pathname !== '/' || u.search || u.hash || u.username || u.password) {
        return c.json({ error: 'invalid_input', field: k }, 422);
      }
      writes.push([k, u.origin]);
    } else if (isEmail && value) {
      const e = normalizeEmail(value);
      if (!e) return c.json({ error: 'invalid_input', field: k }, 422);
      writes.push([k, e]);
    } else writes.push([k, value]);
  }
  for (const [k, v] of writes) await setSetting(c.env.DB, k, v);
  return c.json({ ok: true });
});

// The sign-in link for Claude and ChatGPT app reviewers (auth/review.ts).
adminRoutes.get('/review-link', async (c) => c.json({ link: await reviewLink(c.env, new URL(c.req.url).origin) }));
adminRoutes.post('/review-link', async (c) => c.json({ link: await makeReviewLink(c.env, new URL(c.req.url).origin) }));
adminRoutes.delete('/review-link', async (c) => {
  await stopReviewLink(c.env);
  return c.json({ link: null });
});

const COUNTED = ['contacts', 'jobs', 'documents', 'payments', 'expenses', 'trips', 'deposits'] as const;

// Read-only overview across all companies. Admin only, so it may read every company's rows
// with env.DB (counts only; no record contents leave this route).
adminRoutes.get('/usage', async (c) => {
  const companies = await c.env.DB
    .prepare(`SELECT id, name, created_at FROM companies ORDER BY created_at, id`)
    .all<{ id: string; name: string; created_at: string }>();
  const counts = new Map<string, Record<string, number>>();
  for (const t of COUNTED) {
    // Table names come from the constant list above, never from input.
    const rows = await c.env.DB
      .prepare(`SELECT company_id, COUNT(*) AS n FROM ${t} GROUP BY company_id`)
      .all<{ company_id: string; n: number }>();
    for (const r of rows.results) counts.set(r.company_id, { ...counts.get(r.company_id), [t]: r.n });
  }
  const bytes = await c.env.DB
    .prepare(`SELECT company_id, SUM(receipt_bytes) AS b FROM expenses GROUP BY company_id`)
    .all<{ company_id: string; b: number }>();
  const receiptBytes = new Map(bytes.results.map((r) => [r.company_id, r.b]));
  return c.json({
    companyCount: companies.results.length,
    companies: companies.results.map((co) => ({
      id: co.id,
      name: co.name,
      createdAt: co.created_at,
      counts: Object.fromEntries(COUNTED.map((t) => [t, counts.get(co.id)?.[t] ?? 0])),
      receiptBytes: receiptBytes.get(co.id) ?? 0,
    })),
  });
});
