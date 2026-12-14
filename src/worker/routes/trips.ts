import { Hono } from 'hono';
import type { AppEnv } from '../auth/session';
import {
  createTrip, getTrip, listTrips, removeTrip, restoreTrip, tripsSummary, updateTrip,
} from '../services/trips';
import { actorOf, body, company, reply } from './util';

export const tripRoutes = new Hono<AppEnv>();

tripRoutes.get('/', async (c) => reply(c, await listTrips(c.var.cdb, await company(c), c.req.query())));

tripRoutes.post('/', async (c) => reply(c, await createTrip(c.var.cdb, await company(c), await body(c), actorOf(c)), 201));

// Before /:id so "summary" is not taken for an id.
tripRoutes.get('/summary', async (c) => reply(c, await tripsSummary(c.var.cdb, await company(c), c.req.query())));

tripRoutes.get('/:id', async (c) => reply(c, await getTrip(c.var.cdb, await company(c), c.req.param('id'))));

tripRoutes.patch('/:id', async (c) =>
  reply(c, await updateTrip(c.var.cdb, await company(c), c.req.param('id'), await body(c), actorOf(c))));

tripRoutes.delete('/:id', async (c) =>
  reply(c, await removeTrip(c.var.cdb, await company(c), c.req.param('id'), actorOf(c))));

tripRoutes.post('/:id/restore', async (c) =>
  reply(c, await restoreTrip(c.var.cdb, await company(c), c.req.param('id'), actorOf(c))));
