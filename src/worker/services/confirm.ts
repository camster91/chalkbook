// Entries an AI added that no person has confirmed yet, and the person-only action that confirms
// them. Never offer confirmItemsByPerson to the AI (no MCP tool): a person must check each entry.
import { auditStatement } from '../audit';
import { bad, isFail, type Fail } from '../company-fields';
import type { CompanyRow } from '../company';
import type { CompanyDb } from '../tenant';
import { fail, ok, type Actor, type Result } from './types';

export const CONFIRM_KINDS = ['document', 'payment', 'expense', 'trip', 'deposit'] as const;
export type ConfirmKind = (typeof CONFIRM_KINDS)[number];

const MAX_ITEMS = 200;
const MAX_ID = 100;
const CHUNK = 90; // D1 allows 100 bound parameters per statement

// Fixed table per kind and whether it has removed_at (documents are never removed).
const TABLES: Record<ConfirmKind, { table: string; removable: boolean }> = {
  document: { table: 'documents', removable: false },
  payment: { table: 'payments', removable: true },
  expense: { table: 'expenses', removable: true },
  trip: { table: 'trips', removable: true },
  deposit: { table: 'deposits', removable: true },
};

export interface UnconfirmedItem {
  kind: ConfirmKind;
  id: string;
  date: string;
  title: string;
  amountCents: number | null;
  enteredBy: 'user' | 'ai';
  createdAt: string | null;
}

interface Row {
  id: string;
  date: string;
  title: string;
  amount_cents: number | null;
  entered_by: 'user' | 'ai';
  created_at: string | null;
}

// One scoped query per kind; non-removed rows with no confirmed_at.
const QUERIES: Record<ConfirmKind, string> = {
  document: `SELECT d.id, d.issue_date AS date,
      (CASE d.kind WHEN 'invoice' THEN 'Invoice ' ELSE 'Quote ' END) || d.number || ' for ' || c.name AS title,
      d.total_cents AS amount_cents, d.entered_by, d.created_at
    FROM documents d JOIN contacts c ON c.id = d.client_id AND c.company_id = ?1
    WHERE d.company_id = ?1 AND d.confirmed_at IS NULL`,
  payment: `SELECT p.id, p.paid_date AS date, 'Payment on ' || d.number AS title, p.amount_cents, p.entered_by,
      NULL AS created_at
    FROM payments p JOIN documents d ON d.id = p.document_id AND d.company_id = ?1
    WHERE p.company_id = ?1 AND p.confirmed_at IS NULL AND p.removed_at IS NULL`,
  expense: `SELECT id, expense_date AS date, COALESCE(seller_name, category) AS title, total_cents AS amount_cents,
      entered_by, created_at
    FROM expenses WHERE company_id = ?1 AND confirmed_at IS NULL AND removed_at IS NULL`,
  trip: `SELECT id, trip_date AS date, COALESCE(note, 'Trip') AS title, NULL AS amount_cents, entered_by, NULL AS created_at
    FROM trips WHERE company_id = ?1 AND confirmed_at IS NULL AND removed_at IS NULL`,
  deposit: `SELECT dp.id, dp.received_date AS date, 'Deposit from ' || c.name AS title, dp.amount_cents, dp.entered_by,
      NULL AS created_at
    FROM deposits dp JOIN contacts c ON c.id = dp.client_id AND c.company_id = ?1
    WHERE dp.company_id = ?1 AND dp.confirmed_at IS NULL AND dp.removed_at IS NULL`,
};

// GET /api/unconfirmed: newest date first.
export async function listUnconfirmed(cdb: CompanyDb): Promise<UnconfirmedItem[]> {
  const lists = await Promise.all(
    CONFIRM_KINDS.map(async (kind) =>
      (await cdb.all<Row>(QUERIES[kind])).map((r): UnconfirmedItem => ({
        kind, id: r.id, date: r.date, title: r.title, amountCents: r.amount_cents, enteredBy: r.entered_by, createdAt: r.created_at,
      })),
    ),
  );
  const key = (x: UnconfirmedItem) => `${x.date}|${x.createdAt ?? ''}|${x.id}`;
  return lists.flat().sort((a, b) => (key(a) < key(b) ? 1 : key(a) > key(b) ? -1 : 0));
}

function checkItems(input: unknown): { kind: ConfirmKind; id: string }[] | Fail {
  if (typeof input !== 'object' || input === null || Array.isArray(input)) return bad('body');
  const items = (input as Record<string, unknown>).items;
  if (!Array.isArray(items) || items.length < 1 || items.length > MAX_ITEMS) return bad('items');
  const seen = new Set<string>();
  const out: { kind: ConfirmKind; id: string }[] = [];
  for (const it of items) {
    if (typeof it !== 'object' || it === null || Array.isArray(it)) return bad('items');
    const { kind, id } = it as Record<string, unknown>;
    if (!(CONFIRM_KINDS as readonly unknown[]).includes(kind)) return bad('items');
    if (typeof id !== 'string' || id === '' || id.length > MAX_ID) return bad('items');
    const key = `${kind}:${id}`;
    if (seen.has(key)) continue;
    seen.add(key);
    out.push({ kind: kind as ConfirmKind, id });
  }
  return out;
}

// POST /api/confirm { items: [{ kind, id }] } (1 to 200). Person only. Every item must be a
// non-removed row of this company, or nothing is confirmed (422). Items already confirmed are
// left as they are. One audit row per item confirmed, all in one batch.
export async function confirmItemsByPerson(
  cdb: CompanyDb,
  _company: CompanyRow,
  input: unknown,
  actor: Actor,
  now: Date = new Date(),
): Promise<Result<{ confirmed: number }>> {
  if (actor.actor !== 'user' || !actor.userId) return fail({ status: 403, error: 'person_only' });
  const items = checkItems(input);
  if (isFail(items)) return fail(items);

  const pending: { kind: ConfirmKind; id: string }[] = [];
  for (const kind of CONFIRM_KINDS) {
    const ids = items.filter((i) => i.kind === kind).map((i) => i.id);
    const { table, removable } = TABLES[kind];
    for (let i = 0; i < ids.length; i += CHUNK) {
      const chunk = ids.slice(i, i + CHUNK);
      const marks = chunk.map((_, n) => `?${n + 2}`).join(', ');
      const rows = await cdb.all<{ id: string; confirmed_at: string | null }>(
        `SELECT id, confirmed_at FROM ${table} WHERE company_id = ?1 AND id IN (${marks})${removable ? ' AND removed_at IS NULL' : ''}`,
        ...chunk,
      );
      if (rows.length !== chunk.length) return fail(bad('items'));
      for (const r of rows) if (r.confirmed_at === null) pending.push({ kind, id: r.id });
    }
  }

  const at = now.toISOString();
  await cdb.batch(
    pending.flatMap(({ kind, id }) => [
      {
        sql: `UPDATE ${TABLES[kind].table} SET confirmed_at = ?3 WHERE company_id = ?1 AND id = ?2 AND confirmed_at IS NULL`,
        params: [id, at],
      },
      auditStatement({ ...actor, entity: kind, entityId: id, action: 'confirm', before: { confirmedAt: null }, after: { confirmedAt: at } }),
    ]),
  );
  return ok({ confirmed: pending.length });
}
