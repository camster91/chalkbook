// GET /api/search?q= : clients by name, quotes and invoices by number, jobs by name and expenses by
// seller, case-insensitive (ASCII), with % and _ taken literally. One scoped query per table.
import { bad } from '../company-fields';
import type { CompanyRow } from '../company';
import type { CompanyDb } from '../tenant';
import { likeContains } from './documents';
import { fail, ok, type Result } from './types';

const MIN_Q = 2;
const MAX_Q = 60;
const LIMIT = 20;

export interface SearchResult {
  kind: 'client' | 'invoice' | 'quote' | 'expense' | 'job';
  id: string;
  title: string;
  subtitle: string;
  amountCents?: number;
}

export async function search(
  cdb: CompanyDb,
  _company: CompanyRow,
  query: Record<string, string | undefined>,
): Promise<Result<SearchResult[]>> {
  if (typeof query.q !== 'string') return fail(bad('q'));
  // Control characters are dropped, as in the document list filter.
  const q = query.q.replace(/[\u0000-\u001f\u007f]/g, '').trim();
  if (q.length < MIN_Q || q.length > MAX_Q) return fail(bad('q'));
  const like = likeContains(q);

  const [clients, documents, jobs, expenses] = await Promise.all([
    cdb.all<{ id: string; name: string; email: string | null; city: string | null }>(
      `SELECT id, name, email, city FROM contacts
       WHERE company_id = ?1 AND type = 'client' AND name LIKE ?2 ESCAPE '\\' ORDER BY LOWER(name), id LIMIT ${LIMIT}`,
      like,
    ),
    cdb.all<{ id: string; kind: 'quote' | 'invoice'; number: string; client_name: string; total_cents: number }>(
      `SELECT d.id, d.kind, d.number, c.name AS client_name, d.total_cents
       FROM documents d JOIN contacts c ON c.id = d.client_id AND c.company_id = ?1
       WHERE d.company_id = ?1 AND d.number LIKE ?2 ESCAPE '\\'
       ORDER BY d.issue_date DESC, d.created_at DESC, d.id LIMIT ${LIMIT}`,
      like,
    ),
    cdb.all<{ id: string; name: string; client_name: string | null }>(
      `SELECT j.id, j.name, c.name AS client_name
       FROM jobs j LEFT JOIN contacts c ON c.id = j.client_id AND c.company_id = ?1
       WHERE j.company_id = ?1 AND j.name LIKE ?2 ESCAPE '\\' ORDER BY LOWER(j.name), j.id LIMIT ${LIMIT}`,
      like,
    ),
    cdb.all<{ id: string; seller_name: string; expense_date: string; category: string; total_cents: number }>(
      `SELECT id, seller_name, expense_date, category, total_cents FROM expenses
       WHERE company_id = ?1 AND removed_at IS NULL AND seller_name LIKE ?2 ESCAPE '\\'
       ORDER BY expense_date DESC, created_at DESC, id LIMIT ${LIMIT}`,
      like,
    ),
  ]);

  const groups: SearchResult[][] = [
    clients.map((r) => ({ kind: 'client', id: r.id, title: r.name, subtitle: [r.city, r.email].filter(Boolean).join(' · ') })),
    documents.map((r) => ({ kind: r.kind, id: r.id, title: r.number, subtitle: r.client_name, amountCents: r.total_cents })),
    jobs.map((r) => ({ kind: 'job', id: r.id, title: r.name, subtitle: r.client_name ?? '' })),
    expenses.map((r) => ({
      kind: 'expense', id: r.id, title: r.seller_name, subtitle: `${r.expense_date} · ${r.category}`, amountCents: r.total_cents,
    })),
  ];
  // Take from each kind in turn so one kind cannot crowd out the rest.
  const out: SearchResult[] = [];
  for (let i = 0; out.length < LIMIT && groups.some((g) => i < g.length); i++) {
    for (const g of groups) if (i < g.length && out.length < LIMIT) out.push(g[i]);
  }
  return ok(out);
}
