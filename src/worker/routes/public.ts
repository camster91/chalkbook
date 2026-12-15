// The client's link to a quote or invoice: no sign-in, found by its random token.
import { Hono } from 'hono';
import { APP_NAME } from '../../shared/brand';
import type { AppEnv } from '../auth/session';
import { loadCompany, type CompanyRow } from '../company';
import { addressLines, formatCents, formatQty, formatRate } from '../format';
import { loadLogo, sniffImage } from '../logo';
import { renderDocumentPdf } from '../pdf';
import { HTML_SECURITY_HEADERS } from '../security';
import { documentView, type DocumentView } from '../services/documents';
import { companyDb, type CompanyDb } from '../tenant';

export const publicRoutes = new Hono<AppEnv>();

const TOKEN = /^[A-Za-z0-9_-]{32}$/;

const PRIVATE = { 'cache-control': 'private, no-store', 'x-robots-tag': 'noindex' };
// Non-HTML responses; HTML gets nosniff from HTML_SECURITY_HEADERS.
const FILE = { ...PRIVATE, 'x-content-type-options': 'nosniff' };

export function escapeHtml(s: string): string {
  return s
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;')
    .replace(/'/g, '&#39;');
}

// Same plain page as a bad upload link, so a client sees the app's name and a readable message.
const NOT_FOUND_HTML =
  '<!doctype html><html lang="en"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1">' +
  '<title>Link not valid</title></head>' +
  '<body style="font-family:system-ui,sans-serif;max-width:28rem;margin:3rem auto;padding:0 1rem;line-height:1.5">' +
  `<h1 style="font-size:1.4rem">${escapeHtml(APP_NAME)}</h1>` +
  '<p>This link is not valid. It may have been mistyped or replaced by a newer one. Ask the sender for a new link.</p>' +
  '</body></html>';

const notFound = () =>
  new Response(NOT_FOUND_HTML, {
    status: 404,
    headers: { 'content-type': 'text/html; charset=utf-8', ...PRIVATE, ...HTML_SECURITY_HEADERS },
  });

// The one place this route reads env.DB directly: the token gives the company id, and everything
// after goes through companyDb for that company. Drafts are never shown.
async function find(db: D1Database, token: string): Promise<{ cdb: CompanyDb; company: CompanyRow; id: string } | null> {
  if (!TOKEN.test(token)) return null;
  const hit = await db
    .prepare(`SELECT company_id, id FROM documents WHERE public_token = ?1 AND status <> 'draft'`)
    .bind(token)
    .first<{ company_id: string; id: string }>();
  if (!hit) return null;
  const company = await loadCompany(db, hit.company_id);
  if (!company) return null;
  return { cdb: companyDb(db, hit.company_id), company, id: hit.id };
}

export function pdfResponse(bytes: Uint8Array, number: string): Response {
  return new Response(bytes as Uint8Array<ArrayBuffer>, {
    headers: {
      'content-type': 'application/pdf',
      // The number is our own format (INV-0001), safe in a header.
      'content-disposition': `inline; filename="${number.replace(/[^A-Za-z0-9-]/g, '')}.pdf"`,
      ...FILE,
    },
  });
}

publicRoutes.get('/:token', async (c) => {
  const token = c.req.param('token');
  const f = await find(c.env.DB, token);
  const view = f && (await documentView(f.cdb, f.company, f.id));
  if (!view) return notFound();
  return new Response(renderPage(view, token), {
    headers: { 'content-type': 'text/html; charset=utf-8', ...PRIVATE, ...HTML_SECURITY_HEADERS },
  });
});

publicRoutes.get('/:token/pdf', async (c) => {
  const f = await find(c.env.DB, c.req.param('token'));
  const view = f && (await documentView(f.cdb, f.company, f.id));
  if (!f || !view) return notFound();
  view.logo = await loadLogo(c.env, f.company);
  return pdfResponse(await renderDocumentPdf(view), view.number);
});

publicRoutes.get('/:token/logo', async (c) => {
  const f = await find(c.env.DB, c.req.param('token'));
  const obj = f?.company.logo_key ? await c.env.RECEIPTS.get(f.company.logo_key) : null;
  if (!obj) return notFound();
  const bytes = new Uint8Array(await obj.arrayBuffer());
  // The type comes from the bytes, as on upload; anything else is not served as an image.
  const type = sniffImage(bytes);
  if (!type) return notFound();
  return new Response(bytes, { headers: { 'content-type': type, ...FILE } });
});

// ---- page ----

const e = escapeHtml;
const lines = (xs: (string | null)[]) => xs.filter((x): x is string => !!x).map((x) => `<div>${e(x)}</div>`).join('');
// Multi-line user text: escaped first, then line breaks kept.
const para = (s: string) => e(s).replace(/\r?\n/g, '<br>');

export function renderPage(v: DocumentView, token: string): string {
  const title = v.kind === 'invoice' ? 'Invoice' : 'Quote';
  const rows = v.lines
    .map(
      (l) => `<tr><td>${para(l.description)}</td><td class="n">${e(formatQty(l.qtyHundredths))}</td>` +
        `<td class="n">${e(formatCents(l.unitCents))}</td><td class="n">${e(formatCents(l.lineCents))}</td></tr>`,
    )
    .join('');
  const tax = v.taxLabel
    ? `<tr><th>${e(v.taxLabel)} ${e(formatRate(v.taxBp))}</th><td class="n">${e(formatCents(v.taxCents))}</td></tr>`
    : '';
  const paid =
    v.kind === 'invoice' && v.status !== 'void'
      ? `<tr><th>Paid</th><td class="n">${e(formatCents(v.paidCents))}</td></tr>` +
        `<tr class="big"><th>Balance due</th><td class="n">${e(formatCents(v.balanceCents))}</td></tr>`
      : '';
  return `<!doctype html>
<html lang="en"><head><meta charset="utf-8">
<meta name="viewport" content="width=device-width, initial-scale=1">
<meta name="robots" content="noindex">
<title>${e(title)} ${e(v.number)} from ${e(v.company.name)}</title>
<style>
body{font-family:system-ui,-apple-system,Segoe UI,Roboto,sans-serif;color:#1c2321;background:#f6f7f5;margin:0;padding:16px}
main{max-width:800px;margin:0 auto;background:#fff;border-radius:12px;padding:24px;box-shadow:0 1px 3px rgba(0,0,0,.08)}
header,.parties{display:flex;flex-wrap:wrap;justify-content:space-between;gap:16px;margin-bottom:24px}
h1{margin:0 0 4px;font-size:1.5rem}.muted{color:#5b6461}.logo{max-height:64px;max-width:200px;display:block;margin-bottom:8px}
.status{display:inline-block;padding:2px 10px;border-radius:999px;background:#eef1ee;font-weight:600}
table{width:100%;border-collapse:collapse}td,th{padding:8px 6px;text-align:left;vertical-align:top;border-bottom:1px solid #e6e9e6}
.n{text-align:right;white-space:nowrap}.totals{margin-left:auto;max-width:340px;margin-top:16px}.totals th{font-weight:normal}
.big th,.big td{font-weight:700;font-size:1.1rem}.notes{margin-top:24px;white-space:normal}
a.pdf{display:inline-block;margin-top:24px;min-height:44px;line-height:44px;padding:0 16px;border-radius:8px;background:#1f6f4a;color:#fff;text-decoration:none}
</style></head>
<body><main>
<header>
<div>${v.company.hasLogo ? `<img src="/d/${e(token)}/logo" class="logo" alt="">` : ''}
<h1>${e(v.company.name)}</h1>
<div class="muted">${lines([...addressLines(v.company), v.company.phone, v.company.email])}${
    v.company.gstNumber ? `<div>GST/HST number: ${e(v.company.gstNumber)}</div>` : ''
  }</div></div>
<div><h1>${e(title)} ${e(v.number)}</h1>
<div>Date: ${e(v.issueDate)}</div>${v.dueDate && v.kind === 'invoice' ? `<div>Due: ${e(v.dueDate)}</div>` : ''}
<div>Status: <span class="status">${e(v.displayStatus)}</span></div></div>
</header>
<section class="parties"><div><div class="muted">Bill to</div><strong>${e(v.client.name)}</strong>${lines(addressLines(v.client))}</div></section>
<table><thead><tr><th>Description</th><th class="n">Qty</th><th class="n">Unit price</th><th class="n">Amount</th></tr></thead>
<tbody>${rows}</tbody></table>
<table class="totals"><tbody>
<tr><th>Subtotal</th><td class="n">${e(formatCents(v.subtotalCents))}</td></tr>${tax}
<tr class="big"><th>Total</th><td class="n">${e(formatCents(v.totalCents))}</td></tr>${paid}
</tbody></table>
${v.notes ? `<div class="notes"><strong>Notes</strong><div>${para(v.notes)}</div></div>` : ''}
${v.company.paymentNote ? `<div class="notes"><strong>How to pay</strong><div>${para(v.company.paymentNote)}</div></div>` : ''}
<a class="pdf" href="/d/${e(token)}/pdf">Download PDF</a>
</main></body></html>`;
}
