import { Hono } from 'hono';
import type { Env } from '../env';
import { normalizeEmail, requestLink, verifyLink } from '../auth/magic';
import {
  clearSessionCookie,
  createSession,
  destroySession,
  sessionCookieValue,
  setSessionCookie,
  type AppEnv,
} from '../auth/session';

// Public: no session needed.
export const authRoutes = new Hono<{ Bindings: Env }>();

authRoutes.post('/link', async (c) => {
  const body = (await c.req.json().catch(() => null)) as { email?: unknown } | null;
  const email = normalizeEmail(body?.email);
  if (!email) return c.json({ error: 'invalid_email' }, 400);
  const ip = c.req.header('cf-connecting-ip') ?? 'unknown';
  const result = await requestLink(c.env, email, ip, new URL(c.req.url).origin);
  if (result === 'limited') return c.json({ error: 'rate_limited' }, 429);
  return c.json({ ok: true });
});

authRoutes.get('/verify', async (c) => {
  const userId = await verifyLink(c.env.DB, c.req.query('token') ?? '');
  if (!userId) return c.json({ error: 'invalid_token' }, 400);
  setSessionCookie(c, await createSession(c.env.DB, userId));
  return c.redirect('/', 302);
});

authRoutes.post('/logout', async (c) => {
  const raw = sessionCookieValue(c);
  if (raw) await destroySession(c.env.DB, raw);
  clearSessionCookie(c);
  return c.json({ ok: true });
});

// Behind requireUser.
export const meRoutes = new Hono<AppEnv>();

meRoutes.get('/me', (c) => {
  const { id, email, companyId, isAdmin } = c.var.user;
  return c.json({ id, email, companyId, isAdmin });
});
