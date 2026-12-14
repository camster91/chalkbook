import { Hono } from 'hono';
import type { AppEnv } from '../auth/session';
import { confirmItemsByPerson, listUnconfirmed } from '../services/confirm';
import { listNotifications, markNotificationsSeen, notificationsSeenAt } from '../services/notifications';
import { getOverview } from '../services/overview';
import { cashflow } from '../services/reports';
import { search } from '../services/search';
import { actorOf, body, company, reply } from './util';

// Mounted at /api. Session cookie routes only.
export const overviewRoutes = new Hono<AppEnv>();

overviewRoutes.get('/overview', async (c) => reply(c, await getOverview(c.var.cdb, await company(c), c.req.query())));

overviewRoutes.get('/cashflow', async (c) => reply(c, await cashflow(c.var.cdb, await company(c), c.req.query())));

overviewRoutes.get('/search', async (c) => reply(c, await search(c.var.cdb, await company(c), c.req.query())));

overviewRoutes.get('/notifications', async (c) =>
  c.json(await listNotifications(c.var.cdb, await company(c), await notificationsSeenAt(c.env.DB, c.var.user.id))));

overviewRoutes.post('/notifications/seen', async (c) => c.json(await markNotificationsSeen(c.env.DB, c.var.user.id)));

// Person only: never an MCP tool.
overviewRoutes.get('/unconfirmed', async (c) => c.json(await listUnconfirmed(c.var.cdb)));

overviewRoutes.post('/confirm', async (c) =>
  reply(c, await confirmItemsByPerson(c.var.cdb, await company(c), await body(c), actorOf(c))));
