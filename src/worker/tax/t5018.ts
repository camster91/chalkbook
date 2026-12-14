// Yearly totals per subcontractor, for T5018 slips. A slip is needed when the year's payments to
// one subcontractor, before GST/HST, are more than $500. The slip's amount (box 22) includes
// GST/HST, so both totals are given. Sources: docs/tax-rules.md.
import type { CompanyDb } from '../tenant';

export const T5018_THRESHOLD_CENTS = 50_000;

export interface SubTotal {
  contactId: string;
  name: string;
  totalCents: number;
  totalExTaxCents: number;
  needsSlip: boolean;
}

// Non-removed expenses paid to a contact, in the calendar year, sorted by name.
export async function subTotals(cdb: CompanyDb, year: number): Promise<SubTotal[]> {
  const rows = await cdb.all<{ contact_id: string; name: string; total: number; ex_tax: number }>(
    `SELECT e.paid_to_contact_id AS contact_id, c.name AS name, SUM(e.total_cents) AS total,
       SUM(e.total_cents - e.tax_paid_cents) AS ex_tax
     FROM expenses e JOIN contacts c ON c.id = e.paid_to_contact_id AND c.company_id = ?1
     WHERE e.company_id = ?1 AND e.removed_at IS NULL AND e.paid_to_contact_id IS NOT NULL
       AND e.expense_date >= ?2 AND e.expense_date <= ?3
     GROUP BY e.paid_to_contact_id, c.name
     ORDER BY LOWER(c.name), c.name, e.paid_to_contact_id`,
    `${year}-01-01`,
    `${year}-12-31`,
  );
  return rows.map((r) => ({
    contactId: r.contact_id,
    name: r.name,
    totalCents: r.total,
    totalExTaxCents: r.ex_tax,
    needsSlip: r.ex_tax > T5018_THRESHOLD_CENTS,
  }));
}
