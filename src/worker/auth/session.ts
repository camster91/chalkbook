import { createMiddleware } from 'hono/factory';
import { deleteCookie, getCookie, setCookie } from 'hono/cookie';
import type { Context } from 'hono';
import type { Env } from '../env';
import { companyDb, type CompanyDb } from '../tenant';

export const SESSION_COOKIE = 'cb_session';
const SESSION_DAYS = 30;

export interface AuthUser {
  id: string;
  email: string;
  companyId: string | null;
  isAdmin: boolean;
}

export type AppEnv = {
  Bindings: Env;
  // cdb is only set when the user has a company; routes that run without one must not read it.
  Variables: { user: AuthUser; cdb: CompanyDb };
};

export async function sha256Hex(input: string): Promise<string> {
  const buf = await crypto.subtle.digest('SHA-256', new TextEncoder().encode(input));
  return [...new Uint8Array(buf)].map((b) => b.toString(16).padStart(2, '0')).join('');
}

export function randomHex(bytes: number): string {
  const a = crypto.getRandomValues(new Uint8Array(bytes));
  return [...a].map((b) => b.toString(16).padStart(2, '0')).join('');
}

// Returns the raw cookie value. Only its SHA-256 hash is stored.
export async function createSession(db: D1Database, userId: string): Promise<string> {
  const raw = randomHex(32);
  const expires = new Date(Date.now() + SESSION_DAYS * 86_400_000).toISOString();
  await db
    .prepare(`INSERT INTO sessions (id, user_id, expires_at) VALUES (?1, ?2, ?3)`)
    .bind(await sha256Hex(raw), userId, expires)
    .run();
  return raw;
}

export async function readSession(db: D1Database, raw: string): Promise<AuthUser | null> {
  const hash = await sha256Hex(raw);
  const row = await db
    .prepare(
      `SELECT u.id, u.email, u.company_id, u.is_admin, s.expires_at
       FROM sessions s JOIN users u ON u.id = s.user_id
       WHERE s.id = ?1`,
    )
    .bind(hash)
    .first<{ id: string; email: string; company_id: string | null; is_admin: number; expires_at: string }>();
  if (!row) return null;
  if (row.expires_at <= new Date().toISOString()) {
    await db.prepare(`DELETE FROM sessions WHERE id = ?1`).bind(hash).run();
    return null;
  }
  return { id: row.id, email: row.email, companyId: row.company_id, isAdmin: row.is_admin === 1 };
}

// The company a user belongs to, or null when the user is gone (account deleted) or has none.
// Bearer-token callers (the MCP tools) check this on every call, so a deleted account's tokens stop working.
export async function userCompanyId(db: D1Database, userId: string): Promise<string | null> {
  const row = await db.prepare(`SELECT company_id FROM users WHERE id = ?1`).bind(userId).first<{ company_id: string | null }>();
  return row?.company_id ?? null;
}

export async function destroySession(db: D1Database, raw: string): Promise<void> {
  await db.prepare(`DELETE FROM sessions WHERE id = ?1`).bind(await sha256Hex(raw)).run();
}

export function setSessionCookie(c: Context, raw: string): void {
  setCookie(c, SESSION_COOKIE, raw, {
    httpOnly: true,
    secure: true,
    sameSite: 'Lax',
    path: '/',
    maxAge: SESSION_DAYS * 86_400,
  });
}

export function clearSessionCookie(c: Context): void {
  deleteCookie(c, SESSION_COOKIE, { path: '/', secure: true });
}

export function sessionCookieValue(c: Context): string | undefined {
  return getCookie(c, SESSION_COOKIE);
}

// Routes that work for a signed-in user who has not set up a company yet. The first user is the
// admin and needs the admin page before (or without) creating a company.
const NO_COMPANY_OK = new Set(['/api/company', '/api/me', '/api/admin/settings', '/api/admin/usage']);

export const requireUser = createMiddleware<AppEnv>(async (c, next) => {
  const raw = sessionCookieValue(c);
  const user = raw ? await readSession(c.env.DB, raw) : null;
  if (!user) return c.json({ error: 'unauthorized' }, 401);
  c.set('user', user);
  if (user.companyId) c.set('cdb', companyDb(c.env.DB, user.companyId));
  else if (!NO_COMPANY_OK.has(c.req.path)) return c.json({ error: 'needs_company' }, 409);
  await next();
});
