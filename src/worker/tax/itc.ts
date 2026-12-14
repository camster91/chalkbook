// Tax claimed back (input tax credit) per expense, and receipt checks.
import { assertCount } from './calc';

export const EXPENSE_CATEGORIES = [
  'materials',
  'tools',
  'fuel',
  'vehicle',
  'subcontractors',
  'insurance',
  'office',
  'software',
  'advertising',
  'rent',
  'professional_fees',
  'meals',
  'other',
] as const;

export type ExpenseCategory = (typeof EXPENSE_CATEGORIES)[number];

export function isExpenseCategory(v: unknown): v is ExpenseCategory {
  return typeof v === 'string' && (EXPENSE_CATEGORIES as readonly string[]).includes(v);
}

/** Claimable tax on an expense: 0 if not registered, half (rounded half up) for meals, else the full tax paid. */
export function itcCents(e: { taxPaidCents: number; category: ExpenseCategory }, gstRegistered: boolean): number {
  assertCount(e.taxPaidCents, 'taxPaidCents');
  if (!gstRegistered) return 0;
  if (e.category === 'meals') return Math.floor((e.taxPaidCents + 1) / 2);
  return e.taxPaidCents;
}

/** Receipts of $100 or more with tax need the seller's GST/HST number to support the claim. */
export function receiptFlags(e: {
  totalCents: number;
  taxPaidCents: number;
  sellerGstNumber: string | null;
}): 'needs_gst_number'[] {
  assertCount(e.totalCents, 'totalCents');
  assertCount(e.taxPaidCents, 'taxPaidCents');
  const hasNumber = typeof e.sellerGstNumber === 'string' && e.sellerGstNumber.trim() !== '';
  return e.totalCents >= 10000 && e.taxPaidCents > 0 && !hasNumber ? ['needs_gst_number'] : [];
}
