// Backend review minors (2026-12-15 review of phase-1-tracker).
import { env } from 'cloudflare:workers';
import { beforeEach, describe, expect, it } from 'vitest';
import { loadCompany } from '../src/worker/company';
import { claimableFrom, costsBetween } from '../src/worker/services/income';
import { companyDb } from '../src/worker/tenant';
import { api, get, post, resetAuthState, signUp } from './helpers';
import { j, line, newClient, newDoc, pay, sentInvoice } from './doc-helpers';

beforeEach(resetAuthState);

describe('M1: one rule for a registered company with no registration date', () => {
  it('tax on expenses is claimable throughout, as taxable() says', () => {
    expect(claimableFrom({ gst_registered: 1, gst_registered_from: null })).toBe('0000-01-01');
    expect(claimableFrom({ gst_registered: 0, gst_registered_from: null })).toBe('9999-12-31');
    expect(claimableFrom({ gst_registered: 1, gst_registered_from: '2026-02-01' })).toBe('2026-02-01');
  });
});

describe('M2: meals cost before tax keeps the half of the tax that cannot be claimed', () => {
  it('a $113 meal with $13 tax costs $106.50 before tax; materials cost $100', async () => {
    const { cookie, companyId } = await signUp();
    for (const category of ['meals', 'materials']) {
      const r = await api('/api/expenses', post({ expenseDate: '2026-06-15', category, totalCents: 11300, taxPaidCents: 1300, sellerGstNumber: '123456789RT0001' }, cookie));
      expect(r.status).toBe(201);
    }
    const company = (await loadCompany(env.DB, companyId))!;
    expect(await costsBetween(companyDb(env.DB, companyId), company, '2026-06-01', '2026-06-30')).toBe(10650 + 10000);
  });
});

describe('M3: amounts are capped at $10 million', () => {
  it('a document over $10M is too large; a payment, deposit or expense over $10M too', async () => {
    const { cookie } = await signUp();
    const client = await newClient(cookie);
    const big = await newDoc(cookie, client.id, { lines: [line(100_000_000_000)] }); // $1 billion
    expect(big.res.status).toBe(422);
    expect(big.body).toMatchObject({ error: 'too_large', field: 'lines' });
    const ok = await sentInvoice(cookie, client.id, { lines: [line(500_000_000)] }); // $5M + tax
    const p = await pay(cookie, ok.id, 1_000_000_001);
    expect(p.res.status).toBe(422);
    expect(p.body).toMatchObject({ error: 'too_large', field: 'amountCents' });
    const d = await api('/api/deposits', post({ clientId: client.id, amountCents: 1_000_000_001, receivedDate: '2026-06-01', method: 'cash' }, cookie));
    expect(d.status).toBe(422);
    const e = await api('/api/expenses', post({ expenseDate: '2026-06-15', category: 'materials', totalCents: 1_000_000_001 }, cookie));
    expect(e.status).toBe(422);
  });
});
