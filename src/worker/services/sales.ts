// Sales for the small supplier check, and the refusal of an invoice that an unregistered company
// may not issue without charging GST/HST.
import type { CompanyRow } from '../company';
import { COUNTED_INVOICE } from '../tax/summary';
import { smallSupplierCheck, type SmallSupplier } from '../tax/threshold';
import type { CompanyDb } from '../tenant';
import { companyToday } from './ledger';
import type { MustRegister } from './types';

// Subtotals of invoices sent, partial or paid, by issue date.
export async function countedSales(cdb: CompanyDb): Promise<{ date: string; cents: number }[]> {
  const rows = await cdb.all<{ issue_date: string; subtotal_cents: number }>(
    `SELECT issue_date, subtotal_cents FROM documents WHERE company_id = ?1 AND ${COUNTED_INVOICE}`,
  );
  return rows.map((r) => ({ date: r.issue_date, cents: r.subtotal_cents }));
}

// The small supplier figure as of today, for a company that is not registered; null otherwise.
export async function smallSupplierFor(cdb: CompanyDb, company: CompanyRow, now: Date = new Date()): Promise<SmallSupplier | null> {
  if (company.gst_registered === 1) return null;
  return smallSupplierCheck(await countedSales(cdb), companyToday(company, now));
}

// For an unregistered company creating or sending an invoice: the check runs over the counted
// sales plus this invoice, as of the later of today and its issue date. Refused when the invoice
// is dated on or after the first date GST/HST must be charged.
export async function mustRegisterProblem(
  cdb: CompanyDb,
  company: CompanyRow,
  invoice: { kind: 'quote' | 'invoice'; issueDate: string; subtotalCents: number },
  now: Date = new Date(),
): Promise<MustRegister | null> {
  if (company.gst_registered === 1 || invoice.kind !== 'invoice') return null;
  const today = companyToday(company, now);
  const asOf = invoice.issueDate > today ? invoice.issueDate : today;
  const sales = await countedSales(cdb);
  sales.push({ date: invoice.issueDate, cents: invoice.subtotalCents });
  const r = smallSupplierCheck(sales, asOf);
  if (r.chargeFrom === null || r.registerBy === null || invoice.issueDate < r.chargeFrom) return null;
  return {
    status: 422,
    error: 'must_register_gst',
    chargeFrom: r.chargeFrom,
    registerBy: r.registerBy,
    message:
      `Your sales have passed the $30,000 small supplier limit. You must charge GST/HST from ${r.chargeFrom} ` +
      `and register by ${r.registerBy}. Register for GST/HST, then turn it on in Company settings.`,
  };
}
