import { Hono } from 'hono';
import { clearSessionCookie, type AppEnv } from '../auth/session';
import { deleteAccount } from '../services/account';
import { actorOf, body, company, failJson } from './util';

// Behind requireUser. Person-only: a cookie route, never an MCP tool.
export const accountRoutes = new Hono<AppEnv>();

accountRoutes.delete('/account', async (c) => {
  const res = await deleteAccount(c.var.cdb, await company(c), await body(c), actorOf(c), c.env.RECEIPTS);
  if (!res.ok) return c.json(failJson(res.fail), res.fail.status);
  clearSessionCookie(c);
  return c.json({ ok: true });
});
