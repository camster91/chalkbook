import { env } from 'cloudflare:workers';
import { beforeEach, describe, expect, it } from 'vitest';
import { api, get, resetAuthState, signUp } from './helpers';
import { auditRows, del, j, newClient, newDoc, newJob, sentInvoice } from './doc-helpers';

beforeEach(resetAuthState);

describe('deleting unused records', () => {
  it('a draft quote or invoice can be deleted, with its lines, and it is logged', async () => {
    const s = await signUp();
    const client = await newClient(s.cookie);
    const { body: inv } = await newDoc(s.cookie, client.id);
    const { body: quote } = await newDoc(s.cookie, client.id, { kind: 'quote' });
    for (const d of [inv, quote]) {
      const res = await api(`/api/documents/${d.id}`, del(s.cookie));
      expect(res.status, d.kind).toBe(200);
      expect((await api(`/api/documents/${d.id}`, get(s.cookie))).status).toBe(404);
      const lines = await env.DB.prepare(`SELECT COUNT(*) AS n FROM document_lines WHERE document_id = ?1`).bind(d.id).first('n');
      expect(lines).toBe(0);
      expect((await auditRows(s.companyId, 'document')).some((r) => r.entity_id === d.id && r.action === 'delete')).toBe(true);
    }
  });

  it('a sent invoice cannot be deleted', async () => {
    const s = await signUp();
    const client = await newClient(s.cookie);
    const inv = await sentInvoice(s.cookie, client.id);
    const res = await api(`/api/documents/${inv.id}`, del(s.cookie));
    expect(res.status).toBe(409);
    expect(await j(res)).toMatchObject({ error: 'not_draft' });
    expect((await api(`/api/documents/${inv.id}`, get(s.cookie))).status).toBe(200);
  });

  it("another company's draft is not found", async () => {
    const a = await signUp();
    const b = await signUp();
    const client = await newClient(a.cookie);
    const { body: inv } = await newDoc(a.cookie, client.id);
    expect((await api(`/api/documents/${inv.id}`, del(b.cookie))).status).toBe(404);
    expect((await api(`/api/documents/${inv.id}`, get(a.cookie))).status).toBe(200);
  });

  it('a client and a job delete once their draft is gone, not before', async () => {
    const s = await signUp();
    const client = await newClient(s.cookie);
    const job = await newJob(s.cookie, client.id);
    const { body: inv } = await newDoc(s.cookie, client.id, { jobId: job.id });
    expect((await api(`/api/jobs/${job.id}`, del(s.cookie))).status).toBe(409);
    expect((await api(`/api/contacts/${client.id}`, del(s.cookie))).status).toBe(409);
    expect((await api(`/api/documents/${inv.id}`, del(s.cookie))).status).toBe(200);
    expect((await api(`/api/jobs/${job.id}`, del(s.cookie))).status).toBe(200);
    expect((await api(`/api/contacts/${client.id}`, del(s.cookie))).status).toBe(200);
  });
});
