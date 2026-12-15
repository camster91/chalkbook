import type { Context } from 'hono';
import type { AppEnv } from '../auth/session';
import { loadCompany } from '../company';
import type { Actor, Failure, Result } from '../services/types';

type C = Context<AppEnv>;

export const failJson = (f: Failure) => {
  const message = 'message' in f && f.message ? { message: f.message } : {};
  return 'chargeFrom' in f
    ? { error: f.error, chargeFrom: f.chargeFrom, registerBy: f.registerBy, ...message }
    : 'field' in f && f.field
      ? { error: f.error, field: f.field, ...message }
      : 'existingId' in f && f.existingId
        ? { error: f.error, existingId: f.existingId }
        : { error: f.error, ...message };
};

// requireUser has already refused users without a company, so the row exists.
export async function company(c: C) {
  return (await loadCompany(c.env.DB, c.var.user.companyId!))!;
}

export const actorOf = (c: C): Actor => ({ actor: 'user', userId: c.var.user.id });

// Malformed JSON becomes null, which every service refuses with 422.
export const body = (c: C) => c.req.json().catch(() => null);

export function reply<T>(c: C, res: Result<T>, status: 200 | 201 = 200) {
  if (!res.ok) return c.json(failJson(res.fail), res.fail.status);
  return c.json(res.value as object, status);
}
