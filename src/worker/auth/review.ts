// A sign-in link for app-directory reviewers (Claude, ChatGPT). They can't get our sign-in
// emails, so the admin makes one link that signs in to a sample account and nothing else.
// The link is kept in settings so the admin can copy it again; it works until it expires or
// the admin turns it off. The sample account is never an admin.
import type { Env } from '../env';
import { getSetting, setSetting } from '../settings';
import { findOrCreateUser } from './magic';
import { ensureSampleBusiness, SAMPLE_NAME, SAMPLE_VERSION } from './review-sample';
import { companyDb } from '../tenant';
import { randomHex } from './session';

// .invalid can never receive mail, so no one can sign in as this account any other way.
export const REVIEW_EMAIL = 'reviewer@review.invalid';
export const REVIEW_DAYS = 90;
const TOKEN_KEY = 'review_link_token';
const EXPIRES_KEY = 'review_link_expires';

export type ReviewLink = { url: string; expiresAt: string } | null;

export async function reviewLink(env: Env, origin: string, now = Date.now()): Promise<ReviewLink> {
  const token = await getSetting(env.DB, TOKEN_KEY);
  const expiresAt = await getSetting(env.DB, EXPIRES_KEY);
  if (!token || !expiresAt || Date.parse(expiresAt) <= now) return null;
  return { url: `${origin}/api/auth/review?token=${token}`, expiresAt };
}

export async function makeReviewLink(env: Env, origin: string, now = Date.now()): Promise<NonNullable<ReviewLink>> {
  // The reviewer account and its sample business, so the link opens a filled-in business.
  await reviewUserId(env);
  await setSetting(env.DB, TOKEN_KEY, randomHex(32));
  await setSetting(env.DB, EXPIRES_KEY, new Date(now + REVIEW_DAYS * 86_400_000).toISOString());
  return (await reviewLink(env, origin, now))!;
}

export async function stopReviewLink(env: Env): Promise<void> {
  await setSetting(env.DB, TOKEN_KEY, '');
  await setSetting(env.DB, EXPIRES_KEY, '');
}

export async function reviewTokenWorks(env: Env, token: string, now = Date.now()): Promise<boolean> {
  if (!/^[0-9a-f]{64}$/.test(token)) return false;
  const saved = await getSetting(env.DB, TOKEN_KEY);
  const expiresAt = await getSetting(env.DB, EXPIRES_KEY);
  return Boolean(saved && expiresAt && saved === token && Date.parse(expiresAt) > now);
}

// The sample account's user id, made on first use and never an admin. Its sample business is
// filled in the first time (auth/review-sample.ts), and never again while it has one.
export async function reviewUserId(env: Env): Promise<string | null> {
  if ((await getSetting(env.DB, VERSION_KEY)) !== SAMPLE_VERSION) await eraseOldSample(env);
  const id = await findOrCreateUser(env.DB, REVIEW_EMAIL);
  await env.DB.prepare(`UPDATE users SET is_admin = 0 WHERE email = ?1`).bind(REVIEW_EMAIL).run();
  if (id) {
    await ensureSampleBusiness(env, id);
    await setSetting(env.DB, VERSION_KEY, SAMPLE_VERSION);
  }
  return id;
}

const VERSION_KEY = 'review_sample_version';

// An older sample is erased so it is made again with today's contents. Only a company named as the
// sample, whose only user is the reviewer account, is ever erased.
async function eraseOldSample(env: Env): Promise<void> {
  const row = await env.DB
    .prepare(
      `SELECT c.id, c.name, (SELECT COUNT(*) FROM users WHERE company_id = c.id) AS users
       FROM users u JOIN companies c ON c.id = u.company_id WHERE u.email = ?1`,
    )
    .bind(REVIEW_EMAIL)
    .first<{ id: string; name: string; users: number }>();
  if (!row || row.name !== SAMPLE_NAME || row.users !== 1) return;
  await companyDb(env.DB, row.id).eraseCompany();
}
