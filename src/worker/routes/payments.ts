import { Hono } from 'hono';
import type { AppEnv } from '../auth/session';
import { removePayment, restorePayment } from '../services/payments';
import { actorOf, company, reply } from './util';

// Adding a payment lives on the document: POST /api/documents/:id/payments.
export const paymentRoutes = new Hono<AppEnv>();

paymentRoutes.delete('/:id', async (c) => reply(c, await removePayment(c.var.cdb, await company(c), c.req.param('id'), actorOf(c))));

paymentRoutes.post('/:id/restore', async (c) =>
  reply(c, await restorePayment(c.var.cdb, await company(c), c.req.param('id'), actorOf(c))));
