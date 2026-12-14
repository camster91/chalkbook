// Per-company write limit: at most `write_limit_per_hour` (admin setting, default 300) non-GET
// /api requests per company per fixed one-hour window, kept as an atomic upsert on rate_limits
// (the same pattern as the sign-in link limits). Runs after requireUser, so sign-in routes (mounted
// before it) are never counted; the admin page is skipped; users without a company are skipped.
import { createMiddleware } from 'hono/factory';
import type { AppEnv } from './auth/session';
import { getSetting } from './settings';
import { writesKey } from './tenant';

export const DEFAULT_WRITE_LIMIT = 300;
const HOUR_MS = 3_600_000;

export async function writeLimit(db: D1Database): Promise<number> {
  const v = await getSetting(db, 'write_limit_per_hour');
  const n = v && /^\d{1,7}$/.test(v) ? Number(v) : 0;
  return n > 0 ? n : DEFAULT_WRITE_LIMIT;
}

export const limitWrites = createMiddleware<AppEnv>(async (c, next) => {
  const method = c.req.method;
  const companyId = c.var.user?.companyId;
  if (method === 'GET' || method === 'HEAD' || !companyId || c.req.path.startsWith('/api/admin/') || c.req.path === '/api/admin') {
    return next();
  }
  const now = Date.now();
  const start = Math.floor(now / HOUR_MS) * HOUR_MS;
  const row = await c.env.DB
    .prepare(
      `INSERT INTO rate_limits (key, window_start, count) VALUES (?1, ?2, 1)
       ON CONFLICT (key, window_start) DO UPDATE SET count = count + 1
       RETURNING count`,
    )
    .bind(writesKey(companyId), new Date(start).toISOString())
    .first<{ count: number }>();
  if ((row?.count ?? 1) > (await writeLimit(c.env.DB))) {
    c.header('Retry-After', String(Math.max(1, Math.ceil((start + HOUR_MS - now) / 1000))));
    return c.json({ error: 'slow_down' }, 429);
  }
  await next();
});
