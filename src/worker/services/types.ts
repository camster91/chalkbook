import type { Fail } from '../company-fields';

// Who is making the change. `userId` is set for a signed-in person and is written to the log.
export interface Actor {
  actor: 'user' | 'ai';
  userId?: string;
}

// 409 is a conflict with the record's current state (locked, has_payments, applied, ...).
// 413 and 415 are for uploads (too large, not an accepted image). `existingId` names the record
// a refused possible duplicate would repeat.
export type Failure =
  | Fail
  | { status: 404; error: 'not_found' }
  | { status: 409; error: string; existingId?: string }
  | { status: 413 | 415; error: string };
export type Result<T> = { ok: true; value: T } | { ok: false; fail: Failure };

export const ok = <T>(value: T): Result<T> => ({ ok: true, value });
export const fail = (f: Failure): Result<never> => ({ ok: false, fail: f });
export const notFound = fail({ status: 404, error: 'not_found' });
export const inUse = fail({ status: 409, error: 'in_use' });
export const conflict = (error: string, existingId?: string) =>
  fail(existingId ? { status: 409, error, existingId } : { status: 409, error });
