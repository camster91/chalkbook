// The sample business that app reviewers see. Made once, the first time a reviewer link is made
// or used, and only for the reviewer account: it never reads or writes any other company.
// All names are made up.
import { createCompany, loadCompany } from '../company';
import type { Env } from '../env';
import { createContact } from '../services/contacts';
import { createDocument, sendDocument, convertQuote } from '../services/documents';
import { createExpense } from '../services/expenses';
import { createJob } from '../services/jobs';
import { addPayment } from '../services/payments';
import { createTrip } from '../services/trips';
import type { Actor, Result } from '../services/types';
import { companyDb } from '../tenant';

export const SAMPLE_NAME = 'Maple Lane Renovations (sample)';
// Raise this when the sample's contents change: the next link made or used rebuilds it.
export const SAMPLE_VERSION = '2';
// A made-up GST/HST number in the right shape, so the sample can charge HST.
const SAMPLE_GST_NUMBER = '123456789RT0001';

function must<T>(r: Result<T>, what: string): T {
  if (!r.ok) throw new Error(`sample ${what}: ${JSON.stringify(r.fail)}`);
  return r.value;
}

// YYYY-MM-DD, `n` days before today.
const daysAgo = (n: number, now: Date) => new Date(now.getTime() - n * 86_400_000).toISOString().slice(0, 10);

// Gives the reviewer user a filled sample business if it has none yet. Returns true when it made one.
export async function ensureSampleBusiness(env: Env, userId: string, now = new Date()): Promise<boolean> {
  const user = await env.DB.prepare(`SELECT company_id FROM users WHERE id = ?1`).bind(userId).first<{ company_id: string | null }>();
  if (!user || user.company_id) return false;
  const made = await createCompany(env.DB, { id: userId, companyId: null }, {
    name: SAMPLE_NAME,
    province: 'ON',
    gstRegistered: true,
    gstRegisteredFrom: daysAgo(400, now),
    gstNumber: SAMPLE_GST_NUMBER,
    hstFiling: 'quarterly',
    booksStart: daysAgo(120, now),
    city: 'Barrie',
    email: 'hello@example.com',
  });
  if (made === 'exists' || 'status' in made) return false;
  const company = (await loadCompany(env.DB, made.id))!;
  const cdb = companyDb(env.DB, made.id);
  const me: Actor = { actor: 'user', userId };

  const sam = must(await createContact(cdb, company, { type: 'client', name: 'Sam Lee', email: 'sam@example.com', phone: '705-555-0142', city: 'Barrie' }, me), 'client');
  const priya = must(await createContact(cdb, company, { type: 'client', name: 'Priya Patel', email: 'priya@example.com', city: 'Orillia' }, me), 'client');
  const dunn = must(await createContact(cdb, company, { type: 'client', name: 'Dunn Property Management', email: 'office@example.com' }, me), 'client');
  const rivera = must(await createContact(cdb, company, { type: 'sub', name: 'Rivera Electric', email: 'rivera@example.com' }, me), 'sub');

  const bath = must(await createJob(cdb, company, { name: 'Basement bathroom', clientId: sam.id }, me), 'job');
  const deck = must(await createJob(cdb, company, { name: 'Back deck repair', clientId: priya.id }, me), 'job');

  const line = (description: string, qty: number, unitCents: number) => ({ description, qtyHundredths: qty * 100, unitCents });

  // Paid invoice: $1,260 + 13% HST = $1,423.80.
  const paid = must(await createDocument(cdb, company, {
    kind: 'invoice', clientId: sam.id, jobId: bath.id, issueDate: daysAgo(40, now),
    lines: [line('Framing and drywall', 12, 6500), line('Materials', 1, 48000)],
  }, me), 'invoice');
  must(await sendDocument(cdb, company, paid.id, me), 'send');
  must(await addPayment(cdb, company, paid.id, { amountCents: 142380, paidDate: daysAgo(30, now), method: 'etransfer' }, me), 'payment');

  // Sent, still owed.
  const owed = must(await createDocument(cdb, company, {
    kind: 'invoice', clientId: dunn.id, issueDate: daysAgo(12, now),
    lines: [line('Unit 4 repairs: doors and trim', 6, 6500)],
  }, me), 'invoice');
  must(await sendDocument(cdb, company, owed.id, me), 'send');

  // A sent quote, and a draft invoice made from an accepted quote.
  const quote = must(await createDocument(cdb, company, {
    kind: 'quote', clientId: priya.id, jobId: deck.id, issueDate: daysAgo(8, now),
    lines: [line('Replace deck boards', 1, 180000), line('Railing repair', 1, 45000)],
  }, me), 'quote');
  must(await sendDocument(cdb, company, quote.id, me), 'send quote');
  must(await createDocument(cdb, company, {
    kind: 'quote', clientId: sam.id, jobId: bath.id, issueDate: daysAgo(5, now),
    lines: [line('Tile shower walls', 1, 95000)],
  }, me), 'quote');
  const accepted = must(await createDocument(cdb, company, {
    kind: 'quote', clientId: dunn.id, issueDate: daysAgo(3, now),
    lines: [line('Unit 7 paint touch-ups', 4, 6500)],
  }, me), 'quote');
  must(await convertQuote(cdb, company, accepted.id, me), 'convert');

  must(await createExpense(cdb, company, { expenseDate: daysAgo(35, now), category: 'materials', totalCents: 48000, taxPaidCents: 5522, sellerName: 'Home Depot', jobId: bath.id }, me), 'expense');
  must(await createExpense(cdb, company, { expenseDate: daysAgo(20, now), category: 'materials', totalCents: 5650, taxPaidCents: 650, sellerName: 'Home Hardware' }, me), 'expense');
  must(await createExpense(cdb, company, { expenseDate: daysAgo(6, now), category: 'materials', totalCents: 31200, taxPaidCents: 3589, sellerName: 'Rona', jobId: deck.id }, me), 'expense');

  // Paid to the subcontractor, for the T5018 totals.
  must(await createExpense(cdb, company, { expenseDate: daysAgo(25, now), category: 'subcontractors', totalCents: 113000, taxPaidCents: 13000, sellerName: 'Rivera Electric', paidToContactId: rivera.id, jobId: bath.id }, me), 'sub payment');

  must(await createTrip(cdb, company, { tripDate: daysAgo(34, now), kmTenths: 425, jobId: bath.id, note: 'Site visit' }, me), 'trip');
  must(await createTrip(cdb, company, { tripDate: daysAgo(7, now), kmTenths: 618, jobId: deck.id }, me), 'trip');
  return true;
}
