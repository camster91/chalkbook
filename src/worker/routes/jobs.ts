import { Hono } from 'hono';
import type { AppEnv } from '../auth/session';
import { createJob, deleteJob, getJob, jobJson, listJobs, updateJob } from '../services/jobs';
import { actorOf, company, failJson } from './util';

export const jobRoutes = new Hono<AppEnv>();

jobRoutes.get('/', async (c) => c.json((await listJobs(c.var.cdb, await company(c))).map(jobJson)));

jobRoutes.post('/', async (c) => {
  const co = await company(c);
  const body = await c.req.json().catch(() => null);
  const res = await createJob(c.var.cdb, co, body, actorOf(c));
  if (!res.ok) return c.json(failJson(res.fail), res.fail.status);
  return c.json(jobJson(res.value), 201);
});

jobRoutes.get('/:id', async (c) => {
  const row = await getJob(c.var.cdb, await company(c), c.req.param('id'));
  if (!row) return c.json({ error: 'not_found' }, 404);
  return c.json(jobJson(row));
});

jobRoutes.patch('/:id', async (c) => {
  const co = await company(c);
  const body = await c.req.json().catch(() => null);
  const res = await updateJob(c.var.cdb, co, c.req.param('id'), body, actorOf(c));
  if (!res.ok) return c.json(failJson(res.fail), res.fail.status);
  return c.json(jobJson(res.value));
});

jobRoutes.delete('/:id', async (c) => {
  const co = await company(c);
  const res = await deleteJob(c.var.cdb, co, c.req.param('id'), actorOf(c));
  if (!res.ok) return c.json(failJson(res.fail), res.fail.status);
  return c.json({ ok: true });
});
