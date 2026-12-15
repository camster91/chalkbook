import { Hono } from 'hono';
import type { AppEnv } from '../auth/session';
import { hstReport, listHstPeriods, subsReport, yearReport } from '../services/reports';
import { company, reply } from './util';

export const reportRoutes = new Hono<AppEnv>();

reportRoutes.get('/hst', async (c) => reply(c, await hstReport(c.var.cdb, await company(c), c.req.query())));

reportRoutes.get('/hst/periods', async (c) => c.json(await listHstPeriods(c.var.cdb, await company(c))));

reportRoutes.get('/subs', async (c) => reply(c, await subsReport(c.var.cdb, await company(c), c.req.query())));

reportRoutes.get('/year', async (c) => reply(c, await yearReport(c.var.cdb, await company(c), c.req.query())));
