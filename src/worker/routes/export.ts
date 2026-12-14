import { Hono } from 'hono';
import type { AppEnv } from '../auth/session';
import { isFail } from '../company-fields';
import { buildFullDownload, buildPack, fullFilename, packFilename } from '../export/pack';
import { companyToday } from '../services/ledger';
import { checkPeriod } from '../services/reports';
import { company, failJson } from './util';

export const exportRoutes = new Hono<AppEnv>();

const zipResponse = (body: ReadableStream<Uint8Array>, filename: string) =>
  new Response(body, {
    headers: {
      'content-type': 'application/zip',
      'content-disposition': `attachment; filename="${filename}"`,
      'cache-control': 'private, no-store',
      'x-content-type-options': 'nosniff',
    },
  });

// GET /api/export/pack?from=&to=: the bookkeeper pack for one period.
exportRoutes.get('/pack', async (c) => {
  const p = checkPeriod(c.req.query());
  if (isFail(p)) return c.json(failJson(p), p.status);
  const co = await company(c);
  return zipResponse(await buildPack(c.var.cdb, c.env, co, p.from, p.to), packFilename(p.from, p.to));
});

// GET /api/export/all: every record, every receipt and the logo.
exportRoutes.get('/all', async (c) => {
  const co = await company(c);
  return zipResponse(await buildFullDownload(c.var.cdb, c.env, co), fullFilename(companyToday(co)));
});
