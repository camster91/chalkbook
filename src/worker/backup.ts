// Monthly backup (cron "0 * 1-3 * *", every hour on the 1st to the 3rd): each company's user gets
// an email with the full download attached, or a sign-in link to it when it is over 5 MB. The only
// cross-company step is listing companies and their user's email; everything else per company goes
// through companyDb. One company's failure is logged (backup_log ok = 0) and never stops the others.
//
// D1 allows 1,000 queries per Worker invocation (Workers Paid; a batch counts as one), and every
// later query fails once that is used up. So each run backs up at most BACKUPS_PER_RUN companies
// that have no ok backup this month (UTC), and the next hourly run carries on: 72 runs a month,
// room for 72 x 24 = 1,728 companies. A company that failed MAX_TRIES times this month waits for
// next month, so failing companies cannot take every run's places.
import { APP_NAME } from '../shared/brand';
import { loadCompany } from './company';
import { sendEmail } from './email';
import type { Env } from './env';
import { buildFullDownload, fullFilename } from './export/pack';
import { readUpTo } from './export/zip';
import { companyToday } from './services/ledger';
import { getSetting } from './settings';
import { companyDb, newId, type CompanyDb } from './tenant';

export const MAX_ATTACH_BYTES = 5 * 1024 * 1024;

export const D1_QUERY_LIMIT = 1000;
// Queries for one company with a little data: the skip check, the company, the receipt total,
// one page for each of the 11 tables in the full download, one page of receipts and the log row
// (17 measured), rounded up to 20. tests/backup.test.ts checks the real count.
export const QUERIES_PER_COMPANY = 20;
// 1 + 24 x 20 = 481 queries: under half the limit, which leaves room for busy companies whose
// tables run to several 500-row pages.
export const BACKUPS_PER_RUN = 24;
const MAX_TRIES = 3;

export const BACKUP_BODY =
  `Here is this month's copy of your ${APP_NAME} records. CRA requires business records to be kept in Canada, ` +
  'so save this file on a computer or drive you keep in Canada.';
const SUBJECT = `Your ${APP_NAME} records for this month`;

const monthStart = (now: Date) => new Date(Date.UTC(now.getUTCFullYear(), now.getUTCMonth(), 1)).toISOString();

async function logBackup(cdb: CompanyDb, now: Date, bytes: number, ok: boolean): Promise<void> {
  await cdb.run(
    `INSERT INTO backup_log (id, company_id, sent_at, bytes, ok) VALUES (?2, ?1, ?3, ?4, ?5)`,
    newId(),
    now.toISOString(),
    bytes,
    ok ? 1 : 0,
  );
}

async function backupOne(env: Env, companyId: string, email: string, now: Date, appUrl: string | null): Promise<void> {
  const cdb = companyDb(env.DB, companyId);
  let size = 0;
  try {
    const done = await cdb.first(
      `SELECT 1 AS x FROM backup_log WHERE company_id = ?1 AND ok = 1 AND sent_at >= ?2 LIMIT 1`,
      monthStart(now),
    );
    if (done) return;
    const company = await loadCompany(env.DB, companyId);
    if (!company) return;
    // Receipts are stored in the zip as they are, so their bytes alone say when it cannot fit;
    // then the zip is not built at all. Otherwise it is read up to the cap and no further.
    const stored = await cdb.first<{ n: number }>(
      `SELECT COALESCE(SUM(receipt_bytes), 0) AS n FROM expenses WHERE company_id = ?1 AND receipt_key IS NOT NULL`,
    );
    let bytes: Uint8Array | null = null;
    size = stored?.n ?? 0;
    if (size <= MAX_ATTACH_BYTES) {
      const read = await readUpTo(await buildFullDownload(cdb, env, company), MAX_ATTACH_BYTES);
      size = read.size;
      bytes = read.bytes;
    }
    if (bytes) {
      await sendEmail(env, {
        to: email,
        subject: SUBJECT,
        text: BACKUP_BODY,
        attachments: [{ filename: fullFilename(companyToday(company, now)), type: 'application/zip', content: bytes }],
      });
    } else {
      if (!appUrl) throw new Error('app_url setting is not set, cannot send a download link');
      await sendEmail(env, {
        to: email,
        subject: SUBJECT,
        text:
          `${BACKUP_BODY}\n\nYour records are too large to attach this month. Download them here (you will need to sign in):\n` +
          `${appUrl}/api/export/all`,
      });
    }
    await logBackup(cdb, now, size, true);
  } catch (e) {
    // Only the company id and the error message: never the email body or file contents.
    console.error('monthly backup failed', companyId, e instanceof Error ? e.message : 'error');
    try {
      await logBackup(cdb, now, size, false);
    } catch (e2) {
      console.error('backup_log write failed', companyId, e2 instanceof Error ? e2.message : 'error');
    }
  }
}

function origin(v: string | null): string | null {
  if (!v || !URL.canParse(v)) return null;
  return new URL(v).origin;
}

export async function sendMonthlyBackups(env: Env, now: Date = new Date()): Promise<void> {
  const appUrl = origin(await getSetting(env.DB, 'app_url'));
  // Cross-company: ids and the one user's email only, for companies still waiting this month.
  const since = monthStart(now);
  const companies = await env.DB
    .prepare(
      `SELECT c.id AS id, u.email AS email FROM companies c JOIN users u ON u.company_id = c.id
       WHERE NOT EXISTS (SELECT 1 FROM backup_log b WHERE b.company_id = c.id AND b.ok = 1 AND b.sent_at >= ?1)
         AND (SELECT COUNT(*) FROM backup_log b WHERE b.company_id = c.id AND b.ok = 0 AND b.sent_at >= ?1) < ?2
       ORDER BY c.created_at, c.id LIMIT ?3`,
    )
    .bind(since, MAX_TRIES, BACKUPS_PER_RUN)
    .all<{ id: string; email: string }>();
  for (const c of companies.results) await backupOne(env, c.id, c.email, now, appUrl);
}
