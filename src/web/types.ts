// API shapes the screens read (see src/worker/services/*.ts). Money is integer cents.
export interface Line {
  description: string;
  qtyHundredths: number;
  unitCents: number;
  lineCents: number;
}

export interface Payment {
  id: string;
  documentId: string;
  amountCents: number;
  paidDate: string;
  method: string;
  enteredBy: 'user' | 'ai';
  confirmedAt: string | null;
  removedAt: string | null;
  fromDeposit: boolean;
}

export interface Doc {
  id: string;
  kind: 'invoice' | 'quote';
  number: string;
  status: string;
  displayStatus: string;
  clientId: string;
  clientName: string;
  jobId: string | null;
  issueDate: string;
  dueDate: string | null;
  taxProvince: string;
  taxLabel: string;
  taxBp: number;
  subtotalCents: number;
  taxCents: number;
  totalCents: number;
  paidCents: number;
  balanceCents: number;
  notes: string | null;
  publicToken: string;
  enteredBy: 'user' | 'ai';
  confirmedAt: string | null;
  lines?: Line[];
  payments?: Payment[];
  /** Drafts: what sending would do now (the server's figures; see services/documents.ts). */
  sendPreview?: SendPreview;
  /** Open invoices: the client's deposits not yet applied to any invoice. */
  heldDeposits?: Deposit[];
}

export interface Totals {
  taxLabel: string;
  taxBp: number;
  subtotalCents: number;
  taxCents: number;
  totalCents: number;
}

export interface SendPreview {
  totals: Totals | null;
  changed: boolean;
  problem: { error: string; message: string | null } | null;
}

export interface Contact {
  id: string;
  name: string;
  type: 'client' | 'sub';
  email: string | null;
  phone: string | null;
  province: string | null;
  businessNumber?: string | null;
  addressLine1?: string | null;
  addressLine2?: string | null;
  city?: string | null;
  postalCode?: string | null;
}

export interface Job {
  id: string;
  name: string;
  clientId: string | null;
  province: string;
  status: 'quoted' | 'active' | 'done';
  /** All before tax (services/income.ts). */
  incomeCents?: number;
  taxCollectedCents?: number;
  costsCents?: number;
  profitCents: number;
  address?: string | null;
}

export interface Expense {
  id: string;
  jobId: string | null;
  paidToContactId: string | null;
  expenseDate: string;
  category: string;
  totalCents: number;
  taxPaidCents: number;
  itcCents: number;
  sellerName: string | null;
  sellerGstNumber: string | null;
  paidPersonally: boolean;
  hasReceipt: boolean;
  flags: ('needs_gst_number' | 'possible_duplicate')[];
  enteredBy: 'user' | 'ai';
  confirmedAt: string | null;
}

export interface Trip {
  id: string;
  jobId: string | null;
  tripDate: string;
  kmTenths: number;
  note: string | null;
  enteredBy: 'user' | 'ai';
  confirmedAt: string | null;
}

export interface Deposit {
  id: string;
  clientId: string;
  jobId: string | null;
  amountCents: number;
  receivedDate: string;
  method: string;
  appliedDocumentId: string | null;
  enteredBy: 'user' | 'ai';
  confirmedAt: string | null;
}

/** "1.5" -> 150 hundredths (quantities and km tenths are typed as text, never floats). */
export function parseDecimal(input: string, places: 1 | 2): number | null {
  const m = new RegExp(`^(\\d{1,7})(?:\\.(\\d{1,${places}}))?$`).exec(input.trim());
  if (!m) return null;
  const n = Number(m[1]) * 10 ** places + Number((m[2] ?? '').padEnd(places, '0'));
  return n > 0 ? n : null;
}

/** 150 hundredths -> "1.5"; 1234 tenths -> "123.4". */
export function formatDecimal(n: number, places: 1 | 2, group = true): string {
  const unit = 10 ** places;
  const frac = String(n % unit).padStart(places, '0').replace(/0+$/, '');
  const whole = Math.floor(n / unit);
  return `${group ? whole.toLocaleString('en-CA') : whole}${frac ? `.${frac}` : ''}`;
}

/** Cents as an editable dollar string: 12345 -> "123.45". */
export const centsToInput = (c: number) => `${Math.floor(c / 100)}.${String(c % 100).padStart(2, '0')}`;
