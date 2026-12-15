import { APP_NAME } from '../../shared/brand';
import type { Env } from '../env';
import { sendEmail } from '../email';
import { newId } from '../tenant';
import { getSetting } from '../settings';
import { randomHex, sha256Hex } from './session';

const TOKEN_MINUTES = 15;
const HOUR_MS = 3_600_000;
const EMAIL_LIMIT = 5;
const IP_LIMIT = 20;

export function normalizeEmail(v: unknown): string | null {
  if (typeof v !== 'string') return null;
  const e = v.trim().toLowerCase();
  return e.length <= 254 && /^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(e) ? e : null;
}

// Both limits are fixed one-hour windows kept as atomic upserts on rate_limits, so concurrent
// requests cannot all read a low count. Per email (keyed by the email's hash): 5. Per IP: 20.
// Returns false when the request is over a limit.
async function hit(db: D1Database, key: string, windowStart: string): Promise<number> {
  const row = await db
    .prepare(
      `INSERT INTO rate_limits (key, window_start, count) VALUES (?1, ?2, 1)
       ON CONFLICT (key, window_start) DO UPDATE SET count = count + 1
       RETURNING count`,
    )
    .bind(key, windowStart)
    .first<{ count: number }>();
  return row?.count ?? 1;
}

async function withinLimits(db: D1Database, email: string, ip: string, now: number): Promise<boolean> {
  const windowStart = new Date(Math.floor(now / HOUR_MS) * HOUR_MS).toISOString();
  const [emailCount, ipCount] = [
    await hit(db, `link-email:${await sha256Hex(email)}`, windowStart),
    await hit(db, `link-ip:${ip}`, windowStart),
  ];
  return emailCount <= EMAIL_LIMIT && ipCount <= IP_LIMIT;
}

// 'failed': the email could not be sent (the error is logged and shown on the admin page).
export type LinkResult = 'sent' | 'limited' | 'failed';

// Housekeeping on every link request: tokens expired over a day ago, counters over two hours old.
async function cleanup(db: D1Database, now: number): Promise<void> {
  await db.batch([
    db.prepare(`DELETE FROM login_tokens WHERE expires_at < ?1`).bind(new Date(now - 24 * HOUR_MS).toISOString()),
    db.prepare(`DELETE FROM rate_limits WHERE window_start < ?1`).bind(new Date(now - 2 * HOUR_MS).toISOString()),
  ]);
}

export async function requestLink(env: Env, email: string, ip: string, origin: string): Promise<LinkResult> {
  const now = Date.now();
  await cleanup(env.DB, now);
  if (!(await withinLimits(env.DB, email, ip, now))) return 'limited';
  const token = randomHex(32);
  const expires = new Date(now + TOKEN_MINUTES * 60_000).toISOString();
  await env.DB.prepare(`INSERT INTO login_tokens (token_hash, email, expires_at) VALUES (?1, ?2, ?3)`)
    .bind(await sha256Hex(token), email, expires)
    .run();
  const link = `${origin}/api/auth/verify?token=${token}`;
  try {
    await sendEmail(env, {
      to: email,
      subject: `Your ${APP_NAME} sign-in link`,
      text:
        `Use this link to sign in to ${APP_NAME}. It works once and expires in ${TOKEN_MINUTES} minutes.\n\n` +
        `${link}\n\nIf you did not ask for this, you can ignore this email.`,
    });
  } catch {
    // sendEmail has already logged it (without the address) and stored it for the admin page.
    // The person is told plainly that no email went out rather than told to check their inbox.
    return 'failed';
  }
  return 'sent';
}

// True when the token exists, is unused and is not expired. Does not consume it, so a mail
// scanner opening the link cannot burn it.
export async function isLinkValid(db: D1Database, token: string): Promise<boolean> {
  return (await linkEmail(db, token)) !== null;
}

/** The email a still-usable link was sent to, or null. Does not use the link up. */
export async function linkEmail(db: D1Database, token: string): Promise<string | null> {
  if (!/^[0-9a-f]{64}$/.test(token)) return null;
  const row = await db
    .prepare(`SELECT email FROM login_tokens WHERE token_hash = ?1 AND used_at IS NULL AND expires_at > ?2`)
    .bind(await sha256Hex(token), new Date().toISOString())
    .first<{ email: string }>();
  return row?.email ?? null;
}

// Consumes the token (single use, not expired) and returns the user id, creating the user on
// first sign-in. The first user ever created is the admin. Returns null for any bad token.
export async function verifyLink(db: D1Database, token: string): Promise<string | null> {
  if (!/^[0-9a-f]{64}$/.test(token)) return null;
  const nowIso = new Date().toISOString();
  const hash = await sha256Hex(token);
  const used = await db
    .prepare(
      `UPDATE login_tokens SET used_at = ?2 WHERE token_hash = ?1 AND used_at IS NULL AND expires_at > ?2 RETURNING email`,
    )
    .bind(hash, nowIso)
    .first<{ email: string }>();
  if (!used) return null;
  return findOrCreateUser(db, used.email);
}

// Returns the user id for this (already normalized) email, creating the user on first sign-in.
// Shared by the email link and Google sign-in. Who becomes admin:
// - admin_email set (Admin page): only a user signing in with that email, new or existing.
//   Existing admins stay admins.
// - admin_email not set: the first user ever created.
export async function findOrCreateUser(db: D1Database, email: string): Promise<string | null> {
  const adminEmail = normalizeEmail(await getSetting(db, 'admin_email'));
  const isAdminEmail = adminEmail !== null && adminEmail === email;
  await db
    .prepare(
      `INSERT OR IGNORE INTO users (id, email, is_admin, created_at)
       SELECT ?1, ?2, CASE WHEN ?4 = 1 THEN 1 WHEN ?5 = 1 THEN 0 WHEN EXISTS (SELECT 1 FROM users) THEN 0 ELSE 1 END, ?3`,
    )
    .bind(newId(), email, new Date().toISOString(), isAdminEmail ? 1 : 0, adminEmail !== null ? 1 : 0)
    .run();
  if (isAdminEmail) await db.prepare(`UPDATE users SET is_admin = 1 WHERE email = ?1 AND is_admin = 0`).bind(email).run();
  const user = await db.prepare(`SELECT id FROM users WHERE email = ?1`).bind(email).first<{ id: string }>();
  return user?.id ?? null;
}
