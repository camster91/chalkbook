import { Hono } from 'hono';
import { clearSessionCookie, type AppEnv } from '../auth/session';
import { revokeAllConnections } from '../mcp/oauth';
import { deleteAccount } from '../services/account';
import { actorOf, body, company, failJson } from './util';

// Behind requireUser. Person-only: a cookie route, never an MCP tool.
export const accountRoutes = new Hono<AppEnv>();

accountRoutes.delete('/account', async (c) => {
  const res = await deleteAccount(c.var.cdb, await company(c), await body(c), actorOf(c), c.env.RECEIPTS, c.env.DB);
  if (!res.ok) return c.json(failJson(res.fail), res.fail.status);
  try {
    await revokeAllConnections(c.env, c.req.url, c.var.user.id);
  } catch (e) {
    // The tokens already stop working (their user is gone); this only tidies the grants away.
    console.error('connections not revoked', e instanceof Error ? e.message : 'error');
  }
  clearSessionCookie(c);
  return c.json({ ok: true });
});
