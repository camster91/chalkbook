import { Hono } from 'hono';
import type { AppEnv } from '../auth/session';
import { applyDeposit, createDeposit, deleteDeposit, listDeposits, restoreDeposit } from '../services/deposits';
import { actorOf, body, company, reply } from './util';

export const depositRoutes = new Hono<AppEnv>();

depositRoutes.get('/', async (c) => c.json(await listDeposits(c.var.cdb)));

depositRoutes.post('/', async (c) => reply(c, await createDeposit(c.var.cdb, await company(c), await body(c), actorOf(c)), 201));

depositRoutes.delete('/:id', async (c) => reply(c, await deleteDeposit(c.var.cdb, await company(c), c.req.param('id'), actorOf(c))));

depositRoutes.post('/:id/restore', async (c) =>
  reply(c, await restoreDeposit(c.var.cdb, await company(c), c.req.param('id'), actorOf(c))));

depositRoutes.post('/:id/apply', async (c) =>
  reply(c, await applyDeposit(c.var.cdb, await company(c), c.req.param('id'), await body(c), actorOf(c))));
