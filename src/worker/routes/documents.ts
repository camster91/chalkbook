import { Hono } from 'hono';
import type { AppEnv } from '../auth/session';
import { loadLogo } from '../logo';
import { renderDocumentPdf } from '../pdf';
import { pdfResponse } from './public';
import {
  convertQuote, createDocument, deleteDraft, documentView, getDocument, listDocuments, previewDocument, sendDocument, updateDocument, voidInvoice,
} from '../services/documents';
import { addPayment } from '../services/payments';
import { actorOf, body, company, reply } from './util';

export const documentRoutes = new Hono<AppEnv>();

documentRoutes.get('/', async (c) => reply(c, await listDocuments(c.var.cdb, await company(c), c.req.query())));

documentRoutes.post('/', async (c) =>
  reply(c, await createDocument(c.var.cdb, await company(c), await body(c), actorOf(c)), 201));

// Reads only: not counted as a write (write-limit.ts).
documentRoutes.post('/preview', async (c) => reply(c, await previewDocument(c.var.cdb, await company(c), await body(c))));

documentRoutes.get('/:id', async (c) => reply(c, await getDocument(c.var.cdb, await company(c), c.req.param('id'))));

documentRoutes.patch('/:id', async (c) =>
  reply(c, await updateDocument(c.var.cdb, await company(c), c.req.param('id'), await body(c), actorOf(c))));

// Drafts only; a person, never the AI.
documentRoutes.delete('/:id', async (c) => reply(c, await deleteDraft(c.var.cdb, await company(c), c.req.param('id'), actorOf(c))));

documentRoutes.post('/:id/send', async (c) =>
  reply(c, await sendDocument(c.var.cdb, await company(c), c.req.param('id'), actorOf(c), new Date(), await body(c))));

documentRoutes.post('/:id/convert', async (c) =>
  reply(c, await convertQuote(c.var.cdb, await company(c), c.req.param('id'), actorOf(c)), 201));

documentRoutes.post('/:id/void', async (c) =>
  reply(c, await voidInvoice(c.var.cdb, await company(c), c.req.param('id'), actorOf(c))));

documentRoutes.post('/:id/payments', async (c) =>
  reply(c, await addPayment(c.var.cdb, await company(c), c.req.param('id'), await body(c), actorOf(c)), 201));

// The owner's own copy, drafts included.
documentRoutes.get('/:id/pdf', async (c) => {
  const co = await company(c);
  const view = await documentView(c.var.cdb, co, c.req.param('id'));
  if (!view) return c.json({ error: 'not_found' }, 404);
  view.logo = await loadLogo(c.env, co);
  return pdfResponse(await renderDocumentPdf(view), view.number);
});
