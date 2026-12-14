import { env } from 'cloudflare:workers';
import { beforeEach, describe, expect, it } from 'vitest';
import { CSP } from '../src/worker/security';
import { api, resetAuthState, signUp } from './helpers';
import { propsOf, tool } from './mcp/mcp-helpers';

beforeEach(resetAuthState);

const PNG = new Uint8Array([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a, 0, 0, 0, 0]);
const image = (n: number) => {
  const b = new Uint8Array(n);
  b.set(PNG);
  return b;
};

async function setup() {
  const s = await signUp();
  const p = propsOf(s);
  const e = (await tool(p, 'create_expense', { expenseDate: '2026-06-01', category: 'materials', amount: '20.00' })).data;
  const link = (await tool(p, 'get_receipt_upload_link', { expenseId: e.id })).data;
  const token = (link.url as string).split('/u/')[1];
  return { ...s, p, expenseId: e.id as string, token };
}

function upload(token: string, bytes: Uint8Array | string, type = 'image/png', origin: string | null = null) {
  const form = new FormData();
  form.append('receipt', new File([bytes as BlobPart], 'receipt', { type }));
  return api(`/u/${token}`, { method: 'POST', body: form, origin });
}

const hasReceipt = async (id: string) =>
  (await env.DB.prepare(`SELECT receipt_key FROM expenses WHERE id = ?1`).bind(id).first<{ receipt_key: string | null }>())?.receipt_key !== null;

describe('the upload page', () => {
  it('GET shows one file picker with the HTML security headers and no script', async () => {
    const { token } = await setup();
    const res = await api(`/u/${token}`);
    expect(res.status).toBe(200);
    expect(res.headers.get('content-security-policy')).toBe(CSP);
    expect(res.headers.get('x-content-type-options')).toBe('nosniff');
    expect(res.headers.get('referrer-policy')).toBe('same-origin');
    expect(res.headers.get('cache-control')).toContain('no-store');
    const html = await res.text();
    expect(html.match(/<input[^>]+type="file"/g)).toHaveLength(1);
    expect(html).toContain('enctype="multipart/form-data"');
    expect(html).not.toContain('<script');
  });

  it('escapes the seller name shown on the page', async () => {
    const s = await signUp();
    const p = propsOf(s);
    const e = (await tool(p, 'create_expense', { expenseDate: '2026-06-01', category: 'materials', amount: '20.00', sellerName: '<b>Evil</b>' })).data;
    const token = (await tool(p, 'get_receipt_upload_link', { expenseId: e.id })).data.url.split('/u/')[1];
    const html = await (await api(`/u/${token}`)).text();
    expect(html).toContain('&lt;b&gt;Evil&lt;/b&gt;');
    expect(html).not.toContain('<b>Evil');
  });

  it('unknown token is 404, used or expired is 410', async () => {
    const { token } = await setup();
    expect((await api('/u/AAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAA')).status).toBe(404);
    expect((await api('/u/not-a-token')).status).toBe(404);
    expect((await upload('AAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAA', image(100))).status).toBe(404);
    await env.DB.prepare(`UPDATE upload_links SET expires_at = '2000-01-01T00:00:00.000Z'`).run();
    expect((await api(`/u/${token}`)).status).toBe(410);
    expect((await upload(token, image(100))).status).toBe(410);
  });
});

describe('uploading', () => {
  it('link works once, then 410; the receipt is stored and audited', async () => {
    const { token, expenseId, companyId } = await setup();
    const res = await upload(token, image(500));
    expect(res.status).toBe(200);
    expect(await res.text()).toContain('Receipt added');
    expect(await hasReceipt(expenseId)).toBe(true);
    const obj = await env.RECEIPTS.get(`receipts/${companyId}/${expenseId}`);
    expect(obj?.httpMetadata?.contentType).toBe('image/png');
    expect((await upload(token, image(500))).status).toBe(410);
    expect((await api(`/u/${token}`)).status).toBe(410);
    const row = await env.DB.prepare(`SELECT used_at FROM upload_links`).first<{ used_at: string | null }>();
    expect(row?.used_at).toBeTruthy();
  });

  it('a same-origin form post with an Origin header also works (the Origin check does not block it)', async () => {
    const { token, expenseId } = await setup();
    expect((await upload(token, image(100), 'image/png', 'https://x')).status).toBe(200);
    expect(await hasReceipt(expenseId)).toBe(true);
  });

  it('expired link is 410', async () => {
    const { token, expenseId } = await setup();
    await env.DB.prepare(`UPDATE upload_links SET expires_at = ?1`).bind(new Date(Date.now() - 1000).toISOString()).run();
    expect((await upload(token, image(100))).status).toBe(410);
    expect(await hasReceipt(expenseId)).toBe(false);
  });

  it('expires after 15 minutes', async () => {
    await setup();
    const row = await env.DB.prepare(`SELECT expires_at FROM upload_links`).first<{ expires_at: string }>();
    const mins = (Date.parse(row!.expires_at) - Date.now()) / 60000;
    expect(mins).toBeGreaterThan(14);
    expect(mins).toBeLessThanOrEqual(15);
  });

  it('rejects text/plain with 415 and a 3 MB image with 413; the link still works after', async () => {
    const { token, expenseId } = await setup();
    expect((await upload(token, 'hello', 'text/plain')).status).toBe(415);
    // The declared type does not matter: the bytes decide.
    expect((await upload(token, 'hello', 'image/png')).status).toBe(415);
    expect((await upload(token, image(3 * 1024 * 1024))).status).toBe(413);
    expect(await hasReceipt(expenseId)).toBe(false);
    expect((await upload(token, image(100))).status).toBe(200);
  });

  it('a post with no file is 422 and keeps the link', async () => {
    const { token } = await setup();
    const res = await api(`/u/${token}`, { method: 'POST', body: new FormData(), origin: null });
    expect(res.status).toBe(422);
    expect((await upload(token, image(100))).status).toBe(200);
  });

  it('two posts at once: one wins', async () => {
    const { token } = await setup();
    const [a, b] = await Promise.all([upload(token, image(100)), upload(token, image(200))]);
    expect([a.status, b.status].sort()).toEqual([200, 410]);
  });

  it('link for company A expense cannot attach to company B', async () => {
    const a = await setup();
    const b = await signUp();
    const bExp = (await tool(propsOf(b), 'create_expense', { expenseDate: '2026-06-01', category: 'tools', amount: '9.00' })).data;
    // A link row of company A that names B's expense (as if tampered with) finds nothing.
    await env.DB.prepare(`UPDATE upload_links SET expense_id = ?1`).bind(bExp.id).run();
    expect((await upload(a.token, image(100))).status).toBe(404);
    expect(await hasReceipt(bExp.id)).toBe(false);
    expect(await hasReceipt(a.expenseId)).toBe(false);
  });

  it('a removed expense cannot take a receipt', async () => {
    const { token, expenseId, cookie } = await setup();
    await api(`/api/expenses/${expenseId}`, { method: 'DELETE', headers: { cookie } });
    expect((await upload(token, image(100))).status).toBe(409);
  });
});
