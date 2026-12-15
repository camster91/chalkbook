// Quote and invoice PDF. Same fields as the client page. A normal document fits on one page;
// longer ones continue on more pages rather than dropping lines.
import { PDFDocument, StandardFonts, rgb, type PDFFont, type PDFImage, type PDFPage } from 'pdf-lib';
import { addressLines, formatCents, formatQty, formatRate } from './format';
import type { DocumentView } from './services/documents';

const PAGE_W = 612; // US Letter, points
const PAGE_H = 792;
const M = 48; // margin
const SIZE = 10;
const LEAD = 13; // line height
const GREY = rgb(0.36, 0.39, 0.38);
const INK = rgb(0.11, 0.14, 0.13);
const RULE = rgb(0.85, 0.87, 0.85);

// Table columns: description on the left, numbers right-aligned to these x positions.
const COL_DESC_W = 300;
const COL_QTY_R = 410;
const COL_UNIT_R = 490;
const COL_AMT_R = PAGE_W - M;

// The standard fonts can only draw WinAnsi characters and throw on anything else. Every string
// goes through here first: characters the font cannot draw become '?', control characters go.
// With `keepBreaks` (descriptions and notes, which go through wrap()) line breaks stay as '\n',
// and '\r\n' or a lone '\r' count as one break; otherwise a break becomes a space.
export function sanitizer(font: PDFFont): (s: string, keepBreaks?: boolean) => string {
  const ok = new Set(font.getCharacterSet());
  return (s, keepBreaks = false) => {
    let out = '';
    for (const ch of s.replace(/\t/g, ' ').replace(/\r\n?/g, '\n')) {
      const cp = ch.codePointAt(0)!;
      if (cp === 0x0a) {
        out += keepBreaks ? '\n' : ' ';
        continue;
      }
      if (cp < 0x20 || (cp >= 0x7f && cp < 0xa0)) continue;
      out += ok.has(cp) ? ch : '?';
    }
    return out;
  };
}

// Splits text into lines no wider than `width`, breaking long words where needed. Linear in the
// text length: each character's width is looked up once (cached) and widths are summed, never
// re-measured over growing substrings. The summed width is what drawText draws (it does not kern).
// `text` must already be sanitized (every character encodable).
export function wrap(text: string, font: PDFFont, size: number, width: number): string[] {
  const cache = new Map<string, number>();
  const charW = (ch: string) => {
    let v = cache.get(ch);
    if (v === undefined) {
      v = font.widthOfTextAtSize(ch, size);
      cache.set(ch, v);
    }
    return v;
  };
  const space = charW(' ');
  const out: string[] = [];
  for (const para of text.split(/\r?\n/)) {
    let line = '';
    let lineW = 0;
    for (const word of para.split(/ +/)) {
      let wordW = 0;
      for (const ch of word) wordW += charW(ch);
      if (line && lineW + space + wordW <= width) {
        line += ` ${word}`;
        lineW += space + wordW;
        continue;
      }
      if (line) out.push(line);
      if (wordW <= width) {
        line = word;
        lineW = wordW;
        continue;
      }
      // A word wider than the column: cut it into chunks that fit.
      line = '';
      lineW = 0;
      for (const ch of word) {
        const w = charW(ch);
        if (line && lineW + w > width) {
          out.push(line);
          line = '';
          lineW = 0;
        }
        line += ch;
        lineW += w;
      }
    }
    out.push(line);
  }
  return out;
}

export async function renderDocumentPdf(v: DocumentView): Promise<Uint8Array> {
  const pdf = await PDFDocument.create();
  const regular = await pdf.embedFont(StandardFonts.Helvetica);
  const bold = await pdf.embedFont(StandardFonts.HelveticaBold);
  const clean = sanitizer(regular);
  const title = v.kind === 'invoice' ? 'Invoice' : 'Quote';
  pdf.setTitle(clean(`${title} ${v.number}`));
  pdf.setProducer('pdf-lib');

  let logo: PDFImage | null = null;
  if (v.logo) {
    try {
      logo = v.logo.type === 'image/png' ? await pdf.embedPng(v.logo.bytes) : await pdf.embedJpg(v.logo.bytes);
    } catch {
      logo = null; // A damaged image is left off rather than failing the document.
    }
  }

  let page: PDFPage = pdf.addPage([PAGE_W, PAGE_H]);
  let y = PAGE_H - M;

  const text = (s: string, x: number, opts: { font?: PDFFont; size?: number; color?: ReturnType<typeof rgb> } = {}) =>
    page.drawText(clean(s), { x, y, font: opts.font ?? regular, size: opts.size ?? SIZE, color: opts.color ?? INK });
  const right = (s: string, xr: number, font: PDFFont = regular, size = SIZE) => {
    const t = clean(s);
    page.drawText(t, { x: xr - font.widthOfTextAtSize(t, size), y, font, size, color: INK });
  };
  const rule = () => page.drawLine({ start: { x: M, y: y + 4 }, end: { x: PAGE_W - M, y: y + 4 }, thickness: 0.5, color: RULE });
  const tableHeader = () => {
    text('Description', M, { font: bold });
    right('Qty', COL_QTY_R, bold);
    right('Unit price', COL_UNIT_R, bold);
    right('Amount', COL_AMT_R, bold);
    y -= LEAD;
    rule();
    y -= 4;
  };
  // Starts a new page when fewer than `h` points are left; returns true if it did.
  const room = (h: number, withHeader = false) => {
    if (y - h >= M + LEAD) return false;
    page = pdf.addPage([PAGE_W, PAGE_H]);
    y = PAGE_H - M;
    text(`${title} ${v.number} (continued)`, M, { color: GREY });
    y -= LEAD * 2;
    if (withHeader) tableHeader();
    return true;
  };

  // Header: company on the left, document on the right.
  const top = y;
  if (logo) {
    const s = logo.scaleToFit(160, 56);
    page.drawImage(logo, { x: M, y: y - s.height + SIZE, width: s.width, height: s.height });
    y -= s.height + 6;
  }
  for (const l of wrap(clean(v.company.name), bold, 14, 300)) {
    text(l, M, { font: bold, size: 14 });
    y -= 17;
  }
  const companyLines = [...addressLines(v.company), v.company.phone, v.company.email].filter((x): x is string => !!x);
  if (v.company.gstNumber) companyLines.push(`GST/HST number: ${v.company.gstNumber}`);
  for (const l of companyLines) {
    for (const w of wrap(clean(l), regular, SIZE, 300)) {
      text(w, M, { color: GREY });
      y -= LEAD;
    }
  }
  const leftBottom = y;

  y = top;
  right(`${title} ${v.number}`, PAGE_W - M, bold, 16);
  y -= 20;
  right(`Date: ${v.issueDate}`, PAGE_W - M);
  y -= LEAD;
  if (v.kind === 'invoice' && v.dueDate) {
    right(`Due: ${v.dueDate}`, PAGE_W - M);
    y -= LEAD;
  }
  right(`Status: ${v.displayStatus}`, PAGE_W - M);
  y -= LEAD;
  y = Math.min(y, leftBottom) - LEAD;

  // Bill to.
  text('Bill to', M, { color: GREY });
  y -= LEAD;
  for (const l of wrap(clean(v.client.name), bold, SIZE, 300)) {
    text(l, M, { font: bold });
    y -= LEAD;
  }
  for (const l of addressLines(v.client)) {
    for (const w of wrap(clean(l), regular, SIZE, 300)) {
      text(w, M);
      y -= LEAD;
    }
  }
  y -= LEAD;

  // Lines.
  tableHeader();
  for (const l of v.lines) {
    const desc = wrap(clean(l.description, true), regular, SIZE, COL_DESC_W);
    room(LEAD, true);
    right(formatQty(l.qtyHundredths), COL_QTY_R);
    right(formatCents(l.unitCents), COL_UNIT_R);
    right(formatCents(l.lineCents), COL_AMT_R);
    for (const d of desc) {
      room(LEAD, true);
      text(d, M);
      y -= LEAD;
    }
    y -= 3;
  }
  rule();
  y -= 6;

  // Totals.
  const totals: [string, string, boolean][] = [['Subtotal', formatCents(v.subtotalCents), false]];
  if (v.taxLabel) totals.push([`${v.taxLabel} ${formatRate(v.taxBp)}`, formatCents(v.taxCents), false]);
  totals.push(['Total', formatCents(v.totalCents), true]);
  if (v.kind === 'invoice' && v.status !== 'void') {
    totals.push(['Paid', formatCents(v.paidCents), false]);
    totals.push(['Balance due', formatCents(v.balanceCents), true]);
  }
  room(totals.length * LEAD);
  for (const [label, amount, strong] of totals) {
    right(label, COL_UNIT_R, strong ? bold : regular);
    right(amount, COL_AMT_R, strong ? bold : regular);
    y -= LEAD;
  }

  // Notes and how to pay.
  for (const [heading, body] of [['Notes', v.notes], ['How to pay', v.company.paymentNote]] as const) {
    if (!body) continue;
    y -= LEAD;
    room(LEAD * 2);
    text(heading, M, { font: bold });
    y -= LEAD;
    for (const l of wrap(clean(body, true), regular, SIZE, PAGE_W - 2 * M)) {
      room(LEAD);
      text(l, M);
      y -= LEAD;
    }
  }

  const pages = pdf.getPages();
  if (pages.length > 1) {
    pages.forEach((p, i) => {
      const label = `Page ${i + 1} of ${pages.length}`;
      p.drawText(label, { x: PAGE_W - M - regular.widthOfTextAtSize(label, 8), y: M / 2, size: 8, font: regular, color: GREY });
    });
  }
  return pdf.save();
}
