import { Hono } from 'hono';
import type { AppEnv } from '../auth/session';
import { recordHistory } from '../services/history';
import { reply } from './util';

export const historyRoutes = new Hono<AppEnv>();

historyRoutes.get('/', async (c) => reply(c, await recordHistory(c.var.cdb, c.req.query())));
