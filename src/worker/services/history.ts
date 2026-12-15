// The change history of one record: its audit_log rows, newest first.
import { bad } from '../company-fields';
import { formatCents } from '../format';
import type { CompanyDb } from '../tenant';
import { MAX_ID } from './links';
import { fail, ok, type Result } from './types';

// Every entity name audit() is called with (see the services and company.ts / logo.ts).
export const HISTORY_ENTITIES = ['company', 'contact', 'job', 'document', 'payment', 'deposit', 'expense', 'trip'] as const;

export interface HistoryRow {
  id: string;
  at: string;
  actor: 'user' | 'ai' | 'system';
  userId: string | null;
  entity: string;
  entityId: string;
  action: string;
  before: unknown;
  after: unknown;
  // Rows of related records shown in a document's history, in plain words.
  summary?: string;
}

const parse = (s: string | null): unknown => (s === null ? null : JSON.parse(s));

// GET /api/history?entity=&id=
export async function recordHistory(cdb: CompanyDb, query: Record<string, string | undefined>): Promise<Result<HistoryRow[]>> {
  const { entity, id } = query;
  if (!(HISTORY_ENTITIES as readonly unknown[]).includes(entity)) return fail(bad('entity'));
  if (typeof id !== 'string' || id === '' || id.length > MAX_ID) return fail(bad('id'));
  type Raw = {
    id: string; at: string; actor: HistoryRow['actor']; user_id: string | null; entity: string; entity_id: string;
    action: string; before_json: string | null; after_json: string | null; quote_number?: string | null;
  };
  // A document's history also shows its payments, and (for an invoice made from a quote) the
  // quote's convert row. Separate scoped queries (companyDb allows no OR), merged newest first.
  const COLS = `a.rowid AS rn, a.id, a.at, a.actor, a.user_id, a.entity, a.entity_id, a.action, a.before_json, a.after_json`;
  const own = await cdb.all<Raw & { rn: number }>(
    `SELECT ${COLS} FROM audit_log a WHERE a.company_id = ?1 AND a.entity = ?2 AND a.entity_id = ?3`,
    entity,
    id,
  );
  const extra: (Raw & { rn: number })[] = [];
  if (entity === 'document') {
    for (const side of ['after_json', 'before_json']) {
      extra.push(...(await cdb.all<Raw & { rn: number }>(
        `SELECT ${COLS} FROM audit_log a WHERE a.company_id = ?1 AND a.entity = 'payment'
           AND json_extract(a.${side}, '$.documentId') = ?2`,
        id,
      )));
    }
    extra.push(...(await cdb.all<Raw & { rn: number }>(
      `SELECT ${COLS}, (SELECT d.number FROM documents d WHERE d.company_id = ?1 AND d.id = a.entity_id) AS quote_number
       FROM audit_log a WHERE a.company_id = ?1 AND a.entity = 'document' AND a.action = 'convert'
         AND json_extract(a.after_json, '$.invoiceId') = ?2`,
      id,
    )));
  }
  const seen = new Set<string>();
  const rows = [...own, ...extra]
    .filter((r) => !seen.has(r.id) && seen.add(r.id))
    .sort((a, b) => (a.at === b.at ? b.rn - a.rn : a.at < b.at ? 1 : -1));
  return ok(rows.map((r) => {
    const before = parse(r.before_json) as Record<string, unknown> | null;
    const after = parse(r.after_json) as Record<string, unknown> | null;
    const out: HistoryRow = {
      id: r.id, at: r.at, actor: r.actor, userId: r.user_id, entity: r.entity, entityId: r.entity_id, action: r.action,
      before, after,
    };
    if (entity === 'document' && r.entity === 'payment') {
      const cents = Number((after ?? before)?.amountCents ?? 0);
      const word = r.action === 'create' ? 'recorded' : r.action === 'delete' ? 'removed' : r.action === 'restore' ? 'restored' : r.action === 'confirm' ? 'checked' : 'changed';
      out.summary = `Payment of ${formatCents(cents)} ${word}`;
    } else if (entity === 'document' && r.action === 'convert' && r.entity_id !== id) {
      out.summary = `Made from quote ${r.quote_number ?? ''}`.trim();
    }
    return out;
  }));
}
