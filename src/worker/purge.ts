// Daily cron ("0 8 * * *"): erases the receipt photo of every expense removed more than 30 days
// ago. The row stays (removed); its receipt_key is cleared and an audit row with actor 'system'
// records it. The only cross-company step is listing which companies have such expenses.
import { auditStatement } from './audit';
import type { Env } from './env';
import { companyDb } from './tenant';

export const PURGE_AFTER_DAYS = 30;

export async function purgeRemovedReceipts(env: Env, now: Date = new Date()): Promise<number> {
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
      for (const r of rows) {
        // Only ever this company's own receipts.
        if (r.receipt_key.startsWith(`receipts/${companyId}/`)) await env.RECEIPTS.delete(r.receipt_key);
        await cdb.batch([
          {
            sql: `UPDATE expenses SET receipt_key = NULL, receipt_bytes = 0
                  WHERE company_id = ?1 AND id = ?2 AND removed_at IS NOT NULL AND removed_at < ?3`,
            params: [r.id, cutoff],
          },
          auditStatement({
            actor: 'system', entity: 'expense', entityId: r.id, action: 'update',
            before: { receiptBytes: r.receipt_bytes }, after: { receiptBytes: 0, receiptErased: true },
          }),
        ]);
        count++;
      }
    } catch (e) {
      console.error('receipt purge failed', companyId, e instanceof Error ? e.message : 'error');
    }
  }
  console.log('receipts purged', count);
  return count;
}
