import { Hono } from 'hono';
import type { AppEnv } from '../auth/session';
import { readCapped } from '../logo';
import {
  attachReceipt, createExpense, getExpense, listExpenses, MAX_RECEIPT_BYTES, readReceipt, removeExpense, restoreExpense,
  updateExpense,
} from '../services/expenses';
import { actorOf, body, company, failJson, reply } from './util';

export const expenseRoutes = new Hono<AppEnv>();

expenseRoutes.get('/', async (c) => reply(c, await listExpenses(c.var.cdb, await company(c), c.req.query())));

expenseRoutes.post('/', async (c) =>
  reply(c, await createExpense(c.var.cdb, await company(c), await body(c), actorOf(c)), 201));

expenseRoutes.get('/:id', async (c) => reply(c, await getExpense(c.var.cdb, await company(c), c.req.param('id'))));

expenseRoutes.patch('/:id', async (c) =>
  reply(c, await updateExpense(c.var.cdb, await company(c), c.req.param('id'), await body(c), actorOf(c))));

expenseRoutes.delete('/:id', async (c) =>
  reply(c, await removeExpense(c.var.cdb, await company(c), c.req.param('id'), actorOf(c))));

expenseRoutes.post('/:id/restore', async (c) =>
  reply(c, await restoreExpense(c.var.cdb, await company(c), c.req.param('id'), actorOf(c))));

// The body is the image itself. Its type comes from its first bytes, never from the header.
expenseRoutes.put('/:id/receipt', async (c) =>
  reply(c, await attachReceipt(
    c.var.cdb,
    await company(c),
    c.req.param('id'),
    { read: () => readCapped(c.req.raw, MAX_RECEIPT_BYTES) },
    actorOf(c),
    { bucket: c.env.RECEIPTS },
  )));

expenseRoutes.get('/:id/receipt', async (c) => {
  const res = await readReceipt(c.var.cdb, c.req.param('id'), c.env.RECEIPTS);
  if (!res.ok) return c.json(failJson(res.fail), res.fail.status);
  return new Response(res.value.body, {
    headers: {
      'content-type': res.value.httpMetadata?.contentType ?? 'application/octet-stream',
      'x-content-type-options': 'nosniff',
      'cache-control': 'private, no-cache',
    },
  });
});
