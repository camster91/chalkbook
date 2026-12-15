import type { Fail } from '../company-fields';

// Who is making the change. `userId` is set for a signed-in person and is written to the log.
export interface Actor {
  actor: 'user' | 'ai';
  userId?: string;
}

// SQL to add to an UPDATE's SET list: a change made by the AI makes the row unconfirmed again,
// so a person must look at it, even if they entered or confirmed it before. A fixed string, never
// user text.
export const aiClears = (actor: Actor): string => (actor.actor === 'ai' ? ', confirmed_at = NULL' : '');

// 409 is a conflict with the record's current state (locked, has_payments, applied, ...).
// 413 and 415 are for uploads (too large, not an accepted image). `existingId` names the record
// a refused possible duplicate would repeat. 403 is a person-only action asked for by the AI.
// must_register_gst carries the small supplier dates (see tax/threshold.ts).
export type Failure =
  | Fail
  | MustRegister
  | { status: 403; error: 'person_only' }
  | { status: 404; error: 'not_found' }
  | { status: 409; error: string; existingId?: string; message?: string }
  | { status: 413 | 415; error: string };
export interface MustRegister {
  status: 422;
  error: 'must_register_gst';
  chargeFrom: string;
  registerBy: string;
  message: string;
}
export type Result<T> = { ok: true; value: T } | { ok: false; fail: Failure };

export const ok = <T>(value: T): Result<T> => ({ ok: true, value });
export const fail = (f: Failure): Result<never> => ({ ok: false, fail: f });
export const notFound = fail({ status: 404, error: 'not_found' });
export const inUse = fail({ status: 409, error: 'in_use' });
export const conflict = (error: string, existingId?: string) =>
  fail(existingId ? { status: 409, error, existingId } : { status: 409, error });

export interface WriteHooks {
  // Tests only: runs after a record is read and checked, before it is written.
  beforeWrite?: () => Promise<void>;
}

// Batch statements that fail (NOT NULL on `table.name`) if any row in `refs` points at record
// `?2` when the batch runs, so a check-then-delete cannot leave a reference to a deleted record.
export const notReferenced = (table: string, refs: [string, string][], id: string) =>
  refs.map(([t, col]) => ({
    sql: `UPDATE ${table} SET name = CASE WHEN EXISTS (SELECT 1 FROM ${t} WHERE company_id = ?1 AND ${col} = ?2) THEN NULL ELSE name END
      WHERE company_id = ?1 AND id = ?2`,
    params: [id],
  }));
export const isReferencedError = (e: unknown, table: string) =>
  e instanceof Error && new RegExp(`NOT NULL constraint failed: ${table}\\.name\\b`).test(e.message);
