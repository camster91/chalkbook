import { auditStatement } from '../audit';
import { bad, isFail, type Fail } from '../company-fields';
import type { CompanyRow } from '../company';
import { isProvince, type Province } from '../tax/rates';
import { newId, type CompanyDb } from '../tenant';
import { claimableFrom, preTaxExpense, preTaxPayment } from './income';
import { fail, inUse, isReferencedError, notFound, notReferenced, ok, type Actor, type Result, type WriteHooks } from './types';

export interface JobRow {
  id: string;
  name: string;
  client_id: string | null;
  address: string | null;
  province: Province;
  status: 'quoted' | 'active' | 'done';
  created_at: string;
  income_cents: number;
  tax_collected_cents: number;
  costs_cents: number;
  profit_cents: number;
}

export function jobJson(r: JobRow) {
  return {
    id: r.id,
    name: r.name,
    clientId: r.client_id,
    address: r.address,
    province: r.province,
    status: r.status,
    createdAt: r.created_at,
    // All before tax (see income.ts); taxCollectedCents is the GST/HST part of the payments.
    incomeCents: r.income_cents,
    taxCollectedCents: r.tax_collected_cents,
    costsCents: r.costs_cents,
    profitCents: r.profit_cents,
  };
}

const MAX_TEXT = 200;
const STATUSES = ['quoted', 'active', 'done'] as const;

// Income before tax on the job's invoices minus its costs before tax (income.ts), each summed in
// its own subquery so the two never multiply each other. Removed payments and expenses are left
// out. ?2 is claimableFrom(company).
const PAID_ON_JOB = (expr: string) => `(SELECT COALESCE(SUM(${expr}), 0) FROM payments p
       JOIN documents d ON d.id = p.document_id AND d.company_id = ?1
       WHERE p.company_id = ?1 AND p.removed_at IS NULL AND d.job_id = j.id AND d.kind = 'invoice')`;
const INCOME = PAID_ON_JOB(preTaxPayment('p', 'd'));
const COSTS = `(SELECT COALESCE(SUM(${preTaxExpense('e', '?2')}), 0) FROM expenses e
       WHERE e.company_id = ?1 AND e.removed_at IS NULL AND e.job_id = j.id)`;
const SELECT_JOB = `
  SELECT j.id, j.name, j.client_id, j.address, j.province, j.status, j.created_at,
    ${INCOME} AS income_cents,
    ${PAID_ON_JOB('p.amount_cents')} - ${INCOME} AS tax_collected_cents,
    ${COSTS} AS costs_cents,
    ${INCOME} - ${COSTS} AS profit_cents
  FROM jobs j`;

export async function listJobs(cdb: CompanyDb, company: CompanyRow): Promise<JobRow[]> {
  return cdb.all<JobRow>(`${SELECT_JOB} WHERE j.company_id = ?1 ORDER BY j.created_at DESC, j.id`, claimableFrom(company));
}

export function getJob(cdb: CompanyDb, company: CompanyRow, id: string): Promise<JobRow | null> {
  return cdb.first<JobRow>(`${SELECT_JOB} WHERE j.company_id = ?1 AND j.id = ?3`, claimableFrom(company), id);
}

interface Fields {
  name: string;
  client_id: string;
  address: string | null;
  province: Province;
  status: JobRow['status'];
}

async function parseJob(
  cdb: CompanyDb,
  company: CompanyRow,
  body: unknown,
  partial: boolean,
): Promise<Partial<Fields> | Fail> {
  if (typeof body !== 'object' || body === null || Array.isArray(body)) return bad('body', 'invalid');
  const b = body as Record<string, unknown>;
  const out: Partial<Fields> = {};

  if ('name' in b || !partial) {
    const name = typeof b.name === 'string' ? b.name.trim() : '';
    if (name === '' || name.length > MAX_TEXT) return bad('name', 'invalid');
    out.name = name;
  }
  if ('address' in b) {
    if (b.address === null) out.address = null;
    else if (typeof b.address !== 'string' || b.address.trim().length > MAX_TEXT) return bad('address', 'invalid');
    else out.address = b.address.trim() === '' ? null : b.address.trim();
  }
  if ('province' in b && b.province !== null && b.province !== '') {
    if (!isProvince(b.province)) return bad('province', 'invalid');
    out.province = b.province;
  } else if (!partial) out.province = company.province;
  else if ('province' in b) out.province = company.province;

  if ('status' in b || !partial) {
    const s = 'status' in b ? b.status : 'quoted';
    if (!(STATUSES as readonly unknown[]).includes(s)) return bad('status', 'invalid');
    out.status = s as JobRow['status'];
  }
  if ('clientId' in b || !partial) {
    if (typeof b.clientId !== 'string' || b.clientId === '') return bad('clientId', 'invalid');
    const client = await cdb.first<{ type: string }>(
      `SELECT type FROM contacts WHERE company_id = ?1 AND id = ?2`,
      b.clientId,
    );
    if (!client || client.type !== 'client') return bad('clientId', 'invalid');
    out.client_id = b.clientId;
  }
  return out;
}

export async function createJob(
  cdb: CompanyDb,
  company: CompanyRow,
  input: unknown,
  actor: Actor,
): Promise<Result<JobRow>> {
  const p = await parseJob(cdb, company, input, false);
  if (isFail(p)) return fail(p);
  const f = p as Fields & { address?: string | null };
  const id = newId();
  const row: JobRow = {
    id, name: f.name, client_id: f.client_id, address: f.address ?? null, province: f.province,
    status: f.status, created_at: new Date().toISOString(),
    income_cents: 0, tax_collected_cents: 0, costs_cents: 0, profit_cents: 0,
  };
  await cdb.batch([
    {
      sql: `INSERT INTO jobs (id, company_id, name, client_id, address, province, status, created_at)
     VALUES (?2, ?1, ?3, ?4, ?5, ?6, ?7, ?8)`,
      params: [id, row.name, row.client_id, row.address, row.province, row.status, row.created_at],
    },
    auditStatement({ ...actor, entity: 'job', entityId: id, action: 'create', after: jobJson(row) }),
  ]);
  return ok(row);
}

export async function updateJob(
  cdb: CompanyDb,
  company: CompanyRow,
  id: string,
  input: unknown,
  actor: Actor,
): Promise<Result<JobRow>> {
  const before = await getJob(cdb, company, id);
  if (!before) return notFound;
  const p = await parseJob(cdb, company, input, true);
  if (isFail(p)) return fail(p);
  const n = { ...before, ...p };
  // Money on the job does not change here, so profit_cents carries over from `before`.
  await cdb.batch([
    {
      sql: `UPDATE jobs SET name = ?3, client_id = ?4, address = ?5, province = ?6, status = ?7
     WHERE company_id = ?1 AND id = ?2`,
      params: [id, n.name, n.client_id, n.address, n.province, n.status],
    },
    auditStatement({
      ...actor, entity: 'job', entityId: id, action: 'update', before: jobJson(before), after: jobJson(n),
    }),
  ]);
  return ok(n);
}

const JOB_REFS: [string, string][] = [
  ['documents', 'job_id'],
  ['expenses', 'job_id'],
  ['trips', 'job_id'],
  ['deposits', 'job_id'],
];

export async function deleteJob(
  cdb: CompanyDb,
  company: CompanyRow,
  id: string,
  actor: Actor,
  hooks: WriteHooks = {},
): Promise<Result<true>> {
  const before = await getJob(cdb, company, id);
  if (!before) return notFound;
  for (const [table, col] of JOB_REFS) {
    const hit = await cdb.first(`SELECT 1 AS x FROM ${table} WHERE company_id = ?1 AND ${col} = ?2 LIMIT 1`, id);
    if (hit) return inUse;
  }
  await hooks.beforeWrite?.();
  try {
    await cdb.batch([
      // Checked again inside the write: a record made in between stops the delete.
      ...notReferenced('jobs', JOB_REFS, id),
      { sql: `DELETE FROM jobs WHERE company_id = ?1 AND id = ?2`, params: [id] },
      auditStatement({ ...actor, entity: 'job', entityId: id, action: 'delete', before: jobJson(before) }),
    ]);
  } catch (e) {
    if (isReferencedError(e, 'jobs')) return inUse;
    throw e;
  }
  return ok(true);
}
