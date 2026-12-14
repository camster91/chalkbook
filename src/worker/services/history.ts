// The change history of one record: its audit_log rows, newest first.
import { bad } from '../company-fields';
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
}

const parse = (s: string | null): unknown => (s === null ? null : JSON.parse(s));

// GET /api/history?entity=&id=
export async function recordHistory(cdb: CompanyDb, query: Record<string, string | undefined>): Promise<Result<HistoryRow[]>> {
  const { entity, id } = query;
  if (!(HISTORY_ENTITIES as readonly unknown[]).includes(entity)) return fail(bad('entity'));
  if (typeof id !== 'string' || id === '' || id.length > MAX_ID) return fail(bad('id'));
  const rows = await cdb.all<{
    id: string; at: string; actor: HistoryRow['actor']; user_id: string | null; entity: string; entity_id: string;
    action: string; before_json: string | null; after_json: string | null;
  }>(
    `SELECT id, at, actor, user_id, entity, entity_id, action, before_json, after_json FROM audit_log
     WHERE company_id = ?1 AND entity = ?2 AND entity_id = ?3 ORDER BY at DESC, rowid DESC`,
    entity,
    id,
  );
  return ok(rows.map((r) => ({
    id: r.id, at: r.at, actor: r.actor, userId: r.user_id, entity: r.entity, entityId: r.entity_id, action: r.action,
    before: parse(r.before_json), after: parse(r.after_json),
  })));
}
