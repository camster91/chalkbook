import { auditStatement } from '../audit';
import { bad, isFail, type Fail } from '../company-fields';
import type { CompanyRow } from '../company';
import { documentTotals, lineCents } from '../tax/calc';
import { taxable } from '../tax/eligibility';
import { rateFor, type Province } from '../tax/rates';
import { newId, type CompanyDb } from '../tenant';
import {
  addDays, checkDate, MAX_AMOUNT_CENTS, companyToday, isGuardError, listPaymentRows, paymentJson, statusStatement, type PaymentOut,
} from './ledger';
import { applyStatements, getDepositRow, heldDeposits, type DepositOut, type DepositRow } from './deposits';
import { mustRegisterProblem } from './sales';
import { aiClears, conflict, fail, notFound, ok, type Actor, type Failure, type Result } from './types';

export type DocKind = 'quote' | 'invoice';
export type DocStatus = 'draft' | 'sent' | 'accepted' | 'declined' | 'partial' | 'paid' | 'void';
export const DISPLAY_STATUSES = ['Draft', 'Pending', 'Part paid', 'Overdue', 'Paid', 'Void', 'Sent', 'Accepted', 'Declined'] as const;
export type DisplayStatus = (typeof DISPLAY_STATUSES)[number];

const MAX_LINES = 200;
const MAX_DESCRIPTION = 500;
const MAX_NOTES = 2000;
const MAX_QUERY = 200;
const MAX_ID = 100;
const NUMBER_TRIES = 5;
export const DUE_DAYS = 30;

export interface DocumentRow {
  id: string;
  client_id: string;
  job_id: string | null;
  kind: DocKind;
  number: string;
  status: DocStatus;
  issue_date: string;
  due_date: string | null;
  tax_province: Province;
  tax_label: string;
  tax_bp: number;
  subtotal_cents: number;
  tax_cents: number;
  total_cents: number;
  public_token: string;
  notes: string | null;
  entered_by: 'user' | 'ai';
  confirmed_at: string | null;
  created_at: string;
  client_name: string;
  paid_cents: number;
  display_status: DisplayStatus;
}

interface LineRow {
  description: string;
  qty_hundredths: number;
  unit_cents: number;
  line_cents: number;
}

export interface LineOut {
  description: string;
  qtyHundredths: number;
  unitCents: number;
  lineCents: number;
}

export function documentJson(r: DocumentRow) {
  return {
    id: r.id,
    kind: r.kind,
    number: r.number,
    status: r.status,
    displayStatus: r.display_status,
    clientId: r.client_id,
    clientName: r.client_name,
    jobId: r.job_id,
    issueDate: r.issue_date,
    dueDate: r.due_date,
    taxProvince: r.tax_province,
    taxLabel: r.tax_label,
    taxBp: r.tax_bp,
    subtotalCents: r.subtotal_cents,
    taxCents: r.tax_cents,
    totalCents: r.total_cents,
    paidCents: r.paid_cents,
    balanceCents: r.status === 'void' ? 0 : r.total_cents - r.paid_cents,
    notes: r.notes,
    publicToken: r.public_token,
    enteredBy: r.entered_by,
    confirmedAt: r.confirmed_at,
    createdAt: r.created_at,
  };
}
export interface Totals {
  taxLabel: string;
  taxBp: number;
  subtotalCents: number;
  taxCents: number;
  totalCents: number;
}

// A draft's stored totals are what was worked out when it was last saved. Sending works tax out
// again (registration, its date and rates may have changed since), so a draft read also carries
// what sending would do now: `totals` are the figures it would go out with (null if it cannot be
// sent as it is), `changed` says they differ from the stored ones, and `problem` is why sending
// would be refused. The app shows these, never its own tax maths.
export interface SendPreview {
  totals: Totals | null;
  changed: boolean;
  problem: { error: string; message: string | null } | null;
}

export type DocumentOut = ReturnType<typeof documentJson> & {
  lines?: LineOut[];
  payments?: PaymentOut[];
  // Drafts only.
  sendPreview?: SendPreview;
  // Invoices that can still take a payment (draft, sent, partial): the client's deposits that are
  // not applied to any invoice yet.
  heldDeposits?: DepositOut[];
};

// ?2 is always "today" in the company's time zone; it decides Overdue. Stored status never changes.
const DISPLAY = `CASE
    WHEN d.kind = 'quote' THEN (CASE d.status WHEN 'draft' THEN 'Draft' WHEN 'sent' THEN 'Sent'
      WHEN 'accepted' THEN 'Accepted' ELSE 'Declined' END)
    WHEN d.status = 'draft' THEN 'Draft'
    WHEN d.status = 'void' THEN 'Void'
    WHEN d.status = 'paid' THEN 'Paid'
    WHEN d.due_date IS NOT NULL AND d.due_date < ?2 THEN 'Overdue'
    WHEN d.status = 'partial' THEN 'Part paid'
    ELSE 'Pending' END`;

const SELECT_DOC = `SELECT d.id, d.client_id, d.job_id, d.kind, d.number, d.status, d.issue_date, d.due_date,
    d.tax_province, d.tax_label, d.tax_bp, d.subtotal_cents, d.tax_cents, d.total_cents, d.public_token, d.notes,
    d.entered_by, d.confirmed_at, d.created_at, c.name AS client_name,
    (SELECT COALESCE(SUM(p.amount_cents), 0) FROM payments p
       WHERE p.company_id = ?1 AND p.document_id = d.id AND p.removed_at IS NULL) AS paid_cents,
    ${DISPLAY} AS display_status
  FROM documents d JOIN contacts c ON c.id = d.client_id AND c.company_id = ?1`;

function getRow(cdb: CompanyDb, id: string, today: string): Promise<DocumentRow | null> {
  return cdb.first<DocumentRow>(`${SELECT_DOC} WHERE d.company_id = ?1 AND d.id = ?3`, today, id);
}

function getLines(cdb: CompanyDb, documentId: string): Promise<LineRow[]> {
  return cdb.all<LineRow>(
    `SELECT description, qty_hundredths, unit_cents, line_cents FROM document_lines
     WHERE company_id = ?1 AND document_id = ?2 ORDER BY position`,
    documentId,
  );
}

const lineJson = (l: LineRow): LineOut => ({
  description: l.description,
  qtyHundredths: l.qty_hundredths,
  unitCents: l.unit_cents,
  lineCents: l.line_cents,
});

// One document with its lines and non-removed payments.
export async function getDocument(
  cdb: CompanyDb,
  company: CompanyRow,
  id: string,
  now: Date = new Date(),
): Promise<Result<DocumentOut>> {
  const row = await getRow(cdb, id, companyToday(company, now));
  if (!row) return notFound;
  const [lines, payments] = await Promise.all([getLines(cdb, id), listPaymentRows(cdb, id)]);
  const out: DocumentOut = { ...documentJson(row), lines: lines.map(lineJson), payments: payments.map(paymentJson) };
  if (row.status === 'draft') out.sendPreview = await sendPreview(cdb, company, row, lines.map(lineJson), now);
  if (row.kind === 'invoice' && ['draft', 'sent', 'partial'].includes(row.status)) {
    out.heldDeposits = await heldDeposits(cdb, row.client_id);
  }
  return ok(out);
}

const totalsOf = (v: Totals): Totals => ({
  taxLabel: v.taxLabel, taxBp: v.taxBp, subtotalCents: v.subtotalCents, taxCents: v.taxCents, totalCents: v.totalCents,
});

const failMessage = (f: Failure): string | null => ('message' in f && typeof f.message === 'string' ? f.message : null);

async function sendPreview(cdb: CompanyDb, company: CompanyRow, row: DocumentRow, lines: LineOut[], now: Date): Promise<SendPreview> {
  const c = await sendCheck(cdb, company, row, lines, now);
  if ('fail' in c) {
    const totals = c.v ? totalsOf(c.v) : null;
    return {
      totals,
      changed: totals ? totals.totalCents !== row.total_cents || totals.taxCents !== row.tax_cents : false,
      problem: { error: c.fail.error, message: failMessage(c.fail) },
    };
  }
  const totals = totalsOf(c.v);
  return { totals, changed: totals.totalCents !== row.total_cents || totals.taxCents !== row.tax_cents, problem: null };
}

export const GST_NUMBER_REQUIRED_MESSAGE =
  'Add your GST/HST number in Settings before you send invoices. Your client needs it on the invoice to claim back the tax.';

// Everything sending a draft checks, in order: the document is still valid (client, job, rate),
// a registered company has its GST/HST number (invoices), and an unregistered company has not
// passed $30,000 (see sales.ts). `v` is the figures it would go out with, when they can be worked out.
async function sendCheck(
  cdb: CompanyDb,
  company: CompanyRow,
  cur: DocumentRow,
  lines: LineOut[],
  now: Date,
): Promise<{ v: Checked } | { fail: Failure; v?: Checked }> {
  const v = await checkInput(cdb, company, {
    kind: cur.kind, clientId: cur.client_id, jobId: cur.job_id, issueDate: cur.issue_date, dueDate: cur.due_date,
    notes: cur.notes, lines,
  });
  if (isFail(v)) return { fail: v };
  if (cur.kind === 'invoice' && company.gst_registered === 1 && !company.gst_number) {
    return { v, fail: { status: 422, error: 'gst_number_required', field: 'gstNumber', message: GST_NUMBER_REQUIRED_MESSAGE } };
  }
  const must = await mustRegisterProblem(cdb, company, v, now);
  if (must) return { v, fail: must };
  return { v };
}

// ---- list ----

const SORTS: Record<string, (dir: string) => string> = {
  client: (dir) => `LOWER(c.name) ${dir}`,
  amount: (dir) => `d.total_cents ${dir}`,
  due: (dir) => `d.due_date IS NULL, d.due_date ${dir}`,
  number: (dir) => `d.kind ${dir}, LENGTH(d.number) ${dir}, d.number ${dir}`,
};

// LIKE pattern for "contains q", with \ % _ taken literally.
export const likeContains = (q: string) => `%${q.replace(/[\\%_]/g, (ch) => `\\${ch}`)}%`;

export async function listDocuments(
  cdb: CompanyDb,
  company: CompanyRow,
  query: Record<string, string | undefined>,
  now: Date = new Date(),
): Promise<Result<DocumentOut[]>> {
  const where = ['d.company_id = ?1'];
  const params: unknown[] = [companyToday(company, now)];
  const add = (clause: (n: string) => string, value: unknown) => {
    params.push(value);
    where.push(clause(`?${params.length + 1}`));
  };
  const { kind, jobId, clientId, displayStatus, q, sort, dir, limit } = query;
  if (kind !== undefined) {
    if (kind !== 'quote' && kind !== 'invoice') return fail(bad('kind'));
    add((n) => `d.kind = ${n}`, kind);
  }
  if (jobId !== undefined) {
    if (jobId === '' || jobId.length > MAX_ID) return fail(bad('jobId'));
    add((n) => `d.job_id = ${n}`, jobId);
  }
  if (clientId !== undefined) {
    if (clientId === '' || clientId.length > MAX_ID) return fail(bad('clientId'));
    add((n) => `d.client_id = ${n}`, clientId);
  }
  if (displayStatus !== undefined) {
    if (!(DISPLAY_STATUSES as readonly string[]).includes(displayStatus)) return fail(bad('displayStatus'));
    add((n) => `display_status = ${n}`, displayStatus);
  }
  if (q !== undefined) {
    if (q.length > MAX_QUERY) return fail(bad('q'));
    // Control characters are dropped so the field separator below can never be matched.
    const text = q.replace(/[\u0000-\u001f\u007f]/g, '').trim();
    if (text) {
      // Number, client name and notes joined by char(1): one LIKE, no OR, never matches across fields.
      add((n) => `(d.number || char(1) || c.name || char(1) || COALESCE(d.notes, '')) LIKE ${n} ESCAPE '\\'`, likeContains(text));
    }
  }
  if (dir !== undefined && dir !== 'asc' && dir !== 'desc') return fail(bad('dir'));
  if (sort !== undefined && !(sort in SORTS)) return fail(bad('sort'));
  const order = sort
    ? `${SORTS[sort](dir ?? 'asc')}, d.kind, LENGTH(d.number), d.number, d.id`
    : `d.issue_date ${dir ?? 'desc'}, d.created_at ${dir ?? 'desc'}, d.id`;
  // Optional limit, 1 to 50 (the Overview shows three). No limit lists them all.
  let limitSql = '';
  if (limit !== undefined) {
    if (!/^\d{1,2}$/.test(limit) || Number(limit) < 1 || Number(limit) > 50) return fail(bad('limit'));
    params.push(Number(limit));
    limitSql = ` LIMIT ?${params.length + 1}`;
  }
  const rows = await cdb.all<DocumentRow>(`${SELECT_DOC} WHERE ${where.join(' AND ')} ORDER BY ${order}${limitSql}`, ...params);
  return ok(rows.map(documentJson));
}

// ---- input ----

interface LineIn {
  description: string;
  qtyHundredths: number;
  unitCents: number;
}

interface Checked {
  kind: DocKind;
  clientId: string;
  jobId: string | null;
  issueDate: string;
  dueDate: string | null;
  notes: string | null;
  lines: (LineIn & { lineCents: number })[];
  taxProvince: Province;
  taxLabel: string;
  taxBp: number;
  subtotalCents: number;
  taxCents: number;
  totalCents: number;
}

function checkLines(v: unknown): LineIn[] | Fail {
  if (!Array.isArray(v) || v.length < 1 || v.length > MAX_LINES) return bad('lines');
  const out: LineIn[] = [];
  for (const l of v) {
    if (typeof l !== 'object' || l === null || Array.isArray(l)) return bad('lines');
    const { description, qtyHundredths, unitCents } = l as Record<string, unknown>;
    const d = typeof description === 'string' ? description.trim() : '';
    if (d === '' || d.length > MAX_DESCRIPTION) return bad('lines');
    if (typeof qtyHundredths !== 'number' || !Number.isSafeInteger(qtyHundredths) || qtyHundredths <= 0) return bad('lines');
    if (typeof unitCents !== 'number' || !Number.isSafeInteger(unitCents) || unitCents < 0) return bad('lines');
    out.push({ description: d, qtyHundredths, unitCents });
  }
  return out;
}

// Validates a whole document body and works out province, tax and totals. `b` is the full set of
// values (for PATCH, the stored values with the body laid over them).
async function checkInput(cdb: CompanyDb, company: CompanyRow, b: Record<string, unknown>): Promise<Checked | Fail> {
  const kind = b.kind;
  if (kind !== 'quote' && kind !== 'invoice') return bad('kind');

  if (typeof b.clientId !== 'string' || b.clientId === '' || b.clientId.length > MAX_ID) return bad('clientId');
  const client = await cdb.first<{ type: string; country: string; province: Province | null }>(
    `SELECT type, country, province FROM contacts WHERE company_id = ?1 AND id = ?2`,
    b.clientId,
  );
  if (!client || client.type !== 'client') return bad('clientId');
  if (client.country !== 'CA') return { status: 422, error: 'foreign_client_unsupported', field: 'clientId' };

  let jobId: string | null = null;
  let jobProvince: Province | null = null;
  if (b.jobId !== undefined && b.jobId !== null && b.jobId !== '') {
    if (typeof b.jobId !== 'string' || b.jobId.length > MAX_ID) return bad('jobId');
    const job = await cdb.first<{ client_id: string | null; province: Province }>(
      `SELECT client_id, province FROM jobs WHERE company_id = ?1 AND id = ?2`,
      b.jobId,
    );
    if (!job || job.client_id !== b.clientId) return bad('jobId');
    jobId = b.jobId;
    jobProvince = job.province;
  }

  const issueDate = checkDate(b.issueDate, 'issueDate');
  if (isFail(issueDate)) return issueDate;
  let dueDate: string | null = null;
  if (b.dueDate === undefined || b.dueDate === null) {
    dueDate = kind === 'invoice' ? addDays(issueDate, DUE_DAYS) : null;
  } else {
    const d = checkDate(b.dueDate, 'dueDate');
    if (isFail(d)) return d;
    if (d < issueDate) return bad('dueDate', 'before_issue_date');
    dueDate = d;
  }

  let notes: string | null = null;
  if (b.notes !== undefined && b.notes !== null) {
    if (typeof b.notes !== 'string') return bad('notes');
    const t = b.notes.trim();
    if (t.length > MAX_NOTES) return bad('notes');
    notes = t === '' ? null : t;
  }

  const lines = checkLines(b.lines);
  if (isFail(lines)) return lines;

  const taxProvince = jobProvince ?? client.province ?? company.province;
  let taxLabel = '';
  let taxBp = 0;
  if (taxable(company, issueDate)) {
    try {
      const rate = rateFor(taxProvince, issueDate);
      taxLabel = rate.label;
      taxBp = rate.bp;
    } catch {
      return bad('issueDate', 'no_rate');
    }
  }

  try {
    const totals = documentTotals(lines, taxBp);
    if (!Number.isSafeInteger(totals.totalCents) || totals.totalCents > MAX_AMOUNT_CENTS) return bad('lines', 'too_large');
    return {
      kind, clientId: b.clientId, jobId, issueDate, dueDate, notes,
      lines: lines.map((l) => ({ ...l, lineCents: lineCents(l.qtyHundredths, l.unitCents) })),
      taxProvince, taxLabel, taxBp, ...totals,
    };
  } catch (e) {
    if (e instanceof RangeError) return bad('lines', 'too_large');
    throw e;
  }
}

const asBody = (input: unknown): Record<string, unknown> | Fail =>
  typeof input === 'object' && input !== null && !Array.isArray(input) ? (input as Record<string, unknown>) : bad('body');

// ---- writes ----

type Stmt = { sql: string; params: unknown[] };

function lineStatements(documentId: string, lines: Checked['lines']): Stmt[] {
  return lines.map((l, i) => ({
    sql: `INSERT INTO document_lines (id, company_id, document_id, position, description, qty_hundredths, unit_cents, line_cents)
     VALUES (?2, ?1, ?3, ?4, ?5, ?6, ?7, ?8)`,
    params: [newId(), documentId, i + 1, l.description, l.qtyHundredths, l.unitCents, l.lineCents],
  }));
}

// What the audit log keeps of a document.
const auditView = (v: Checked & { number?: string; status?: string }) => ({
  number: v.number, kind: v.kind, status: v.status, clientId: v.clientId, jobId: v.jobId, issueDate: v.issueDate,
  dueDate: v.dueDate, notes: v.notes, taxProvince: v.taxProvince, taxLabel: v.taxLabel, taxBp: v.taxBp,
  subtotalCents: v.subtotalCents, taxCents: v.taxCents, totalCents: v.totalCents,
  lines: v.lines.map((l) => ({ description: l.description, qtyHundredths: l.qtyHundredths, unitCents: l.unitCents })),
});

export const formatNumber = (kind: DocKind, n: number) => `${kind === 'invoice' ? 'INV' : 'Q'}-${String(n).padStart(4, '0')}`;

// 24 random bytes, base64url without padding (32 characters).
export function newPublicToken(): string {
  const bytes = crypto.getRandomValues(new Uint8Array(24));
  return btoa(String.fromCharCode(...bytes)).replace(/\+/g, '-').replace(/\//g, '_').replace(/=+$/, '');
}

const isNumberClash = (e: unknown) =>
  e instanceof Error && /UNIQUE constraint failed: documents\.company_id, documents\.kind, documents\.number/.test(e.message);

// Inserts a new document. `extra` runs in the same batch, before the insert (a convert's quote
// update). Takes a fresh number and retries when the number is already used.
async function insertDocument(
  cdb: CompanyDb,
  v: Checked,
  actor: Actor,
  extra: (id: string) => Stmt[] = () => [],
): Promise<Result<string>> {
  const id = newId();
  const token = newPublicToken();
  const at = new Date().toISOString();
  for (let attempt = 0; attempt < NUMBER_TRIES; attempt++) {
    const number = formatNumber(v.kind, await cdb.nextNumber(v.kind));
    try {
      await cdb.batch([
        ...extra(id),
        {
          sql: `INSERT INTO documents (id, company_id, client_id, job_id, kind, number, status, issue_date, due_date,
             tax_province, tax_label, tax_bp, subtotal_cents, tax_cents, total_cents, public_token, notes, entered_by,
             confirmed_at, created_at)
           VALUES (?2, ?1, ?3, ?4, ?5, ?6, 'draft', ?7, ?8, ?9, ?10, ?11, ?12, ?13, ?14, ?15, ?16, ?17, ?18, ?19)`,
          params: [
            id, v.clientId, v.jobId, v.kind, number, v.issueDate, v.dueDate, v.taxProvince, v.taxLabel, v.taxBp,
            v.subtotalCents, v.taxCents, v.totalCents, token, v.notes, actor.actor, actor.actor === 'user' ? at : null, at,
          ],
        },
        ...lineStatements(id, v.lines),
        auditStatement({ ...actor, entity: 'document', entityId: id, action: 'create', after: auditView({ ...v, number, status: 'draft' }) }),
      ]);
      return ok(id);
    } catch (e) {
      if (isNumberClash(e)) continue;
      if (isGuardError(e)) return conflict('invalid_status');
      throw e;
    }
  }
  return conflict('number_taken');
}

export async function createDocument(
  cdb: CompanyDb,
  company: CompanyRow,
  input: unknown,
  actor: Actor,
  now: Date = new Date(),
): Promise<Result<DocumentOut>> {
  const b = asBody(input);
  if (isFail(b)) return fail(b);
  const v = await checkInput(cdb, company, b);
  if (isFail(v)) return fail(v);
  // Past the $30,000 line a draft can still be saved; only sending is refused (sendCheck).
  const res = await insertDocument(cdb, v, actor);
  if (!res.ok) return res;
  return getDocument(cdb, company, res.value, now);
}

// POST /api/documents/preview: the totals a save would work out, without saving anything, so
// the editor can show tax and the total as the owner types (the browser never does tax maths).
export async function previewDocument(cdb: CompanyDb, company: CompanyRow, input: unknown): Promise<Result<Totals>> {
  const b = asBody(input);
  if (isFail(b)) return fail(b);
  const v = await checkInput(cdb, company, b);
  if (isFail(v)) return fail(v);
  return ok(totalsOf(v));
}

// An invoice is editable only as a draft; a quote until it is accepted or declined.
const EDITABLE: Record<DocKind, DocStatus[]> = { invoice: ['draft'], quote: ['draft', 'sent'] };
const sqlList = (xs: string[]) => xs.map((x) => `'${x}'`).join(', ');

export async function updateDocument(
  cdb: CompanyDb,
  company: CompanyRow,
  id: string,
  input: unknown,
  actor: Actor,
  now: Date = new Date(),
): Promise<Result<DocumentOut>> {
  const cur = await getRow(cdb, id, companyToday(company, now));
  if (!cur) return notFound;
  if (!EDITABLE[cur.kind].includes(cur.status)) return conflict('locked');
  const b = asBody(input);
  if (isFail(b)) return fail(b);
  if ('kind' in b && b.kind !== cur.kind) return fail(bad('kind'));
  const lines = 'lines' in b ? b.lines : (await getLines(cdb, id)).map(lineJson);
  // A new issue date without a due date takes the default due date again.
  const dueDate = 'dueDate' in b ? b.dueDate : 'issueDate' in b ? undefined : cur.due_date;
  const merged = {
    kind: cur.kind,
    clientId: 'clientId' in b ? b.clientId : cur.client_id,
    jobId: 'jobId' in b ? b.jobId : cur.job_id,
    issueDate: 'issueDate' in b ? b.issueDate : cur.issue_date,
    notes: 'notes' in b ? b.notes : cur.notes,
    dueDate,
    lines,
  };
  const v = await checkInput(cdb, company, merged);
  if (isFail(v)) return fail(v);
  const oldLines = await getLines(cdb, id);
  // The audit keeps the same fields as auditView, never the public link token.
  const before = auditView({
    kind: cur.kind, clientId: cur.client_id, jobId: cur.job_id, issueDate: cur.issue_date, dueDate: cur.due_date,
    notes: cur.notes, taxProvince: cur.tax_province, taxLabel: cur.tax_label, taxBp: cur.tax_bp,
    subtotalCents: cur.subtotal_cents, taxCents: cur.tax_cents, totalCents: cur.total_cents,
    lines: oldLines.map(lineJson), number: cur.number, status: cur.status,
  });
  try {
    await cdb.batch([
      {
        // Guard: fails the batch if the document stopped being editable since it was read.
        sql: `UPDATE documents SET status = CASE WHEN status IN (${sqlList(EDITABLE[cur.kind])}) THEN status ELSE NULL END,
           client_id = ?3, job_id = ?4, issue_date = ?5, due_date = ?6, tax_province = ?7, tax_label = ?8, tax_bp = ?9,
           subtotal_cents = ?10, tax_cents = ?11, total_cents = ?12, notes = ?13${aiClears(actor)}
         WHERE company_id = ?1 AND id = ?2`,
        params: [id, v.clientId, v.jobId, v.issueDate, v.dueDate, v.taxProvince, v.taxLabel, v.taxBp, v.subtotalCents, v.taxCents, v.totalCents, v.notes],
      },
      { sql: `DELETE FROM document_lines WHERE company_id = ?1 AND document_id = ?2`, params: [id] },
      ...lineStatements(id, v.lines),
      auditStatement({
        ...actor, entity: 'document', entityId: id, action: 'update',
        before, after: auditView({ ...v, number: cur.number, status: cur.status }),
      }),
    ]);
  } catch (e) {
    if (isGuardError(e)) return conflict('locked');
    throw e;
  }
  return getDocument(cdb, company, id, now);
}

// Sending works out tax again from the stored fields, so a draft made before the company
// registered (or stopped being registered), or before a rate change, goes out with today's
// rules for its own issue date (the draft read shows these figures first, see SendPreview).
// A $0 invoice has nothing to collect, so it is paid at once.
// `input.depositIds` (app only): held deposits of the same client to apply in the same step,
// each as a payment of its full amount. They must add up to no more than the total.
export interface SendHooks {
  // Tests only: runs after the draft and its lines are read and before the batch is written.
  beforeWrite?: () => Promise<void>;
}

const CHANGED = fail({
  status: 409,
  error: 'changed',
  message: 'This was changed while it was being sent. Check it and send it again.',
});

export async function sendDocument(
  cdb: CompanyDb,
  company: CompanyRow,
  id: string,
  actor: Actor,
  now: Date = new Date(),
  input: unknown = {},
  hooks: SendHooks = {},
): Promise<Result<DocumentOut>> {
  const cur = await getRow(cdb, id, companyToday(company, now));
  if (!cur) return notFound;
  if (cur.status !== 'draft') return conflict('invalid_status');
  const deposits = await checkDeposits(cdb, cur, input);
  if (isFail(deposits)) return fail(deposits);
  const lines = (await getLines(cdb, id)).map(lineJson);
  const c = await sendCheck(cdb, company, cur, lines, now);
  if ('fail' in c) return fail(c.fail);
  const v = c.v;
  const held = deposits.reduce((n, d) => n + d.amount_cents, 0);
  if (held > v.totalCents) {
    return fail({ status: 422, error: 'over_balance', field: 'depositIds', message: 'These deposits add up to more than the invoice total.' });
  }
  const to: DocStatus = cur.kind === 'invoice' && v.totalCents === 0 ? 'paid' : 'sent';
  const applying = deposits.map((d) => applyStatements(d, id, cur.issue_date, actor).statements).flat();
  // The first invoice sent on a quoted job means the work is on: the job becomes active.
  const job = cur.kind === 'invoice' && cur.job_id
    ? await cdb.first<{ status: string }>(`SELECT status FROM jobs WHERE company_id = ?1 AND id = ?2`, cur.job_id)
    : null;
  const jobActive: Stmt[] = job?.status === 'quoted'
    ? [
        { sql: `UPDATE jobs SET status = 'active' WHERE company_id = ?1 AND id = ?2 AND status = 'quoted'`, params: [cur.job_id] },
        auditStatement({ ...actor, entity: 'job', entityId: cur.job_id!, action: 'update', before: { status: 'quoted' }, after: { status: 'active' } }),
      ]
    : [];
  await hooks.beforeWrite?.();
  try {
    await cdb.batch([
      {
        // Guard: fails the batch if the document stopped being a draft since it was read, or an
        // edit changed what the tax was worked out from (any line change moves the stored
        // subtotal; the client, job and issue date pick the rate). The send then stops rather
        // than lock new lines under totals worked out from the old ones.
        sql: `UPDATE documents SET status = CASE WHEN status = 'draft' AND subtotal_cents = ?10 AND issue_date = ?11
             AND client_id = ?12 AND COALESCE(job_id, '') = ?13 THEN ?3 ELSE NULL END,
           tax_province = ?4, tax_label = ?5, tax_bp = ?6, subtotal_cents = ?7, tax_cents = ?8, total_cents = ?9${aiClears(actor)}
         WHERE company_id = ?1 AND id = ?2`,
        params: [id, to, v.taxProvince, v.taxLabel, v.taxBp, v.subtotalCents, v.taxCents, v.totalCents,
          cur.subtotal_cents, cur.issue_date, cur.client_id, cur.job_id ?? ''],
      },
      auditStatement({
        ...actor, entity: 'document', entityId: id, action: 'send',
        before: { status: cur.status, taxProvince: cur.tax_province, taxLabel: cur.tax_label, taxBp: cur.tax_bp,
          subtotalCents: cur.subtotal_cents, taxCents: cur.tax_cents, totalCents: cur.total_cents },
        after: { status: to, taxProvince: v.taxProvince, taxLabel: v.taxLabel, taxBp: v.taxBp,
          subtotalCents: v.subtotalCents, taxCents: v.taxCents, totalCents: v.totalCents },
      }),
      ...applying,
      ...(applying.length ? [statusStatement(id)] : []),
      ...jobActive,
    ]);
  } catch (e) {
    if (!isGuardError(e)) throw e;
    const now2 = await getRow(cdb, id, companyToday(company, now));
    if (now2 && now2.status === 'draft') {
      const same = now2.subtotal_cents === cur.subtotal_cents && now2.issue_date === cur.issue_date &&
        now2.client_id === cur.client_id && (now2.job_id ?? '') === (cur.job_id ?? '');
      if (!same) return CHANGED;
      if (deposits.length) return conflict('applied');
    }
    return conflict('invalid_status');
  }
  return getDocument(cdb, company, id, now);
}

const MAX_DEPOSITS = 20;

// The deposits named in a send: unapplied, not removed, of this invoice's client.
async function checkDeposits(cdb: CompanyDb, cur: DocumentRow, input: unknown): Promise<DepositRow[] | Fail> {
  if (input === null || input === undefined) return [];
  if (typeof input !== 'object' || Array.isArray(input)) return bad('body');
  const ids = (input as Record<string, unknown>).depositIds;
  if (ids === undefined) return [];
  if (!Array.isArray(ids) || ids.length > MAX_DEPOSITS || new Set(ids).size !== ids.length) return bad('depositIds');
  if (ids.length && cur.kind !== 'invoice') return bad('depositIds');
  const out: DepositRow[] = [];
  for (const depId of ids) {
    if (typeof depId !== 'string' || depId === '' || depId.length > MAX_ID) return bad('depositIds');
    const d = await getDepositRow(cdb, depId);
    if (!d || d.removed_at) return bad('depositIds');
    if (d.applied_payment_id) return { status: 422, error: 'applied', field: 'depositIds', message: 'That deposit is already on an invoice.' };
    if (d.client_id !== cur.client_id) {
      return { status: 422, error: 'wrong_client', field: 'depositIds', message: 'That deposit is for a different client.' };
    }
    out.push(d);
  }
  return out;
}

// A quote becomes a new draft invoice, dated today, with the same client, job, notes and lines;
// the quote becomes accepted. Tax is worked out again for the invoice's own date.
export async function convertQuote(
  cdb: CompanyDb,
  company: CompanyRow,
  id: string,
  actor: Actor,
  now: Date = new Date(),
): Promise<Result<DocumentOut>> {
  const cur = await getRow(cdb, id, companyToday(company, now));
  if (!cur) return notFound;
  if (cur.kind !== 'quote') return fail(bad('kind', 'not_a_quote'));
  if (cur.status !== 'draft' && cur.status !== 'sent') return conflict('invalid_status');
  const lines = (await getLines(cdb, id)).map(lineJson);
  const v = await checkInput(cdb, company, {
    kind: 'invoice', clientId: cur.client_id, jobId: cur.job_id, issueDate: companyToday(company, now), notes: cur.notes, lines,
  });
  if (isFail(v)) return fail(v);
  const res = await insertDocument(cdb, v, actor, (invoiceId) => [
    {
      sql: `UPDATE documents SET status = CASE WHEN status IN ('draft', 'sent') THEN 'accepted' ELSE NULL END
       WHERE company_id = ?1 AND id = ?2`,
      params: [id],
    },
    auditStatement({
      ...actor, entity: 'document', entityId: id, action: 'convert', before: { status: cur.status }, after: { status: 'accepted', invoiceId },
    }),
  ]);
  if (!res.ok) return res;
  return getDocument(cdb, company, res.value, now);
}

// A draft (quote or invoice) that never went out can be deleted. It has no payments or deposits;
// its number is not used again. Sent ones are kept (void an invoice instead).
export async function deleteDraft(
  cdb: CompanyDb,
  company: CompanyRow,
  id: string,
  actor: Actor,
  now: Date = new Date(),
): Promise<Result<true>> {
  if (actor.actor !== 'user') return fail({ status: 403, error: 'person_only' });
  const cur = await getRow(cdb, id, companyToday(company, now));
  if (!cur) return notFound;
  if (cur.status !== 'draft') return conflict('not_draft');
  const lines = (await getLines(cdb, id)).map(lineJson);
  const before = auditView({
    kind: cur.kind, clientId: cur.client_id, jobId: cur.job_id, issueDate: cur.issue_date, dueDate: cur.due_date,
    notes: cur.notes, taxProvince: cur.tax_province, taxLabel: cur.tax_label, taxBp: cur.tax_bp,
    subtotalCents: cur.subtotal_cents, taxCents: cur.tax_cents, totalCents: cur.total_cents,
    lines, number: cur.number, status: cur.status,
  });
  try {
    await cdb.batch([
      // Guard: fails the batch if it stopped being a draft since it was read.
      {
        sql: `UPDATE documents SET status = CASE WHEN status = 'draft' THEN status ELSE NULL END WHERE company_id = ?1 AND id = ?2`,
        params: [id],
      },
      { sql: `DELETE FROM document_lines WHERE company_id = ?1 AND document_id = ?2`, params: [id] },
      { sql: `DELETE FROM documents WHERE company_id = ?1 AND id = ?2 AND status = 'draft'`, params: [id] },
      auditStatement({ ...actor, entity: 'document', entityId: id, action: 'delete', before }),
    ]);
  } catch (e) {
    if (isGuardError(e)) return conflict('not_draft');
    throw e;
  }
  return ok(true);
}

// Void is for invoices only, and only with no (non-removed) payments.
export async function voidInvoice(
  cdb: CompanyDb,
  company: CompanyRow,
  id: string,
  actor: Actor,
  now: Date = new Date(),
): Promise<Result<DocumentOut>> {
  const cur = await getRow(cdb, id, companyToday(company, now));
  if (!cur) return notFound;
  if (cur.kind !== 'invoice') return fail(bad('kind', 'not_an_invoice'));
  if (cur.status === 'void') return conflict('invalid_status');
  // A $0 invoice is paid on sending with no payment rows; it can still be voided.
  const zeroPaid = cur.status === 'paid' && cur.total_cents === 0 && cur.paid_cents === 0;
  if (!zeroPaid && (cur.paid_cents > 0 || cur.status === 'partial' || cur.status === 'paid')) return conflict('has_payments');
  try {
    await cdb.batch([
      {
        sql: `UPDATE documents SET status = CASE
             WHEN status = 'paid' AND total_cents <> 0 THEN NULL
             WHEN status IN ('draft', 'sent', 'paid') AND (SELECT COUNT(*) FROM payments
               WHERE company_id = ?1 AND document_id = ?2 AND removed_at IS NULL) = 0 THEN 'void'
             ELSE NULL END
         WHERE company_id = ?1 AND id = ?2`,
        params: [id],
      },
      auditStatement({ ...actor, entity: 'document', entityId: id, action: 'void', before: { status: cur.status }, after: { status: 'void' } }),
    ]);
  } catch (e) {
    if (isGuardError(e)) return conflict('has_payments');
    throw e;
  }
  return getDocument(cdb, company, id, now);
}

// ---- the public view (page and PDF) ----

export interface DocumentView {
  company: {
    name: string;
    gstNumber: string | null;
    addressLine1: string | null;
    addressLine2: string | null;
    city: string | null;
    province: string;
    postalCode: string | null;
    phone: string | null;
    email: string | null;
    paymentNote: string | null;
    hasLogo: boolean;
  };
  client: {
    name: string;
    addressLine1: string | null;
    addressLine2: string | null;
    city: string | null;
    province: string | null;
    postalCode: string | null;
  };
  kind: DocKind;
  number: string;
  status: DocStatus;
  displayStatus: DisplayStatus;
  issueDate: string;
  dueDate: string | null;
  taxLabel: string;
  taxBp: number;
  subtotalCents: number;
  taxCents: number;
  totalCents: number;
  paidCents: number;
  balanceCents: number;
  notes: string | null;
  lines: LineOut[];
  // Filled by the caller for the PDF only (PNG or JPEG bytes).
  logo?: { bytes: Uint8Array; type: 'image/png' | 'image/jpeg' } | null;
}

export async function documentView(
  cdb: CompanyDb,
  company: CompanyRow,
  id: string,
  now: Date = new Date(),
): Promise<DocumentView | null> {
  const res = await getDocument(cdb, company, id, now);
  if (!res.ok) return null;
  // A draft's PDF shows what it would be sent with now, never stale stored totals.
  const fresh = res.value.sendPreview?.totals;
  const d = fresh ? { ...res.value, ...fresh, balanceCents: fresh.totalCents - res.value.paidCents } : res.value;
  const client = await cdb.first<{
    name: string; address_line1: string | null; address_line2: string | null; city: string | null;
    province: string | null; postal_code: string | null;
  }>(`SELECT name, address_line1, address_line2, city, province, postal_code FROM contacts WHERE company_id = ?1 AND id = ?2`, d.clientId);
  return {
    company: {
      name: company.name,
      gstNumber: company.gst_registered === 1 ? company.gst_number : null,
      addressLine1: company.address_line1,
      addressLine2: company.address_line2,
      city: company.city,
      province: company.province,
      postalCode: company.postal_code,
      phone: company.phone,
      email: company.email,
      paymentNote: company.payment_note,
      hasLogo: company.logo_key !== null,
    },
    client: {
      name: client?.name ?? d.clientName,
      addressLine1: client?.address_line1 ?? null,
      addressLine2: client?.address_line2 ?? null,
      city: client?.city ?? null,
      province: client?.province ?? null,
      postalCode: client?.postal_code ?? null,
    },
    kind: d.kind,
    number: d.number,
    status: d.status,
    displayStatus: d.displayStatus,
    issueDate: d.issueDate,
    dueDate: d.dueDate,
    taxLabel: d.taxLabel,
    taxBp: d.taxBp,
    subtotalCents: d.subtotalCents,
    taxCents: d.taxCents,
    totalCents: d.totalCents,
    paidCents: d.paidCents,
    balanceCents: d.balanceCents,
    notes: d.notes,
    lines: d.lines ?? [],
  };
}
