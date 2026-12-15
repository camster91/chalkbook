import { cleanup, render, screen, waitFor } from '@testing-library/react';
import { MemoryRouter } from 'react-router';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { Overview } from './Overview';

const base = {
  owedToYouCents: 845000, overdueCents: 280000, depositsHeldCents: 0,
  income: { cents: 2422000, prevCents: 2155000 }, expenses: { cents: 842000, prevCents: 876000 },
  hstSetAsideCents: 0, unconfirmedCount: 0,
  started: { client: true, invoice: true, expense: true },
};
let connections: unknown[] = [{ id: 'g1', clientName: 'Claude', createdAt: '2026-12-01T00:00:00Z' }];

function mockApi(overview: Record<string, unknown>) {
  vi.stubGlobal('fetch', vi.fn(async (url: string) => {
    const path = url.split('?')[0];
    const body =
      path === '/api/overview' ? { ...base, ...overview }
      : path === '/api/connections' ? connections
      : path === '/api/cashflow' ? [{ month: '2026-11', inCents: 2155000, outCents: 876000 }, { month: '2026-12', inCents: 2422000, outCents: 842000 }]
      : [];
    return new Response(JSON.stringify(body), { status: 200, headers: { 'content-type': 'application/json' } });
  }));
}

const renderIt = () => render(<MemoryRouter><Overview companyName="Maple Plumbing" /></MemoryRouter>);

beforeEach(() => vi.unstubAllGlobals());
afterEach(cleanup);

describe('Overview', () => {
  it('asks for only the five latest payments and expenses for recent activity', async () => {
    mockApi({});
    renderIt();
    await waitFor(() => expect(screen.getAllByText('$8,450.00').length).toBeGreaterThan(0));
    const urls = (fetch as unknown as { mock: { calls: [string][] } }).mock.calls.map((c) => c[0]);
    expect(urls).toContain('/api/payments?limit=5');
    expect(urls).toContain('/api/expenses?limit=5');
    // Three invoices are shown, so each list asks for three at most.
    for (const s of ['Overdue', 'Pending', 'Part%20paid']) expect(urls).toContain(`/api/documents?kind=invoice&displayStatus=${s}&sort=due&dir=asc&limit=3`);
  });

  it('shows Owed to you, income and expenses with the trend, and no balance or accounts', async () => {
    mockApi({});
    renderIt();
    await waitFor(() => expect(screen.getAllByText('$8,450.00').length).toBeGreaterThan(0));
    expect(screen.getByText('$24,220.00')).toBeTruthy();
    expect(screen.getByText('$8,420.00')).toBeTruthy();
    expect(screen.getByText('$2,800.00 of it is overdue')).toBeTruthy();
    expect(screen.getByRole('link', { name: /View invoices/ }).getAttribute('href')).toBe('/invoices');
    expect(document.body.textContent).not.toMatch(/Total balance|accounts/i);
    expect(screen.queryByText(/Set aside/)).toBeNull();
    expect(screen.queryByText(/added by AI/)).toBeNull();
  });

  it('shows the AI notice linking to /to-confirm and the tax set-aside line', async () => {
    mockApi({ unconfirmedCount: 3, hstSetAsideCents: 214050 });
    renderIt();
    await waitFor(() => expect(screen.getByText(/3 entries added by AI need your OK/)).toBeTruthy());
    expect(screen.getByRole('link', { name: 'Check them now' }).getAttribute('href')).toBe('/to-confirm');
    expect(screen.getByText('Set aside $2,140.50 for GST/HST this filing period.')).toBeTruthy();
  });

  it('states the small supplier amount and dates when sales pass $30,000', async () => {
    mockApi({
      smallSupplier: { status: 'over_four_quarters', thisQuarterCents: 900000, lastFourQuartersCents: 3120000, chargeFrom: '2027-02-01', registerBy: '2027-03-02' },
    });
    renderIt();
    await waitFor(() => expect(screen.getByText(/Your sales passed \$30,000/)).toBeTruthy());
    const text = screen.getByText(/Your sales passed \$30,000/).textContent!;
    expect(text).toContain('$31,200.00');
    expect(text).toContain('February 1, 2027');
    expect(text).toContain('March 2, 2027');
    expect(text).not.toMatch(/small supplier/i);
    expect(screen.getByRole('link', { name: 'Turn on GST/HST in Settings' }).getAttribute('href')).toBe('/settings#gst');
  });

  it('shows nothing about the small supplier figure while under', async () => {
    mockApi({ smallSupplier: { status: 'under', thisQuarterCents: 0, lastFourQuartersCents: 0, chargeFrom: null, registerBy: null } });
    renderIt();
    await waitFor(() => expect(screen.getByText('$24,220.00')).toBeTruthy());
    expect(screen.queryByText(/30,000/)).toBeNull();
  });

  it('a new company sees a short Get started list; done steps tick off; links go to each step', async () => {
    connections = [];
    mockApi({ started: { client: true, invoice: false, expense: false } });
    renderIt();
    const list = await screen.findByRole('list', { name: 'Get started' });
    const items = list.querySelectorAll('li');
    expect([...items].map((li) => li.textContent)).toEqual([
      'Done: Add a client',
      'Make your first invoice',
      'Add an expense',
      'Connect Claude or ChatGPT',
    ]);
    expect(screen.getByRole('link', { name: 'Make your first invoice' }).getAttribute('href')).toBe('/invoices/new');
    expect(screen.getByRole('link', { name: 'Add an expense' }).getAttribute('href')).toBe('/expenses?new=1');
    expect(screen.getByRole('link', { name: 'Connect Claude or ChatGPT' }).getAttribute('href')).toBe('/settings#ai');
    connections = [{ id: 'g1', clientName: 'Claude', createdAt: '2026-12-01T00:00:00Z' }];
  });

  it('hides Get started once every step is done, and has no period dropdown; income is before tax', async () => {
    mockApi({});
    renderIt();
    await waitFor(() => expect(screen.getByText('$24,220.00')).toBeTruthy());
    expect(screen.queryByRole('list', { name: 'Get started' })).toBeNull();
    expect(screen.queryByLabelText('Period')).toBeNull();
    expect(screen.getByRole('region', { name: 'Income before tax' })).toBeTruthy();
    expect(screen.getByRole('link', { name: 'View all' }).getAttribute('href')).toBe('/invoices');
  });
});

describe('Overview when one request fails', () => {
  function failing(failPath: string, started = { client: true, invoice: true, expense: true }) {
    vi.stubGlobal('fetch', vi.fn(async (url: string) => {
      if (url.startsWith(failPath)) return new Response(JSON.stringify({ error: 'x' }), { status: 500, headers: { 'content-type': 'application/json' } });
      const path = url.split('?')[0];
      const body = path === '/api/overview' ? { ...base, started } : path === '/api/cashflow' ? [] : [];
      return new Response(JSON.stringify(body), { status: 200, headers: { 'content-type': 'application/json' } });
    }));
  }

  it('a failed part-paid list shows Try again on the Invoices card, not a skeleton forever', async () => {
    failing('/api/documents?kind=invoice&displayStatus=Part%20paid');
    renderIt();
    await waitFor(() => expect(screen.getAllByRole('button', { name: 'Try again' }).length).toBeGreaterThan(0));
  });

  it('a failed AI connections list still shows Get started', async () => {
    failing('/api/connections', { client: false, invoice: false, expense: false });
    renderIt();
    await waitFor(() => expect(screen.getByText(/Get started/)).toBeTruthy());
  });
});

describe('Cash flow', () => {
  it('says its figures include GST/HST, unlike the before-tax tiles', async () => {
    mockApi({});
    renderIt();
    expect(await screen.findByText('Money in and out, GST/HST included.')).toBeTruthy();
  });
});
