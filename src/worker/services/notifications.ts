// GET /api/notifications: a list worked out on each read, newest first.
// - one per overdue invoice (at: the day after its due date)
// - one for AI entries waiting for a person's OK (at: the newest of them)
// - one when the small supplier figure is near or over (at: chargeFrom, or today when near)
// - one per expense that needs the seller's GST/HST number (at: when the expense was entered)
// `at` is a YYYY-MM-DD date (in the company's local date) or an ISO timestamp. users.
// notifications_seen_at is a UTC timestamp: a timestamp item is compared with it as is, a dated
// item with its local date in the company's time zone. `unseen` is true when an item is later
// than that (or there are items and it was never set). Links are app paths.
import type { CompanyRow } from '../company';
import { formatCents, humanDate } from '../format';
import { receiptFlags } from '../tax/itc';
import type { CompanyDb } from '../tenant';
import { listUnconfirmed } from './confirm';
import { addDays, companyToday } from './ledger';
import { smallSupplierFor } from './sales';

export interface Notification {
  kind: 'overdue_invoice' | 'ai_entries' | 'small_supplier' | 'needs_gst_number';
  title: string;
  body: string;
  link: string;
  at: string;
}

export async function listNotifications(
  cdb: CompanyDb,
  company: CompanyRow,
  seenAt: string | null,
  now: Date = new Date(),
): Promise<{ items: Notification[]; unseen: boolean }> {
  const today = companyToday(company, now);
  const items: Notification[] = [];

  const overdue = await cdb.all<{ id: string; number: string; due_date: string; client_name: string; balance: number }>(
    `SELECT d.id, d.number, d.due_date, c.name AS client_name,
       d.total_cents - (SELECT COALESCE(SUM(p.amount_cents), 0) FROM payments p
         WHERE p.company_id = ?1 AND p.document_id = d.id AND p.removed_at IS NULL) AS balance
     FROM documents d JOIN contacts c ON c.id = d.client_id AND c.company_id = ?1
     WHERE d.company_id = ?1 AND d.kind = 'invoice' AND d.status IN ('sent', 'partial')
       AND d.due_date IS NOT NULL AND d.due_date < ?2`,
    today,
  );
  for (const d of overdue) {
    items.push({
      kind: 'overdue_invoice',
      title: `Invoice ${d.number} is overdue`,
      body: `${d.client_name} owes ${formatCents(d.balance)}. It was due on ${d.due_date}.`,
      link: `/invoices/${d.id}`,
      at: addDays(d.due_date, 1),
    });
  }

  const unconfirmed = await listUnconfirmed(cdb);
  if (unconfirmed.length > 0) {
    const at = unconfirmed.map((u) => u.createdAt ?? u.date).reduce((a, b) => (a > b ? a : b));
    const n = unconfirmed.length;
    items.push({
      kind: 'ai_entries',
      title: n === 1 ? '1 entry added by AI needs your OK' : `${n} entries added by AI need your OK`,
      body: 'They count in your numbers already. Check each one and confirm it.',
      link: '/to-confirm',
      at,
    });
  }

  const small = await smallSupplierFor(cdb, company, now);
  if (small && small.status !== 'under') {
    items.push(
      small.chargeFrom && small.registerBy
        ? {
            kind: 'small_supplier',
            title: 'You need to register for GST/HST',
            body: `Your sales passed $30,000. Charge GST/HST from ${humanDate(small.chargeFrom)} and register with the CRA by ${humanDate(small.registerBy)}. Then turn it on in Settings.`,
            link: '/settings',
            at: small.chargeFrom,
          }
        : {
            kind: 'small_supplier',
            title: 'Your sales are close to $30,000',
            body: `Sales in the last four quarters are ${formatCents(small.lastFourQuartersCents)}. Past $30,000 you must register for GST/HST.`,
            link: '/settings',
            at: today,
          },
    );
  }

  const receipts = await cdb.all<{ id: string; seller_name: string | null; total_cents: number; tax_paid_cents: number; created_at: string }>(
    `SELECT id, seller_name, total_cents, tax_paid_cents, created_at FROM expenses
     WHERE company_id = ?1 AND removed_at IS NULL AND seller_gst_number IS NULL AND tax_paid_cents > 0`,
  );
  for (const e of receipts) {
    if (!receiptFlags({ totalCents: e.total_cents, taxPaidCents: e.tax_paid_cents, sellerGstNumber: null }).includes('needs_gst_number')) continue;
    items.push({
      kind: 'needs_gst_number',
      title: `Add the seller's GST/HST number${e.seller_name ? ` for ${e.seller_name}` : ''}`,
      body: `A receipt of ${formatCents(e.total_cents)} with tax needs the seller's GST/HST number to claim the tax back.`,
      link: `/expenses/${e.id}`,
      at: e.created_at,
    });
  }

  items.sort((a, b) => (a.at < b.at ? 1 : a.at > b.at ? -1 : 0));
  const seenDay = seenAt === null ? null : companyToday(company, new Date(seenAt));
  const later = (i: Notification) => (i.at.length === 10 ? i.at > seenDay! : i.at > seenAt!);
  const unseen = items.length > 0 && (seenAt === null || items.some(later));
  return { items, unseen };
}

// users has no company scope: read and written by the signed-in user's own id only.
export async function notificationsSeenAt(db: D1Database, userId: string): Promise<string | null> {
  const r = await db.prepare(`SELECT notifications_seen_at FROM users WHERE id = ?1`).bind(userId).first<{ notifications_seen_at: string | null }>();
  return r?.notifications_seen_at ?? null;
}

export async function markNotificationsSeen(db: D1Database, userId: string, now: Date = new Date()): Promise<{ seenAt: string }> {
  const seenAt = now.toISOString();
  await db.prepare(`UPDATE users SET notifications_seen_at = ?2 WHERE id = ?1`).bind(userId, seenAt).run();
  return { seenAt };
}
