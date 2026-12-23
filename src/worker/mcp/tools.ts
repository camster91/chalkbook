// The MCP tool table. Each tool checks the shape of its input, turns dollar strings into cents,
// and calls one service function as the AI. It has no other way to reach the database: no SQL
// here, no business rules, no math. Person-only actions (confirm, void, remove, restore, delete,
// account, admin settings, connections) have no tool at all.
import type { Tool, ToolAnnotations } from '@modelcontextprotocol/server';
import { APP_NAME } from '../../shared/brand';
import { userCompanyId } from '../auth/session';
import { companyJson, loadCompany, type CompanyRow } from '../company';
import type { Env } from '../env';
import { getSetting } from '../settings';
import { contactJson, createContact, importContacts, listContacts } from '../services/contacts';
import { applyDeposit, createDeposit, listDeposits } from '../services/deposits';
import {
  convertQuote, createDocument, DISPLAY_STATUSES, getDocument, listDocuments, sendDocument, updateDocument,
  type DocumentOut,
} from '../services/documents';
import { createExpense, listExpenses, updateExpense } from '../services/expenses';
import { HISTORY_ENTITIES, recordHistory } from '../services/history';
import { createJob, jobJson, listJobs, updateJob } from '../services/jobs';
import { METHODS } from '../services/ledger';
import { getOverview } from '../services/overview';
import { addPayment } from '../services/payments';
import { cashflow, hstReport, listHstPeriods, subsReport } from '../services/reports';
import { search } from '../services/search';
import { createTrip, listTrips, tripsSummary } from '../services/trips';
import { ok, type Actor, type Failure, type Result } from '../services/types';
import { createUploadLink, UPLOAD_LINK_MINUTES } from '../services/upload-links';
import { PROVINCES } from '../tax/rates';
import { EXPENSE_CATEGORIES } from '../tax/itc';
import { companyDb, type CompanyDb } from '../tenant';
import { countWrite } from '../write-limit';
import { formatDollars, parseDecimal, parseDollarString, toAiShape } from './dollars';

export const FOOTER = `Calculated by ${APP_NAME}. Entries added by AI stay marked until confirmed in the app.`;

// What the access token carries (set on the consent page).
export interface ToolProps {
  userId: string;
  companyId: string;
}

export interface ToolCall {
  env: Env;
  props: ToolProps;
  // The origin links are built on when the app_url admin setting is not set.
  baseUrl: string;
}

export interface ToolResult {
  [key: string]: unknown;
  content: { type: 'text'; text: string }[];
  structuredContent?: Record<string, unknown>;
  isError?: boolean;
}

// ---- input shapes ----

type Kind =
  | 'text' | 'id' | 'date' | 'money' | 'qty' | 'km' | 'bool' | 'year' | 'lines'
  | { enum: readonly string[] };

interface Field {
  kind: Kind;
  desc: string;
  required?: boolean;
  // null is accepted (it clears the stored value).
  nullable?: boolean;
  max?: number;
}

type Args = Record<string, unknown>;

interface Ctx {
  cdb: CompanyDb;
  company: CompanyRow;
  actor: Actor;
  env: Env;
  baseUrl: string;
}

interface ToolDef {
  name: string;
  title: string;
  description: string;
  write: boolean;
  // Results report money, so they end with FOOTER.
  money: boolean;
  input: Record<string, Field>;
  run(ctx: Ctx, a: Args): Promise<Result<unknown>>;
  // A plainer sentence for a refusal, when the tool can say more than the error code.
  explain?(ctx: Ctx, a: Args, f: Failure): Promise<string | undefined>;
  // Service field names to the names this tool takes.
  fields?: Record<string, string>;
}

const DOLLARS_PATTERN = '^(\\d{1,10}|\\d{1,3}(,\\d{3}){1,3})(\\.\\d{1,2})?$';
const DATE = /^\d{4}-\d{2}-\d{2}$/;
const MAX_TEXT = 2000;
const MAX_CSV = 1_000_000;

class InputError extends Error {
  constructor(public code: 'invalid_input' | 'unknown_field' | 'bad_amount', public field?: string) {
    super(code);
  }
}

function checkObject(v: unknown, spec: Record<string, Field>, path: string): Args {
  if (typeof v !== 'object' || v === null || Array.isArray(v)) throw new InputError('invalid_input', path || undefined);
  const o = v as Args;
  for (const k of Object.keys(o)) if (!(k in spec)) throw new InputError('unknown_field', `${path}${k}`);
  const out: Args = {};
  for (const [k, f] of Object.entries(spec)) {
    const name = `${path}${k}`;
    const x = o[k];
    if (x === undefined) {
      if (f.required) throw new InputError('invalid_input', name);
      continue;
    }
    if (x === null) {
      if (!f.nullable) throw new InputError(f.kind === 'money' ? 'bad_amount' : 'invalid_input', name);
      out[k] = null;
      continue;
    }
    out[k] = checkValue(x, f, name);
  }
  return out;
}

const LINE: Record<string, Field> = {
  description: { kind: 'text', required: true, max: 500, desc: 'What the work or item is.' },
  quantity: { kind: 'qty', required: true, desc: 'How many, as a decimal string with up to two decimals, like "1" or "2.5".' },
  unitPrice: { kind: 'money', required: true, desc: 'Price for one, before tax, as a dollar string like "80.00".' },
};

function checkValue(x: unknown, f: Field, name: string): unknown {
  const kind = f.kind;
  const bad = () => new InputError('invalid_input', name);
  if (typeof kind === 'object') {
    if (typeof x !== 'string' || !kind.enum.includes(x)) throw bad();
    return x;
  }
  switch (kind) {
    case 'money':
      try {
        return parseDollarString(x as string);
      } catch {
        throw new InputError('bad_amount', name);
      }
    case 'qty':
    case 'km':
      try {
        return parseDecimal(x as string, kind === 'qty' ? 2 : 1);
      } catch {
        throw new InputError('bad_amount', name);
      }
    case 'bool':
      if (typeof x !== 'boolean') throw bad();
      return x;
    case 'text':
      if (typeof x !== 'string' || x.length > (f.max ?? MAX_TEXT)) throw bad();
      return x;
    case 'id':
      if (typeof x !== 'string' || x === '' || x.length > 100) throw bad();
      return x;
    case 'date':
      if (typeof x !== 'string' || !DATE.test(x)) throw bad();
      return x;
    case 'year':
      if (typeof x !== 'string' || !/^\d{4}$/.test(x)) throw bad();
      return x;
    case 'lines':
      if (!Array.isArray(x) || x.length === 0 || x.length > 200) throw bad();
      return x.map((l, i) => {
        const v = checkObject(l, LINE, `${name}[${i}].`);
        return { description: v.description, qtyHundredths: v.quantity, unitCents: v.unitPrice };
      });
  }
}

function jsonSchema(f: Field): Record<string, unknown> {
  const kind = f.kind;
  let s: Record<string, unknown>;
  if (typeof kind === 'object') s = { type: 'string', enum: [...kind.enum] };
  else {
    switch (kind) {
      case 'money': s = { type: 'string', pattern: DOLLARS_PATTERN }; break;
      case 'qty': s = { type: 'string', pattern: '^\\d{1,9}(\\.\\d{1,2})?$' }; break;
      case 'km': s = { type: 'string', pattern: '^\\d{1,9}(\\.\\d)?$' }; break;
      case 'bool': s = { type: 'boolean' }; break;
      case 'date': s = { type: 'string', pattern: '^\\d{4}-\\d{2}-\\d{2}$' }; break;
      case 'year': s = { type: 'string', pattern: '^\\d{4}$' }; break;
      case 'id': s = { type: 'string', minLength: 1, maxLength: 100 }; break;
      case 'text': s = { type: 'string', maxLength: f.max ?? MAX_TEXT }; break;
      case 'lines':
        s = { type: 'array', minItems: 1, maxItems: 200, items: objectSchema(LINE) };
        break;
    }
  }
  if (f.nullable) s.type = [s.type, 'null'];
  return { ...s, description: f.desc };
}

function objectSchema(spec: Record<string, Field>): Tool['inputSchema'] {
  const required = Object.entries(spec).filter(([, f]) => f.required).map(([k]) => k);
  return {
    type: 'object',
    properties: Object.fromEntries(Object.entries(spec).map(([k, f]) => [k, jsonSchema(f)])) as NonNullable<Tool['inputSchema']['properties']>,
    ...(required.length ? { required } : {}),
    additionalProperties: false,
  };
}

// ---- shared fields ----

const opt = (kind: Kind, desc: string, more: Partial<Field> = {}): Field => ({ kind, desc, ...more });
const req = (kind: Kind, desc: string, more: Partial<Field> = {}): Field => ({ kind, desc, required: true, ...more });

const PROVINCE = { enum: PROVINCES } as const;
const CONTACT_TYPE = { enum: ['client', 'sub'] } as const;
const JOB_STATUS = { enum: ['quoted', 'active', 'done'] } as const;
const METHOD = { enum: METHODS } as const;
const CATEGORY = { enum: EXPENSE_CATEGORIES } as const;

const EXPENSE_FIELDS = (create: boolean): Record<string, Field> => {
  const n = !create;
  const f = create ? req : opt;
  return {
    expenseDate: f('date', 'Date on the receipt, YYYY-MM-DD.'),
    category: f(CATEGORY, 'Expense category.'),
    amount: f('money', 'Total paid, as printed on the receipt, tax included. Dollar string like "56.50".'),
    taxPaid: opt('money', 'GST/HST shown on the receipt, as printed. Dollar string. Leave out if none is shown.'),
    sellerName: opt('text', 'Who was paid, as on the receipt (store or supplier name).', { max: 200, nullable: n }),
    sellerGstNumber: opt('text', "The seller's GST/HST number from the receipt, like 123456789RT0001.", { nullable: n }),
    jobId: opt('id', 'The job this was for, from list_jobs.', { nullable: n }),
    paidToContactId: opt('id', 'For a subcontractor payment: the subcontractor contact id (type sub).', { nullable: n }),
    paidPersonally: opt('bool', 'True when the owner paid with personal money.'),
  };
};

const CONTACT_FIELDS: Record<string, Field> = {
  name: req('text', 'Name of the client or subcontractor.', { max: 200 }),
  type: opt(CONTACT_TYPE, 'client (default) or sub (a subcontractor you pay).'),
  email: opt('text', 'Email address.', { max: 200 }),
  phone: opt('text', 'Phone number.', { max: 200 }),
  addressLine1: opt('text', 'Street address.', { max: 200 }),
  addressLine2: opt('text', 'Unit or second address line.', { max: 200 }),
  city: opt('text', 'City.', { max: 200 }),
  province: opt(PROVINCE, 'Province or territory code, like ON. Decides the tax on invoices with no job.'),
  postalCode: opt('text', 'Postal code.', { max: 200 }),
  country: opt('text', 'Two-letter country code. Only CA is supported.'),
  businessNumber: opt('text', 'Canadian business number (9 digits, or 15 with the program account). Never a social insurance number.'),
};

const DOC_FIELDS = (create: boolean): Record<string, Field> => ({
  ...(create
    ? { kind: req({ enum: ['quote', 'invoice'] }, 'quote or invoice.') }
    : { documentId: req('id', 'The quote or invoice to change.') }),
  clientId: (create ? req : opt)('id', 'The client, from list_contacts or create_contact.'),
  jobId: opt('id', 'The job, from list_jobs. Its province decides the tax.', { nullable: !create }),
  issueDate: (create ? req : opt)('date', 'Issue date, YYYY-MM-DD.'),
  dueDate: opt('date', 'Due date, YYYY-MM-DD. Invoices default to 30 days after the issue date.', { nullable: true }),
  notes: opt('text', 'Notes shown on the document.', { nullable: true }),
  lines: (create ? req : opt)('lines', `The lines: description, quantity and unit price before tax. ${APP_NAME} adds the tax and totals.`),
});

// ---- outputs ----

// A document as the AI sees it: the client's link instead of the raw token (drafts have none).
function docOut(d: DocumentOut, baseUrl: string) {
  const { publicToken, ...rest } = d;
  return { ...rest, clientLink: d.status === 'draft' ? null : `${baseUrl}/d/${publicToken}` };
}

async function linkBase(env: Env, fallback: string): Promise<string> {
  return (await getSetting(env.DB, 'app_url')) || fallback;
}

const map = <T, U>(r: Result<T>, f: (v: T) => U): Result<U> => (r.ok ? ok(f(r.value)) : r);

const READ = { readOnlyHint: true, destructiveHint: false, openWorldHint: false } as const;
const WRITE = { readOnlyHint: false, destructiveHint: false, idempotentHint: false, openWorldHint: false } as const;

// ---- the tools ----

const DEFS: ToolDef[] = [
  {
    name: 'get_company',
    title: 'Get business details',
    description: 'The business: name, province, GST/HST registration and filing frequency, address and invoice numbering.',
    write: false,
    money: false,
    input: {},
    run: async (c) => ok(companyJson(c.company)),
  },
  {
    name: 'list_contacts',
    title: 'List clients and subcontractors',
    description: 'All clients and subcontractors with their ids. Use an id from here for documents, jobs, deposits and expenses.',
    write: false,
    money: false,
    input: { type: opt(CONTACT_TYPE, 'Only clients or only subcontractors.') },
    run: async (c, a) => ok((await listContacts(c.cdb, { type: a.type as string | undefined })).map(contactJson)),
  },
  {
    name: 'create_contact',
    title: 'Add a client or subcontractor',
    description: 'Adds a client (someone you invoice) or a subcontractor (someone you pay). Only Canadian contacts. Never send a social insurance number.',
    write: true,
    money: false,
    input: CONTACT_FIELDS,
    run: async (c, a) => map(await createContact(c.cdb, c.company, a, c.actor), contactJson),
  },
  {
    name: 'import_contacts',
    title: 'Import contacts from CSV',
    description: 'Adds many contacts from CSV text with a header row. Columns: name (required), email, phone, address_line1, address_line2, city, province, postal_code, type. Names already there are skipped.',
    write: true,
    money: false,
    input: { csv: req('text', 'The CSV text, header row first.', { max: MAX_CSV }) },
    run: async (c, a) => importContacts(c.cdb, c.company, a.csv as string, c.actor),
  },
  {
    name: 'list_jobs',
    title: 'List jobs',
    description: 'All jobs with client, province, status and profit so far (payments in minus expenses).',
    write: false,
    money: true,
    input: {},
    run: async (c) => ok((await listJobs(c.cdb, c.company)).map(jobJson)),
  },
  {
    name: 'create_job',
    title: 'Add a job',
    description: 'Adds a job for a client. The job province decides the tax on its quotes and invoices; it defaults to the business province.',
    write: true,
    money: true,
    input: {
      name: req('text', 'Job name, like "Smith deck".', { max: 200 }),
      clientId: req('id', 'The client, from list_contacts.'),
      address: opt('text', 'Where the work is.', { max: 200 }),
      province: opt(PROVINCE, 'Province of the work site, like NS.'),
      status: opt(JOB_STATUS, 'quoted (default), active or done.'),
    },
    run: async (c, a) => map(await createJob(c.cdb, c.company, a, c.actor), jobJson),
  },
  {
    name: 'update_job',
    title: 'Change a job',
    description: 'Changes a job name, client, address, province or status. Send only the fields to change.',
    write: true,
    money: true,
    input: {
      jobId: req('id', 'The job, from list_jobs.'),
      name: opt('text', 'Job name.', { max: 200 }),
      clientId: opt('id', 'The client.'),
      address: opt('text', 'Where the work is.', { max: 200, nullable: true }),
      province: opt(PROVINCE, 'Province of the work site.'),
      status: opt(JOB_STATUS, 'quoted, active or done.'),
    },
    run: async (c, { jobId, ...rest }) => map(await updateJob(c.cdb, c.company, jobId as string, rest, c.actor), jobJson),
  },
  {
    name: 'list_documents',
    title: 'List quotes and invoices',
    description: 'Quotes and invoices, newest first, with totals, amount paid, balance and status (Draft, Pending, Part paid, Overdue, Paid, Void, Sent, Accepted, Declined).',
    write: false,
    money: true,
    input: {
      kind: opt({ enum: ['quote', 'invoice'] }, 'Only quotes or only invoices.'),
      jobId: opt('id', 'Only this job.'),
      displayStatus: opt({ enum: DISPLAY_STATUSES }, 'Only this status.'),
      query: opt('text', 'Text in the number, client name or notes.', { max: 200 }),
    },
    run: async (c, a) =>
      map(
        await listDocuments(c.cdb, c.company, {
          kind: a.kind as string | undefined, jobId: a.jobId as string | undefined,
          displayStatus: a.displayStatus as string | undefined, q: a.query as string | undefined,
        }),
        (ds) => ds.map((d) => docOut(d, c.baseUrl)),
      ),
  },
  {
    name: 'get_document',
    title: 'Get a quote or invoice',
    description: 'One quote or invoice with its lines, tax, total, payments and balance.',
    write: false,
    money: true,
    input: { documentId: req('id', 'The quote or invoice id.') },
    run: async (c, a) => map(await getDocument(c.cdb, c.company, a.documentId as string), (d) => docOut(d, c.baseUrl)),
  },
  {
    name: 'create_document',
    title: 'Create a quote or invoice',
    description: `Creates a draft quote or invoice. Give lines with description, quantity and unit price before tax. Never send tax, a tax rate or totals: ${APP_NAME} works them out from the job or client province and returns them.`,
    write: true,
    money: true,
    input: DOC_FIELDS(true),
    fields: { lines: 'lines' },
    run: async (c, a) => map(await createDocument(c.cdb, c.company, a, c.actor), (d) => docOut(d, c.baseUrl)),
  },
  {
    name: 'update_document',
    title: 'Change a draft quote or invoice',
    description: 'Changes a draft invoice, or a quote that is not yet accepted or declined. Sending lines replaces all lines. Tax and totals are worked out again.',
    write: true,
    money: true,
    input: DOC_FIELDS(false),
    run: async (c, { documentId, ...rest }) =>
      map(await updateDocument(c.cdb, c.company, documentId as string, rest, c.actor), (d) => docOut(d, c.baseUrl)),
  },
  {
    name: 'send_document',
    title: 'Mark a quote or invoice as sent',
    description: 'Marks a draft as sent and locks an invoice. It does not email anyone: give the user the clientLink from the result to share.',
    write: true,
    money: true,
    input: { documentId: req('id', 'The draft quote or invoice.') },
    run: async (c, a) => map(await sendDocument(c.cdb, c.company, a.documentId as string, c.actor), (d) => docOut(d, c.baseUrl)),
  },
  {
    name: 'convert_quote',
    title: 'Turn a quote into an invoice',
    description: 'Makes a new draft invoice dated today from a draft or sent quote, and marks the quote accepted.',
    write: true,
    money: true,
    input: { quoteId: req('id', 'The quote.') },
    run: async (c, a) => map(await convertQuote(c.cdb, c.company, a.quoteId as string, c.actor), (d) => docOut(d, c.baseUrl)),
  },
  {
    name: 'record_payment',
    title: 'Record a payment on an invoice',
    description: 'Records money received on a sent invoice. It cannot be more than the balance still owed.',
    write: true,
    money: true,
    input: {
      invoiceId: req('id', 'The sent invoice.'),
      amount: req('money', 'Amount received, as a dollar string like "56.50".'),
      paidDate: req('date', 'Date received, YYYY-MM-DD.'),
      method: req(METHOD, 'etransfer, cash, cheque or card.'),
    },
    fields: { amountCents: 'amount' },
    run: async (c, a) =>
      addPayment(c.cdb, c.company, a.invoiceId as string, { amountCents: a.amount, paidDate: a.paidDate, method: a.method }, c.actor),
    explain: async (c, a, f) => {
      if (f.error !== 'over_balance') return undefined;
      const d = await getDocument(c.cdb, c.company, a.invoiceId as string);
      return d.ok ? `payment is more than the $${formatDollars(d.value.balanceCents)} still owed` : undefined;
    },
  },
  {
    name: 'list_expenses',
    title: 'List expenses',
    description: 'Expenses, newest first, with tax paid, tax claimed back (itc), receipt status and flags (needs_gst_number, possible_duplicate).',
    write: false,
    money: true,
    input: {
      from: opt('date', 'From this date, YYYY-MM-DD.'),
      to: opt('date', 'Up to this date, YYYY-MM-DD.'),
      jobId: opt('id', 'Only this job.'),
      category: opt(CATEGORY, 'Only this category.'),
    },
    run: async (c, a) => listExpenses(c.cdb, c.company, a as Record<string, string | undefined>),
  },
  {
    name: 'create_expense',
    title: 'Add an expense',
    description: `Adds a receipt or bill. Give the amount and tax as printed. ${APP_NAME} works out the tax claimed back. If it answers possible_duplicate, ask the user, then send again with confirmDuplicate: true only if it is really a second purchase. Use get_receipt_upload_link to add the photo.`,
    write: true,
    money: true,
    input: {
      ...EXPENSE_FIELDS(true),
      confirmDuplicate: opt('bool', 'True only after the user says a possible duplicate is really a separate purchase.'),
    },
    fields: { totalCents: 'amount', taxPaidCents: 'taxPaid' },
    run: async (c, { amount, taxPaid, ...rest }) =>
      createExpense(c.cdb, c.company, { ...rest, totalCents: amount, taxPaidCents: taxPaid }, c.actor),
  },
  {
    name: 'update_expense',
    title: 'Change an expense',
    description: 'Changes an expense. Send only the fields to change.',
    write: true,
    money: true,
    input: { expenseId: req('id', 'The expense.'), ...EXPENSE_FIELDS(false) },
    fields: { totalCents: 'amount', taxPaidCents: 'taxPaid' },
    run: async (c, { expenseId, amount, taxPaid, ...rest }) => {
      const body: Args = { ...rest };
      if (amount !== undefined) body.totalCents = amount;
      if (taxPaid !== undefined) body.taxPaidCents = taxPaid;
      return updateExpense(c.cdb, c.company, expenseId as string, body, c.actor);
    },
  },
  {
    name: 'get_receipt_upload_link',
    title: 'Get a link to upload a receipt photo',
    description: `Makes a one-time link where the user can upload the photo of an expense receipt from their phone, without signing in. Works once, for ${UPLOAD_LINK_MINUTES} minutes. Give the link to the user.`,
    write: true,
    money: false,
    input: { expenseId: req('id', 'The expense the photo belongs to.') },
    run: async (c, a) => {
      const res = await createUploadLink(c.cdb, c.company, a.expenseId as string, c.actor);
      if (!res.ok) return res;
      const base = await linkBase(c.env, c.baseUrl);
      return ok({ url: `${base}/u/${res.value.token}`, expiresAt: res.value.expiresAt });
    },
  },
  {
    name: 'list_trips',
    title: 'List trips',
    description: 'Business driving trips, newest first, in km.',
    write: false,
    money: false,
    input: {
      from: opt('date', 'From this date, YYYY-MM-DD.'),
      to: opt('date', 'Up to this date, YYYY-MM-DD.'),
      jobId: opt('id', 'Only this job.'),
    },
    run: async (c, a) => listTrips(c.cdb, c.company, a as Record<string, string | undefined>),
  },
  {
    name: 'create_trip',
    title: 'Log a trip',
    description: `Logs business driving. ${APP_NAME} works out its value at the CRA per-km rate (see get_mileage_summary).`,
    write: true,
    money: false,
    input: {
      tripDate: req('date', 'Date of the trip, YYYY-MM-DD.'),
      km: req('km', 'Distance in km, as a decimal string with up to one decimal, like "12.5".'),
      jobId: opt('id', 'The job, from list_jobs.'),
      note: opt('text', 'Where and why.', { max: 500 }),
    },
    fields: { kmTenths: 'km' },
    run: async (c, { km, ...rest }) => createTrip(c.cdb, c.company, { ...rest, kmTenths: km }, c.actor),
  },
  {
    name: 'list_deposits',
    title: 'List deposits',
    description: 'Deposits received before an invoice, and whether each has been applied to an invoice.',
    write: false,
    money: true,
    input: {},
    run: async (c) => ok(await listDeposits(c.cdb)),
  },
  {
    name: 'create_deposit',
    title: 'Record a deposit',
    description: 'Records money a client paid before there is an invoice. It carries no tax until it is applied to an invoice with apply_deposit.',
    write: true,
    money: true,
    input: {
      clientId: req('id', 'The client.'),
      jobId: opt('id', 'The job, if any.'),
      amount: req('money', 'Amount received, as a dollar string.'),
      receivedDate: req('date', 'Date received, YYYY-MM-DD.'),
      method: req(METHOD, 'etransfer, cash, cheque or card.'),
    },
    fields: { amountCents: 'amount' },
    run: async (c, { amount, ...rest }) => createDeposit(c.cdb, c.company, { ...rest, amountCents: amount }, c.actor),
  },
  {
    name: 'apply_deposit',
    title: 'Apply a deposit to an invoice',
    description: "Turns a deposit into a payment on a sent invoice for the same client. The whole deposit must fit in the invoice's balance.",
    write: true,
    money: true,
    input: { depositId: req('id', 'The deposit.'), invoiceId: req('id', 'The sent invoice.') },
    fields: { documentId: 'invoiceId' },
    run: async (c, a) => applyDeposit(c.cdb, c.company, a.depositId as string, { documentId: a.invoiceId }, c.actor),
  },
  {
    name: 'get_overview',
    title: 'Get the overview',
    description: 'Owed to you, overdue, deposits held, income and expenses for the last 1, 3 or 6 months, GST/HST to set aside, and how many AI entries are not yet confirmed.',
    write: false,
    money: true,
    input: { range: opt({ enum: ['1', '3', '6'] }, 'Months to count: "1" (default), "3" or "6".') },
    run: async (c, a) => getOverview(c.cdb, c.company, { range: a.range as string | undefined }),
  },
  {
    name: 'get_cashflow',
    title: 'Get cash flow by month',
    description: 'Money in (payments) and out (expenses) for each of the last 3, 6 or 12 months, oldest first.',
    write: false,
    money: true,
    input: { months: opt({ enum: ['3', '6', '12'] }, 'How many months: "3", "6" (default) or "12".') },
    run: async (c, a) => cashflow(c.cdb, c.company, { months: a.months as string | undefined }),
  },
  {
    name: 'search',
    title: 'Search',
    description: 'Finds clients by name, quotes and invoices by number, jobs by name and expenses by seller.',
    write: false,
    money: true,
    input: { query: req('text', 'At least 2 characters.', { max: 60 }) },
    fields: { q: 'query' },
    run: async (c, a) => search(c.cdb, c.company, { q: a.query as string }),
  },
  {
    name: 'get_hst_summary',
    title: 'Get the GST/HST summary',
    description: 'GST/HST for a period: sales, tax collected, tax claimed back (itc), net owing, and how many AI entries are not yet confirmed.',
    write: false,
    money: true,
    input: { from: req('date', 'First day, YYYY-MM-DD.'), to: req('date', 'Last day, YYYY-MM-DD.') },
    run: async (c, a) => hstReport(c.cdb, c.company, { from: a.from as string, to: a.to as string }),
  },
  {
    name: 'get_hst_periods',
    title: 'List GST/HST filing periods',
    description: "The business's GST/HST filing periods with due dates, newest first. Use one with get_hst_summary.",
    write: false,
    money: false,
    input: {},
    run: async (c) => ok(await listHstPeriods(c.cdb, c.company)),
  },
  {
    name: 'get_sub_totals',
    title: 'Get subcontractor totals',
    description: 'What was paid to each subcontractor in a calendar year, for T5018 slips.',
    write: false,
    money: true,
    input: { year: req('year', 'Calendar year, like "2026".') },
    run: async (c, a) => subsReport(c.cdb, c.company, { year: a.year as string }),
  },
  {
    name: 'get_mileage_summary',
    title: 'Get the mileage summary',
    description: 'Total business km in a calendar year and their value at the CRA per-km rates.',
    write: false,
    money: true,
    input: { year: req('year', 'Calendar year, like "2026".') },
    run: async (c, a) => tripsSummary(c.cdb, c.company, { year: a.year as string }),
  },
  {
    name: 'get_history',
    title: 'Get the change history of a record',
    description: 'Every change to one record, newest first: who made it (user or ai), when, and the values before and after.',
    write: false,
    money: true,
    input: {
      entity: req({ enum: HISTORY_ENTITIES }, 'The kind of record.'),
      recordId: req('id', 'The record id.'),
    },
    fields: { id: 'recordId' },
    run: async (c, a) => recordHistory(c.cdb, { entity: a.entity as string, id: a.recordId as string }),
  },
];

const BY_NAME = new Map(DEFS.map((d) => [d.name, d]));

// The list as tools/list shows it.
export const TOOLS: (Tool & { title: string; description: string; annotations: ToolAnnotations })[] = DEFS.map((d) => ({
  name: d.name,
  title: d.title,
  description: d.description,
  inputSchema: objectSchema(d.input),
  annotations: { title: d.title, ...(d.write ? WRITE : READ) },
}));

// ---- errors ----

const SENTENCES: Record<string, string> = {
  not_found: 'no such record in this business. Look the id up with a list or search tool',
  unknown_field: `that field is not accepted. Never send tax, tax rates, totals or cents: ${APP_NAME} works them out`,
  bad_amount: 'money must be a dollar string like "56.50" (no $ sign, no number, no cents); quantities and km a decimal string like "1.5"',
  invalid_input: 'missing or not valid',
  invalid: 'not valid, or not a record of this business',
  unknown_tool: 'there is no tool with that name',
  unauthorized: 'this connection no longer works. Ask the user to connect the app again',
  slow_down: 'too many changes for this business this hour. Wait and try again later',
  foreign_client_unsupported: 'clients outside Canada are not supported yet',
  sin_not_accepted: 'a social insurance number is never accepted',
  possible_duplicate: 'an expense with the same seller, date and amount already exists. Ask the user; send again with confirmDuplicate: true only if it is really a second purchase',
  over_balance: 'the amount is more than the balance still owed',
  invalid_status: 'the record is not in a state that allows this (an invoice must be sent before it takes payments; only drafts can be sent)',
  locked: 'this document can no longer be changed. A sent invoice is locked; the user can void it in the app',
  wrong_client: 'the invoice is for a different client than the deposit',
  applied: 'this deposit has already been applied',
  removed: 'this record was removed in the app',
  in_use: 'the record is in use by other records',
  not_a_quote: 'this is not a quote',
  before_issue_date: 'the due date is before the issue date',
  before_from: 'the end date is before the start date',
  no_rate: 'there is no GST/HST rate for that date',
  too_large: 'the amounts or the file are too large',
  too_many_rows: 'too many rows; import at most 500 at a time',
  missing_column: 'the CSV needs a header row with a name column',
  number_taken: 'could not take a document number; try again',
};

function failResult(error: string, field: string | undefined, sentence: string, extra: Record<string, unknown> = {}): ToolResult {
  const where = field && (error === 'invalid_input' || error === 'invalid' || error === 'unknown_field' || error === 'bad_amount')
    ? `${field}: `
    : '';
  const message = `${where}${sentence}`;
  return {
    content: [{ type: 'text', text: `${error}: ${message}` }],
    structuredContent: { error, ...(field ? { field } : {}), ...extra, message },
    isError: true,
  };
}

function serviceFail(def: ToolDef, f: Failure, sentence?: string): ToolResult {
  if ('chargeFrom' in f) return failResult(f.error, undefined, f.message, { chargeFrom: f.chargeFrom, registerBy: f.registerBy });
  const raw = 'field' in f ? f.field : undefined;
  const field = raw ? (def.fields?.[raw] ?? raw) : undefined;
  const extra = 'existingId' in f && f.existingId ? { existingId: f.existingId } : {};
  const own = 'message' in f && f.message ? f.message : undefined;
  return failResult(f.error, field, sentence ?? own ?? SENTENCES[f.error] ?? 'the request was refused', extra);
}

// ---- the call ----

function success(def: ToolDef, value: unknown): ToolResult {
  const text = JSON.stringify(toAiShape(value));
  return { content: [{ type: 'text', text: def.money ? `${text}\n${FOOTER}` : text }] };
}

export async function callTool(call: ToolCall, name: string, args: unknown): Promise<ToolResult> {
  const def = BY_NAME.get(name);
  if (!def) return failResult('unknown_tool', undefined, SENTENCES.unknown_tool);

  // The token's user must still exist and still belong to the token's company.
  const { userId, companyId } = call.props ?? ({} as ToolProps);
  if (typeof userId !== 'string' || typeof companyId !== 'string' || (await userCompanyId(call.env.DB, userId)) !== companyId) {
    return failResult('unauthorized', undefined, SENTENCES.unauthorized);
  }
  const company = await loadCompany(call.env.DB, companyId);
  if (!company) return failResult('unauthorized', undefined, SENTENCES.unauthorized);

  let input: Args;
  try {
    input = checkObject(args ?? {}, def.input, '');
  } catch (e) {
    if (!(e instanceof InputError)) throw e;
    return failResult(e.code, e.field, SENTENCES[e.code]);
  }

  // Writes count toward the same per-company hourly limit as the API.
  if (def.write && (await countWrite(call.env.DB, companyId)) !== null) {
    return failResult('slow_down', undefined, SENTENCES.slow_down);
  }

  const ctx: Ctx = {
    cdb: companyDb(call.env.DB, companyId),
    company,
    actor: { actor: 'ai', userId },
    env: call.env,
    baseUrl: call.baseUrl,
  };
  const res = await def.run(ctx, input);
  if (res.ok) return success(def, res.value);
  return serviceFail(def, res.fail, await def.explain?.(ctx, input, res.fail));
}
