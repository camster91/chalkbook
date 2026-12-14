// Daily cron ("0 8 * * *"): erases the receipt photo of every expense removed more than 30 days
// ago. The row stays (removed); its receipt_key is cleared and an audit row with actor 'system'
// records it. The only cross-company step is listing which companies have such expenses.
//
// Order per expense: the database first, then R2. The UPDATE re-checks, inside its own batch, that
// the expense is still removed past the cutoff with the same receipt; if not (restored meanwhile),
// it sets the NOT NULL receipt_bytes to NULL so the whole batch, audit row included, rolls back,
// and the photo is left alone. If the R2 delete then fails, the object is only orphaned.
import { auditStatement } from './audit';
import type { Env } from './env';
import { companyDb, type CompanyDb } from './tenant';

export const PURGE_AFTER_DAYS = 30;

export interface PurgeHooks {
  // Tests only: runs after a company's expenses are selected and before any is purged.
  afterSelect?: (companyId: string, ids: string[]) => Promise<void>;
}

const isGuard = (e: unknown) => e instanceof Error && /NOT NULL constraint failed: expenses\.receipt_bytes\b/.test(e.message);

// True when this expense's receipt was erased; false when it no longer qualifies.
async function purgeOne(
  cdb: CompanyDb,
  bucket: R2Bucket,
  r: { id: string; receipt_key: string; receipt_bytes: number },
  cutoff: string,
): Promise<boolean> {
  try {
    await cdb.batch([
      {
        sql: `UPDATE expenses SET receipt_key = NULL, receipt_bytes = CASE
                WHEN removed_at IS NOT NULL AND removed_at < ?3 AND receipt_key = ?4 THEN 0 ELSE NULL END
              WHERE company_id = ?1 AND id = ?2`,
        params: [r.id, cutoff, r.receipt_key],
      },
      auditStatement({
        actor: 'system', entity: 'expense', entityId: r.id, action: 'update',
        before: { receiptBytes: r.receipt_bytes }, after: { receiptBytes: 0, receiptErased: true },
      }),
    ]);
  } catch (e) {
    if (isGuard(e)) return false;
    throw e;
  }
  // Only ever this company's own receipts.
  if (r.receipt_key.startsWith(`receipts/${cdb.companyId}/`)) {
    try {
      await bucket.delete(r.receipt_key);
    } catch (e) {
      console.error('receipt erase from storage failed', cdb.companyId, e instanceof Error ? e.message : 'error');
    }
  }
  return true;
}

export async function purgeRemovedReceipts(env: Env, now: Date = new Date(), hooks: PurgeHooks = {}): Promise<number> {
  const cutoff = new Date(now.getTime() - PURGE_AFTER_DAYS * 86_400_000).toISOString();
  const companies = await env.DB
    .prepare(`SELECT DISTINCT company_id FROM expenses WHERE removed_at IS NOT NULL AND removed_at < ?1 AND receipt_key IS NOT NULL`)
    .bind(cutoff)
    .all<{ company_id: string }>();
  let count = 0;
  for (const { company_id: companyId } of companies.results) {
    const cdb = companyDb(env.DB, companyId);
    try {
      const rows = await cdb.all<{ id: string; receipt_key: string; receipt_bytes: number }>(
        `SELECT id, receipt_key, receipt_bytes FROM expenses
         WHERE company_id = ?1 AND removed_at IS NOT NULL AND removed_at < ?2 AND receipt_key IS NOT NULL`,
        cutoff,
      );
      await hooks.afterSelect?.(companyId, rows.map((r) => r.id));
      for (const r of rows) if (await purgeOne(cdb, env.RECEIPTS, r, cutoff)) count++;
    } catch (e) {
      console.error('receipt purge failed', companyId, e instanceof Error ? e.message : 'error');
    }
  }
  console.log('receipts purged', count);
  return count;
}
