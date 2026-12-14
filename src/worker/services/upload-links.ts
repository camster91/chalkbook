// No-login receipt upload links. An AI asks for one for an expense (get_receipt_upload_link); the
// person opens it on their phone and picks a photo. Only the SHA-256 hash of the token is stored.
// A link lasts 15 minutes and works once.
import { auditStatement } from '../audit';
import { sha256Hex } from '../auth/session';
import { loadCompany, type CompanyRow } from '../company';
import { companyDb, type CompanyDb } from '../tenant';
import { attachReceipt, getExpense, type ExpenseOut, type ReceiptOptions } from './expenses';
import { newPublicToken } from './documents';
import { conflict, fail, notFound, ok, type Actor, type Result } from './types';

export const UPLOAD_LINK_MINUTES = 15;
export const UPLOAD_TOKEN = /^[A-Za-z0-9_-]{32}$/;

export interface UploadLink {
  token: string;
  expiresAt: string;
}

// A new link for one of this company's expenses that is not removed.
export async function createUploadLink(
  cdb: CompanyDb,
  company: CompanyRow,
  expenseId: string,
  actor: Actor,
  now: Date = new Date(),
): Promise<Result<UploadLink>> {
  const e = await getExpense(cdb, company, expenseId);
  if (!e.ok) return notFound;
  if (e.value.removedAt) return conflict('removed');
  const token = newPublicToken();
  const expiresAt = new Date(now.getTime() + UPLOAD_LINK_MINUTES * 60_000).toISOString();
  await cdb.batch([
    {
      sql: `INSERT INTO upload_links (token_hash, company_id, expense_id, expires_at) VALUES (?2, ?1, ?3, ?4)`,
      params: [await sha256Hex(token), expenseId, expiresAt],
    },
    auditStatement({ ...actor, entity: 'expense', entityId: expenseId, action: 'update', after: { uploadLinkExpiresAt: expiresAt } }),
  ]);
  return ok({ token, expiresAt });
}

export interface FoundLink {
  cdb: CompanyDb;
  company: CompanyRow;
  tokenHash: string;
  expenseId: string;
  sellerName: string | null;
}

// The one unscoped read: the token's hash gives the company id, and everything after goes
// through companyDb for that company (the same pattern as the public document link).
// 'gone' is a link that was used or has expired.
export async function findUploadLink(db: D1Database, token: string, now: Date = new Date()): Promise<FoundLink | 'not_found' | 'gone'> {
  if (!UPLOAD_TOKEN.test(token)) return 'not_found';
  const tokenHash = await sha256Hex(token);
  const hit = await db
    .prepare(`SELECT company_id, expense_id, expires_at, used_at FROM upload_links WHERE token_hash = ?1`)
    .bind(tokenHash)
    .first<{ company_id: string; expense_id: string; expires_at: string; used_at: string | null }>();
  if (!hit) return 'not_found';
  if (hit.used_at || hit.expires_at <= now.toISOString()) return 'gone';
  const company = await loadCompany(db, hit.company_id);
  if (!company) return 'not_found';
  const cdb = companyDb(db, hit.company_id);
  const e = await getExpense(cdb, company, hit.expense_id);
  return { cdb, company, tokenHash, expenseId: hit.expense_id, sellerName: e.ok ? e.value.sellerName : null };
}

// Stores the file through the same receipt service as the app (type sniffing, 2 MB, storage
// limit). The link is claimed first in one guarded statement, so of two posts at once only one
// gets through; if the receipt is then refused, the claim is let go and the link still works.
export async function useUploadLink(
  link: FoundLink,
  file: Uint8Array,
  opts: ReceiptOptions,
  now: Date = new Date(),
): Promise<Result<ExpenseOut>> {
  const at = now.toISOString();
  const claimed = await link.cdb.first<{ expense_id: string }>(
    `UPDATE upload_links SET used_at = ?3
     WHERE company_id = ?1 AND token_hash = ?2 AND used_at IS NULL AND expires_at > ?3
     RETURNING expense_id`,
    link.tokenHash,
    at,
  );
  if (!claimed) return fail({ status: 409, error: 'gone' });
  const res = await attachReceipt(link.cdb, link.company, claimed.expense_id, { read: async () => file }, { actor: 'user' }, opts);
  if (!res.ok) {
    await link.cdb.run(
      `UPDATE upload_links SET used_at = NULL WHERE company_id = ?1 AND token_hash = ?2 AND used_at = ?3`,
      link.tokenHash,
      at,
    );
  }
  return res;
}
