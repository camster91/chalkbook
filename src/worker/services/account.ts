// DELETE /api/account: erases the company, its user and its files. Person only.
import { bad } from '../company-fields';
import type { CompanyRow } from '../company';
import { REVIEW_EMAIL } from '../auth/review';
import { logoKey } from '../logo';
import type { CompanyDb } from '../tenant';
import { fail, ok, type Actor, type Result } from './types';

const R2_PAGE = 1000;

// `appDb` is used only for the app-wide last-admin check (users are not company records).
export async function deleteAccount(
  cdb: CompanyDb,
  company: CompanyRow,
  input: unknown,
  actor: Actor,
  bucket: R2Bucket,
  appDb: D1Database,
): Promise<Result<{ deleted: true }>> {
  if (actor.actor !== 'user' || !actor.userId) return fail({ status: 403, error: 'person_only' });
  if (company.id !== cdb.companyId) throw new Error('company mismatch');
  const name = typeof input === 'object' && input !== null ? (input as Record<string, unknown>).confirmName : undefined;
  // Case, spaces and punctuation do not matter; the letters and digits must all match.
  const key = (x: string) => x.toLowerCase().replace(/[^\p{L}\p{N}]+/gu, '');
  if (typeof name !== 'string' || key(name) === '' || key(name) !== key(company.name)) return fail(bad('confirmName'));
  if (await isLastAdmin(appDb, actor.userId)) return fail({ status: 409, error: 'last_admin' });

  // The database first, in one transaction: if it fails nothing is half-deleted.
  await cdb.eraseCompany();

  // Then the files. A file left behind by a failure here is unreachable (no row points at it);
  // a half-deleted database would not be acceptable, so this order.
  try {
    await eraseFiles(bucket, cdb.companyId);
  } catch (e) {
    console.error('account files not fully erased', cdb.companyId, e instanceof Error ? e.message : 'error');
  }
  return ok({ deleted: true });
}

// The only admin may not leave while other people use the app: nobody could run Admin after
// them. When they are the only user at all, they may. The app reviewers' sample account
// (auth/review.ts) is not a person, so it doesn't count.
async function isLastAdmin(db: D1Database, userId: string): Promise<boolean> {
  const r = await db
    .prepare(
      `SELECT (SELECT is_admin FROM users WHERE id = ?1) AS me,
         (SELECT COUNT(*) FROM users WHERE is_admin = 1 AND id <> ?1) AS admins,
         (SELECT COUNT(*) FROM users WHERE id <> ?1 AND email <> ?2) AS others`,
    )
    .bind(userId, REVIEW_EMAIL)
    .first<{ me: number | null; admins: number; others: number }>();
  return r !== null && r.me === 1 && r.admins === 0 && r.others > 0;
}

async function eraseFiles(bucket: R2Bucket, companyId: string): Promise<void> {
  const prefix = `receipts/${companyId}/`;
  let cursor: string | undefined;
  for (;;) {
    const page = await bucket.list({ prefix, cursor, limit: R2_PAGE });
    const keys = page.objects.map((o) => o.key).filter((k) => k.startsWith(prefix));
    if (keys.length) await bucket.delete(keys);
    if (!page.truncated) break;
    cursor = page.cursor;
  }
  await bucket.delete(logoKey(companyId));
}
