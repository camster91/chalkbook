import { auditStatement } from '../audit';
import { bad, isFail } from '../company-fields';
import type { CompanyRow } from '../company';
import { newId, type CompanyDb } from '../tenant';
import {
  checkAmount, checkDate, checkMethod, getBalance, getPaymentRow, insertPayment, isGuardError, paymentJson,
  paymentProblem, statusStatement, type PaymentOut,
} from './ledger';
import { conflict, fail, notFound, ok, type Actor, type Result } from './types';

// POST /api/documents/:id/payments. Only on an invoice that is sent or partial, and never more
// than the remaining balance. The balance is checked again inside the write (see statusStatement).
export async function addPayment(
  cdb: CompanyDb,
  _company: CompanyRow,
  documentId: string,
  input: unknown,
  actor: Actor,
): Promise<Result<PaymentOut>> {
  const doc = await getBalance(cdb, documentId);
  if (!doc) return notFound;
  if (typeof input !== 'object' || input === null || Array.isArray(input)) return fail(bad('body'));
  const b = input as Record<string, unknown>;
  const amount = checkAmount(b.amountCents);
  if (isFail(amount)) return fail(amount);
  const paidDate = checkDate(b.paidDate, 'paidDate');
  if (isFail(paidDate)) return fail(paidDate);
  const method = checkMethod(b.method);
  if (isFail(method)) return fail(method);
  const problem = paymentProblem(doc, amount);
  if (problem) return fail(problem);

  const id = newId();
  const at = new Date().toISOString();
  const after = { documentId, amountCents: amount, paidDate, method };
  try {
    await cdb.batch([
      insertPayment({ id, documentId, amountCents: amount, paidDate, method }, actor, at),
      statusStatement(documentId),
      auditStatement({ ...actor, entity: 'payment', entityId: id, action: 'create', after }),
    ]);
  } catch (e) {
    if (!isGuardError(e)) throw e;
    // Something changed between the check and the write: report what it was.
    const now = await getBalance(cdb, documentId);
    return fail((now && paymentProblem(now, amount)) ?? { status: 422, error: 'over_balance' });
  }
  return ok(paymentJson((await getPaymentRow(cdb, id))!));
}

// DELETE /api/payments/:id marks the payment removed; it stops counting and the status is set again.
export async function removePayment(
  cdb: CompanyDb,
  _company: CompanyRow,
  id: string,
  actor: Actor,
): Promise<Result<PaymentOut>> {
  const p = await getPaymentRow(cdb, id);
  if (!p) return notFound;
  if (p.removed_at) return conflict('already_removed');
  // A payment made by applying a deposit goes with that deposit.
  if (p.from_deposit > 0) return conflict('from_deposit');
  try {
    await cdb.batch([
      {
        sql: `UPDATE payments SET removed_at = ?3,
           amount_cents = CASE WHEN removed_at IS NULL THEN amount_cents ELSE NULL END
         WHERE company_id = ?1 AND id = ?2`,
        params: [id, new Date().toISOString()],
      },
      statusStatement(p.document_id),
      auditStatement({ ...actor, entity: 'payment', entityId: id, action: 'delete', before: paymentJson(p) }),
    ]);
  } catch (e) {
    if (isGuardError(e)) return conflict('already_removed');
    throw e;
  }
  return ok(paymentJson((await getPaymentRow(cdb, id))!));
}

// POST /api/payments/:id/restore counts a removed payment again, if the invoice still has room for it.
export async function restorePayment(
  cdb: CompanyDb,
  _company: CompanyRow,
  id: string,
  actor: Actor,
): Promise<Result<PaymentOut>> {
  const p = await getPaymentRow(cdb, id);
  if (!p) return notFound;
  if (!p.removed_at) return conflict('not_removed');
  const check = async () => {
    const doc = await getBalance(cdb, p.document_id);
    if (!doc || doc.status === 'void') return conflict('void');
    const problem = paymentProblem({ ...doc, status: doc.status === 'paid' ? 'partial' : doc.status }, p.amount_cents);
    return problem ? fail(problem) : null;
  };
  const before = await check();
  if (before) return before;
  try {
    await cdb.batch([
      {
        sql: `UPDATE payments SET removed_at = NULL,
           amount_cents = CASE WHEN removed_at IS NOT NULL THEN amount_cents ELSE NULL END
         WHERE company_id = ?1 AND id = ?2`,
        params: [id],
      },
      statusStatement(p.document_id),
      auditStatement({ ...actor, entity: 'payment', entityId: id, action: 'restore', after: { ...paymentJson(p), removedAt: null } }),
    ]);
  } catch (e) {
    if (!isGuardError(e)) throw e;
    return (await check()) ?? conflict('not_removed');
  }
  return ok(paymentJson((await getPaymentRow(cdb, id))!));
}
