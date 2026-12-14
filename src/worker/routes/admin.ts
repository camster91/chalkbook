import { Hono } from 'hono';
import { createMiddleware } from 'hono/factory';
import type { AppEnv } from '../auth/session';
import { normalizeEmail } from '../auth/magic';
import { getSetting, setSetting } from '../settings';

// Behind requireUser. Admin settings are app-wide (not per company), so they use env.DB directly.
export const adminRoutes = new Hono<AppEnv>();

const requireAdmin = createMiddleware<AppEnv>(async (c, next) => {
  if (!c.var.user.isAdmin) return c.json({ error: 'forbidden' }, 403);
  await next();
});
adminRoutes.use('*', requireAdmin);

const PLAIN_KEYS = ['google_client_id', 'turnstile_site_key'] as const;
const EMAIL_KEYS = ['email_from', 'support_email', 'privacy_contact_email'] as const;
// Write-only: saved, never sent back. GET says only whether each is set.
const SECRET_KEYS = ['google_client_secret', 'turnstile_secret'] as const;
const MAX_LEN = 500;

adminRoutes.get('/settings', async (c) => {
  const out: Record<string, string | boolean | null> = {};
  for (const k of [...PLAIN_KEYS, ...EMAIL_KEYS]) out[k] = (await getSetting(c.env.DB, k)) || null;
  for (const k of SECRET_KEYS) out[`${k}_set`] = Boolean(await getSetting(c.env.DB, k));
  return c.json(out);
});

adminRoutes.put('/settings', async (c) => {
  const body = await c.req.json().catch(() => null);
  if (typeof body !== 'object' || body === null || Array.isArray(body)) return c.json({ error: 'invalid_input' }, 422);
  const b = body as Record<string, unknown>;
  const writes: [string, string][] = [];
  for (const [k, v] of Object.entries(b)) {
    const isEmail = (EMAIL_KEYS as readonly string[]).includes(k);
    const known = isEmail || (PLAIN_KEYS as readonly string[]).includes(k) || (SECRET_KEYS as readonly string[]).includes(k);
    if (!known || typeof v !== 'string' || v.length > MAX_LEN) return c.json({ error: 'invalid_input', field: k }, 422);
    const value = v.trim();
    if (isEmail && value) {
      const e = normalizeEmail(value);
      if (!e) return c.json({ error: 'invalid_input', field: k }, 422);
      writes.push([k, e]);
    } else writes.push([k, value]);
  }
  for (const [k, v] of writes) await setSetting(c.env.DB, k, v);
  return c.json({ ok: true });
});
