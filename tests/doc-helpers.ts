import { env } from 'cloudflare:workers';
import { api, post } from './helpers';

export type Json = Record<string, any>;
export const j = async (r: Response) => (await r.json()) as Json;
export const patch = (b: unknown, cookie: string) => post(b, cookie, 'PATCH');
export const del = (cookie: string): RequestInit => ({ method: 'DELETE', headers: { cookie } });
export const act = (cookie: string, body: unknown = {}) => post(body, cookie);

export const line = (unitCents = 10000, qtyHundredths = 100, description = 'Work') => ({
  description,
  qtyHundredths,
  unitCents,
});

export async function newClient(cookie: string, body: Json = {}) {
  const res = await api('/api/contacts', post({ name: 'Ann Client', ...body }, cookie));
  return (await res.json()) as Json;
}

export async function newJob(cookie: string, clientId: string, body: Json = {}) {
  const res = await api('/api/jobs', post({ name: 'Bathroom', clientId, ...body }, cookie));
  return (await res.json()) as Json;
}

export async function newDoc(cookie: string, clientId: string, body: Json = {}) {
  const res = await api('/api/documents', post({ kind: 'invoice', clientId, issueDate: '2026-06-01', lines: [line()], ...body }, cookie));
  return { res, body: await j(res) };
}

// A sent invoice for $100 + 13% (ON) = $113.00 unless the body says otherwise.
export async function sentInvoice(cookie: string, clientId: string, body: Json = {}) {
  const { body: doc } = await newDoc(cookie, clientId, body);
  const res = await api(`/api/documents/${doc.id}/send`, act(cookie));
  if (res.status !== 200) throw new Error(`send failed ${res.status}`);
  return (await res.json()) as Json;
}

export async function pay(cookie: string, docId: string, amountCents: number, body: Json = {}) {
  const res = await api(`/api/documents/${docId}/payments`, post({ amountCents, paidDate: '2026-06-10', method: 'etransfer', ...body }, cookie));
  return { res, body: await j(res) };
}

export async function auditRows(companyId: string, entity: string) {
  const r = await env.DB.prepare(`SELECT * FROM audit_log WHERE company_id = ?1 AND entity = ?2 ORDER BY at, rowid`)
    .bind(companyId, entity)
    .all<Json>();
  return r.results;
}
