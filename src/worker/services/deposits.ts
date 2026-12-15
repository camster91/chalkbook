// Money a client pays before there is an invoice. A deposit carries no tax and counts in no
// figure until it is applied to an invoice, which turns it into a payment on that invoice.
import { auditStatement } from '../audit';
import { bad, isFail, type Fail } from '../company-fields';
import type { CompanyRow } from '../company';
import { newId, type CompanyDb } from '../tenant';
import {
  checkAmount, checkDate, checkMethod, getBalance, insertPayment, isGuardError, paymentProblem, statusStatement,
  type Method,
} from './ledger';
import { conflict, fail, notFound, ok, type Actor, type Result } from './types';

const MAX_ID = 100;

export interface DepositRow {
  id: string;
  client_id: string;
  job_id: string | null;
  amount_cents: number;
  received_date: string;
  method: Method;
  applied_document_id: string | null;
  applied_payment_id: string | null;
  entered_by: 'user' | 'ai';
  confirmed_at: string | null;
  removed_at: string | null;
}

export function depositJson(r: DepositRow) {
  return {
    id: r.id,
    clientId: r.client_id,
    jobId: r.job_id,
    amountCents: r.amount_cents,
    receivedDate: r.received_date,
    method: r.method,
    appliedDocumentId: r.applied_document_id,
    appliedPaymentId: r.applied_payment_id,
    enteredBy: r.entered_by,
    confirmedAt: r.confirmed_at,
    removedAt: r.removed_at,
  };
}
export type DepositOut = ReturnType<typeof depositJson>;

const COLUMNS = `id, client_id, job_id, amount_cents, received_date, method, applied_document_id, applied_payment_id,
  entered_by, confirmed_at, removed_at`;

function getRow(cdb: CompanyDb, id: string): Promise<DepositRow | null> {
  return cdb.first<DepositRow>(`SELECT ${COLUMNS} FROM deposits WHERE company_id = ?1 AND id = ?2`, id);
}
export { getRow as getDepositRow };

// Deposits a client has paid that are not applied to an invoice yet (and not removed), oldest first.
export async function heldDeposits(cdb: CompanyDb, clientId: string): Promise<DepositOut[]> {
  const rows = await cdb.all<DepositRow>(
    `SELECT ${COLUMNS} FROM deposits WHERE company_id = ?1 AND client_id = ?2 AND removed_at IS NULL
       AND applied_payment_id IS NULL ORDER BY received_date, rowid`,
    clientId,
  );
  return rows.map(depositJson);
}

export async function listDeposits(cdb: CompanyDb): Promise<DepositOut[]> {
  const rows = await cdb.all<DepositRow>(
    `SELECT ${COLUMNS} FROM deposits WHERE company_id = ?1 AND removed_at IS NULL ORDER BY received_date DESC, rowid DESC`,
  );
  return rows.map(depositJson);
}

interface Fields {
  clientId: string;
  jobId: string | null;
  amountCents: number;
  receivedDate: string;
  method: Method;
}

async function parseDeposit(cdb: CompanyDb, input: unknown): Promise<Fields | Fail> {
  if (typeof input !== 'object' || input === null || Array.isArray(input)) return bad('body');
  const b = input as Record<string, unknown>;
  if (typeof b.clientId !== 'string' || b.clientId === '' || b.clientId.length > MAX_ID) return bad('clientId');
  const client = await cdb.first<{ type: string; country: string }>(
    `SELECT type, country FROM contacts WHERE company_id = ?1 AND id = ?2`,
    b.clientId,
  );
  if (!client || client.type !== 'client') return bad('clientId');
  if (client.country !== 'CA') return { status: 422, error: 'foreign_client_unsupported', field: 'clientId' };
  let jobId: string | null = null;
  if (b.jobId !== undefined && b.jobId !== null && b.jobId !== '') {
    if (typeof b.jobId !== 'string' || b.jobId.length > MAX_ID) return bad('jobId');
    const job = await cdb.first<{ client_id: string | null }>(`SELECT client_id FROM jobs WHERE company_id = ?1 AND id = ?2`, b.jobId);
    if (!job || job.client_id !== b.clientId) return bad('jobId');
    jobId = b.jobId;
  }
  const amountCents = checkAmount(b.amountCents);
  if (isFail(amountCents)) return amountCents;
  const receivedDate = checkDate(b.receivedDate, 'receivedDate');
  if (isFail(receivedDate)) return receivedDate;
  const method = checkMethod(b.method);
  if (isFail(method)) return method;
  return { clientId: b.clientId, jobId, amountCents, receivedDate, method };
}

export async function createDeposit(
  cdb: CompanyDb,
  _company: CompanyRow,
  input: unknown,
  actor: Actor,
): Promise<Result<DepositOut>> {
  const f = await parseDeposit(cdb, input);
  if (isFail(f)) return fail(f);
  const at = new Date().toISOString();
  const row: DepositRow = {
    id: newId(), client_id: f.clientId, job_id: f.jobId, amount_cents: f.amountCents, received_date: f.receivedDate,
    method: f.method, applied_document_id: null, applied_payment_id: null, entered_by: actor.actor,
    confirmed_at: actor.actor === 'user' ? at : null, removed_at: null,
  };
  await cdb.batch([
    {
      sql: `INSERT INTO deposits (id, company_id, client_id, job_id, amount_cents, received_date, method, entered_by, confirmed_at)
       VALUES (?2, ?1, ?3, ?4, ?5, ?6, ?7, ?8, ?9)`,
      params: [row.id, row.client_id, row.job_id, row.amount_cents, row.received_date, row.method, row.entered_by, row.confirmed_at],
    },
    auditStatement({ ...actor, entity: 'deposit', entityId: row.id, action: 'create', after: depositJson(row) }),
  ]);
  return ok(depositJson(row));
}

// Guard (see isGuardError): fails the batch unless the deposit is still unapplied and in the
// expected removed state.
const UNAPPLIED_GUARD = (removed: boolean) =>
  `amount_cents = CASE WHEN applied_payment_id IS NULL AND removed_at IS ${removed ? 'NOT ' : ''}NULL
     THEN amount_cents ELSE NULL END`;

// DELETE /api/deposits/:id marks an unapplied deposit removed.
export async function deleteDeposit(
  cdb: CompanyDb,
  _company: CompanyRow,
  id: string,
  actor: Actor,
): Promise<Result<DepositOut>> {
  const before = await getRow(cdb, id);
  if (!before) return notFound;
  if (before.applied_payment_id) return conflict('applied');
  if (before.removed_at) return conflict('already_removed');
  const removedAt = new Date().toISOString();
  try {
    await cdb.batch([
      {
        sql: `UPDATE deposits SET removed_at = ?3, ${UNAPPLIED_GUARD(false)} WHERE company_id = ?1 AND id = ?2`,
        params: [id, removedAt],
      },
      auditStatement({ ...actor, entity: 'deposit', entityId: id, action: 'delete', before: depositJson(before) }),
    ]);
  } catch (e) {
    if (isGuardError(e)) return conflict('applied');
    throw e;
  }
  return ok(depositJson({ ...before, removed_at: removedAt }));
}

export async function restoreDeposit(
  cdb: CompanyDb,
  _company: CompanyRow,
  id: string,
  actor: Actor,
): Promise<Result<DepositOut>> {
  const before = await getRow(cdb, id);
  if (!before) return notFound;
  if (!before.removed_at) return conflict('not_removed');
  try {
    await cdb.batch([
      { sql: `UPDATE deposits SET removed_at = NULL, ${UNAPPLIED_GUARD(true)} WHERE company_id = ?1 AND id = ?2`, params: [id] },
      auditStatement({ ...actor, entity: 'deposit', entityId: id, action: 'restore', after: depositJson({ ...before, removed_at: null }) }),
    ]);
  } catch (e) {
    if (isGuardError(e)) return conflict('not_removed');
    throw e;
  }
  return ok(depositJson({ ...before, removed_at: null }));
}

// The statements that turn an unapplied deposit into a payment of its full amount on an invoice,
// dated the later of the received date and the invoice's issue date. The caller adds
// statusStatement for the invoice after them, in the same batch.
export function applyStatements(
  dep: DepositRow,
  documentId: string,
  issueDate: string,
  actor: Actor,
): { statements: { sql: string; params: unknown[] }[]; after: DepositRow } {
  const paymentId = newId();
  const paidDate = dep.received_date > issueDate ? dep.received_date : issueDate;
  const after: DepositRow = { ...dep, applied_document_id: documentId, applied_payment_id: paymentId };
  return {
    after,
    statements: [
      insertPayment({ id: paymentId, documentId, amountCents: dep.amount_cents, paidDate, method: dep.method }, actor, new Date().toISOString()),
      {
        sql: `UPDATE deposits SET applied_document_id = ?3, applied_payment_id = ?4, ${UNAPPLIED_GUARD(false)}
         WHERE company_id = ?1 AND id = ?2`,
        params: [dep.id, documentId, paymentId],
      },
      auditStatement({
        ...actor, entity: 'payment', entityId: paymentId, action: 'create',
        after: { documentId, amountCents: dep.amount_cents, paidDate, method: dep.method, depositId: dep.id },
      }),
      auditStatement({ ...actor, entity: 'deposit', entityId: dep.id, action: 'apply', before: depositJson(dep), after: depositJson(after) }),
    ],
  };
}

// POST /api/deposits/:id/apply { documentId }: becomes a payment of the full deposit on a sent or
// partial invoice for the same client, dated the later of the received date and the issue date.
export async function applyDeposit(
  cdb: CompanyDb,
  _company: CompanyRow,
  id: string,
  input: unknown,
  actor: Actor,
): Promise<Result<DepositOut>> {
  const dep = await getRow(cdb, id);
  if (!dep || dep.removed_at) return notFound;
  if (dep.applied_payment_id) return conflict('applied');
  if (typeof input !== 'object' || input === null || Array.isArray(input)) return fail(bad('body'));
  const documentId = (input as Record<string, unknown>).documentId;
  if (typeof documentId !== 'string' || documentId === '' || documentId.length > MAX_ID) return fail(bad('documentId'));
  const doc = await getBalance(cdb, documentId);
  if (!doc) return fail(bad('documentId'));
  if (doc.client_id !== dep.client_id) return fail({ status: 422, error: 'wrong_client', field: 'documentId' });
  const problem = paymentProblem(doc, dep.amount_cents);
  if (problem) return fail(problem);

  const { statements, after } = applyStatements(dep, documentId, doc.issue_date, actor);
  try {
    await cdb.batch([...statements, statusStatement(documentId)]);
  } catch (e) {
    if (!isGuardError(e)) throw e;
    const nowDep = await getRow(cdb, id);
    if (!nowDep || nowDep.removed_at) return notFound;
    if (nowDep.applied_payment_id) return conflict('applied');
    const nowDoc = await getBalance(cdb, documentId);
    return fail((nowDoc && paymentProblem(nowDoc, dep.amount_cents)) ?? { status: 422, error: 'over_balance' });
  }
  return ok(depositJson(after));
}
