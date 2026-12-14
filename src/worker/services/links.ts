// Checks shared by expenses and trips: optional text, and links to a job or a subcontractor.
import { bad, type Fail } from '../company-fields';
import type { CompanyDb } from '../tenant';
import { checkDate } from './ledger';

export const MAX_ID = 100;

// Optional text: absent, null or blank is null; otherwise a trimmed string up to `max`.
export function optText(v: unknown, field: string, max: number): string | null | Fail {
  if (v === undefined || v === null) return null;
  if (typeof v !== 'string') return bad(field);
  const t = v.trim();
  if (t.length > max) return bad(field);
  return t === '' ? null : t;
}

// An optional id: absent or null is null; otherwise a non-empty string of sensible length.
export function optId(v: unknown, field: string): string | null | Fail {
  if (v === undefined || v === null) return null;
  if (typeof v !== 'string' || v === '' || v.length > MAX_ID) return bad(field);
  return v;
}

// 422 unless the id is a job of this company.
export async function jobProblem(cdb: CompanyDb, jobId: string | null): Promise<Fail | null> {
  if (jobId === null) return null;
  const row = await cdb.first<{ id: string }>(`SELECT id FROM jobs WHERE company_id = ?1 AND id = ?2`, jobId);
  return row ? null : bad('jobId');
}

// 422 unless the id is a subcontractor ('sub') contact of this company.
export async function subProblem(cdb: CompanyDb, contactId: string | null): Promise<Fail | null> {
  if (contactId === null) return null;
  const row = await cdb.first<{ id: string }>(
    `SELECT id FROM contacts WHERE company_id = ?1 AND id = ?2 AND type = 'sub'`,
    contactId,
  );
  return row ? null : bad('paidToContactId');
}

// Filters shared by both lists. Returns the clauses to add, or the field that is wrong.
export function dateFilters(q: Record<string, string | undefined>, column: string, params: unknown[]): string[] | Fail {
  const where: string[] = [];
  for (const [key, op] of [['from', '>='], ['to', '<=']] as const) {
    const v = q[key];
    if (v === undefined) continue;
    const d = checkDate(v, key);
    if (typeof d !== 'string') return d;
    params.push(d);
    where.push(`${column} ${op} ?${params.length + 1}`);
  }
  return where;
}

export function jobFilter(q: Record<string, string | undefined>, column: string, params: unknown[]): string | null | Fail {
  const v = q.jobId;
  if (v === undefined) return null;
  if (v === '' || v.length > MAX_ID) return bad('jobId');
  params.push(v);
  return `${column} = ?${params.length + 1}`;
}
