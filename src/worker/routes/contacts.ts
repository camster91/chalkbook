import { Hono } from 'hono';
import type { AppEnv } from '../auth/session';
import {
  contactJson, createContact, deleteContact, getContact, importContacts, listContacts, updateContact,
} from '../services/contacts';
import { actorOf, company, failJson } from './util';

export const contactRoutes = new Hono<AppEnv>();

const MAX_IMPORT_BYTES = 1_000_000;

contactRoutes.get('/', async (c) => {
  const rows = await listContacts(c.var.cdb, { type: c.req.query('type') });
  return c.json(rows.map(contactJson));
});

// CSV text in the body (text/csv, text/plain, or JSON { csv }). Declared before /:id.
contactRoutes.post('/import', async (c) => {
  const co = await company(c);
  const declared = Number(c.req.header('content-length') ?? 0);
  if (declared > MAX_IMPORT_BYTES) return c.json({ error: 'too_large' }, 413);
  const bytes = await c.req.arrayBuffer();
  if (bytes.byteLength > MAX_IMPORT_BYTES) return c.json({ error: 'too_large' }, 413);
  let csv = new TextDecoder('utf-8', { ignoreBOM: true }).decode(bytes);
  if ((c.req.header('content-type') ?? '').includes('json')) {
    try {
      const body = JSON.parse(csv) as { csv?: unknown };
      if (typeof body?.csv !== 'string') return c.json({ error: 'invalid_input', field: 'csv' }, 422);
      csv = body.csv;
    } catch {
      return c.json({ error: 'invalid_input', field: 'csv' }, 422);
    }
  }
  const res = await importContacts(c.var.cdb, co, csv, actorOf(c));
  if (!res.ok) return c.json(failJson(res.fail), res.fail.status);
  return c.json(res.value);
});

contactRoutes.post('/', async (c) => {
  const co = await company(c);
  const body = await c.req.json().catch(() => null);
  const res = await createContact(c.var.cdb, co, body, actorOf(c));
  if (!res.ok) return c.json(failJson(res.fail), res.fail.status);
  return c.json(contactJson(res.value), 201);
});

contactRoutes.get('/:id', async (c) => {
  const row = await getContact(c.var.cdb, c.req.param('id'));
  if (!row) return c.json({ error: 'not_found' }, 404);
  return c.json(contactJson(row));
});

contactRoutes.patch('/:id', async (c) => {
  const co = await company(c);
  const body = await c.req.json().catch(() => null);
  const res = await updateContact(c.var.cdb, co, c.req.param('id'), body, actorOf(c));
  if (!res.ok) return c.json(failJson(res.fail), res.fail.status);
  return c.json(contactJson(res.value));
});

contactRoutes.delete('/:id', async (c) => {
  const co = await company(c);
  const res = await deleteContact(c.var.cdb, co, c.req.param('id'), actorOf(c));
  if (!res.ok) return c.json(failJson(res.fail), res.fail.status);
  return c.json({ ok: true });
});
