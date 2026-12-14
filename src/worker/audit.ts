import { newId, type CompanyDb } from './tenant';

export interface AuditEvent {
  actor: 'user' | 'ai' | 'system';
  userId?: string;
  entity: string;
  entityId: string;
  action: 'create' | 'update' | 'send' | 'convert' | 'void' | 'confirm' | 'delete' | 'restore' | 'apply';
  before?: unknown;
  after?: unknown;
}

// The statement for one audit_log row, so a service can send it in the same batch as its write.
export function auditStatement(e: AuditEvent): { sql: string; params: unknown[] } {
  return {
    sql: `INSERT INTO audit_log (id, company_id, at, actor, user_id, entity, entity_id, action, before_json, after_json)
     VALUES (?2, ?1, ?3, ?4, ?5, ?6, ?7, ?8, ?9, ?10)`,
    params: [
      newId(),
      new Date().toISOString(),
      e.actor,
      e.userId ?? null,
      e.entity,
      e.entityId,
      e.action,
      e.before === undefined ? null : JSON.stringify(e.before),
      e.after === undefined ? null : JSON.stringify(e.after),
    ],
  };
}

// One audit_log row per change to a company record. Services call this on every write.
export async function audit(cdb: CompanyDb, e: AuditEvent): Promise<void> {
  const st = auditStatement(e);
  await cdb.run(st.sql, ...st.params);
}
