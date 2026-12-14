// The no-login receipt upload page: /u/:token. One file picker, a plain multipart form, no script.
// The token decides the company and the expense; nothing else in the request does.
import { Hono } from 'hono';
import { APP_NAME } from '../../shared/brand';
import type { AppEnv } from '../auth/session';
import { readCapped } from '../logo';
import { HTML_SECURITY_HEADERS } from '../security';
import { MAX_RECEIPT_BYTES } from '../services/expenses';
import { findUploadLink, useUploadLink } from '../services/upload-links';
import { escapeHtml } from './public';

export const uploadRoutes = new Hono<AppEnv>();

// Room for the multipart boundaries and part headers around a file at the cap.
const FORM_OVERHEAD = 64 * 1024;

const HEADERS = {
  'content-type': 'text/html; charset=utf-8',
  'cache-control': 'private, no-store',
  'x-robots-tag': 'noindex',
  ...HTML_SECURITY_HEADERS,
};

function page(status: number, title: string, body: string): Response {
  const html =
    `<!doctype html><html lang="en"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1">` +
    `<title>${escapeHtml(title)}</title></head>` +
    `<body style="font-family:system-ui,sans-serif;max-width:28rem;margin:3rem auto;padding:0 1rem;line-height:1.5">` +
    `<h1 style="font-size:1.4rem">${escapeHtml(APP_NAME)}</h1>${body}</body></html>`;
  return new Response(html, { status, headers: HEADERS });
}

const NOT_FOUND = () => page(404, 'Link not valid', '<p>This upload link is not valid.</p>');
const GONE = () =>
  page(410, 'Link used or expired', '<p>This upload link has been used or has expired. Ask for a new one.</p>');

function form(sellerName: string | null, message = ''): string {
  const what = sellerName ? `the receipt from ${escapeHtml(sellerName)}` : 'your receipt';
  return (
    (message ? `<p role="alert"><strong>${escapeHtml(message)}</strong></p>` : '') +
    `<p>Add a photo of ${what}. JPEG, PNG or WebP, up to 2 MB.</p>` +
    `<form method="post" enctype="multipart/form-data">` +
    `<p><label for="receipt">Receipt photo</label><br>` +
    `<input id="receipt" name="receipt" type="file" accept="image/jpeg,image/png,image/webp" required style="min-height:44px"></p>` +
    `<p><button type="submit" style="min-height:44px;padding:0 1.5rem;font-size:1rem">Upload</button></p></form>`
  );
}

uploadRoutes.get('/:token', async (c) => {
  const link = await findUploadLink(c.env.DB, c.req.param('token'));
  if (link === 'not_found') return NOT_FOUND();
  if (link === 'gone') return GONE();
  return page(200, 'Add a receipt', form(link.sellerName));
});

const MESSAGES: Record<string, [number, string]> = {
  too_large: [413, 'That file is over 2 MB. Pick a smaller photo.'],
  storage_full: [413, 'Receipt storage for this business is full.'],
  unsupported_type: [415, 'That file is not a JPEG, PNG or WebP photo.'],
  removed: [409, 'This expense has been removed in the app.'],
};

uploadRoutes.post('/:token', async (c) => {
  const link = await findUploadLink(c.env.DB, c.req.param('token'));
  if (link === 'not_found') return NOT_FOUND();
  if (link === 'gone') return GONE();
  const retry = (status: number, message: string) => page(status, 'Add a receipt', form(link.sellerName, message));

  const raw = await readCapped(c.req.raw, MAX_RECEIPT_BYTES + FORM_OVERHEAD);
  if (!raw) return retry(...MESSAGES.too_large);
  let file: File | null = null;
  try {
    const parsed = await new Response(raw as Uint8Array<ArrayBuffer>, {
      headers: { 'content-type': c.req.header('content-type') ?? '' },
    }).formData();
    const v = parsed.get('receipt');
    file = typeof v === 'object' && v !== null ? (v as File) : null;
  } catch {
    file = null;
  }
  if (!file || file.size === 0) return retry(422, 'Pick a photo to upload.');

  const res = await useUploadLink(link, new Uint8Array(await file.arrayBuffer()), { bucket: c.env.RECEIPTS });
  if (res.ok) return page(200, 'Receipt added', '<p>Receipt added. You can close this page.</p>');
  if (res.fail.error === 'gone') return GONE();
  if (res.fail.status === 404) return NOT_FOUND();
  const known = MESSAGES[res.fail.error];
  return retry(known?.[0] ?? res.fail.status, known?.[1] ?? 'That did not work. Try again.');
});
