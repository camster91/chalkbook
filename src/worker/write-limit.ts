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

// Counts one write for the company. Returns the seconds until the window resets when the count is
// over the limit, or null when the write may go ahead. The API middleware below and the MCP tools
// (src/worker/mcp/tools.ts) both call this, so they share one counter per company.
export async function countWrite(db: D1Database, companyId: string, now: number = Date.now()): Promise<number | null> {
  const start = Math.floor(now / HOUR_MS) * HOUR_MS;
  const row = await db
    .prepare(
      `INSERT INTO rate_limits (key, window_start, count) VALUES (?1, ?2, 1)
       ON CONFLICT (key, window_start) DO UPDATE SET count = count + 1
       RETURNING count`,
    )
    .bind(writesKey(companyId), new Date(start).toISOString())
    .first<{ count: number }>();
  if ((row?.count ?? 1) <= (await writeLimit(db))) return null;
  return Math.max(1, Math.ceil((start + HOUR_MS - now) / 1000));
}

export const limitWrites = createMiddleware<AppEnv>(async (c, next) => {
  const method = c.req.method;
  const companyId = c.var.user?.companyId;
  // The document preview only works out totals (nothing is stored), so typing never uses up the
  // limit; marking the bell seen only stamps the user's own row.
  const readOnly = c.req.path === '/api/documents/preview' || c.req.path === '/api/notifications/seen';
  if (method === 'GET' || method === 'HEAD' || readOnly || !companyId || c.req.path.startsWith('/api/admin/') || c.req.path === '/api/admin') {
    return next();
  }
  const retryAfter = await countWrite(c.env.DB, companyId);
  if (retryAfter !== null) {
    c.header('Retry-After', String(retryAfter));
    return c.json({ error: 'slow_down' }, 429);
  }
  await next();
});
