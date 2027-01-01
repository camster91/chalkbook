import { cleanup, render, screen, waitFor } from '@testing-library/react';
import { MemoryRouter } from 'react-router';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { CompanyContext } from '../company';
import { Reports } from './Reports';

const json = (body: unknown) => new Response(JSON.stringify(body), { status: 200, headers: { 'content-type': 'application/json' } });
const NOTICE = 'Check these numbers before you file. Chalkbook is a tool, not a licensed accountant.';
const PERIOD = { from: '2026-10-01', to: '2026-12-31', dueDate: '2027-01-31' };
const urls: string[] = [];
const YEAR = {
  year: 2026, from: '2026-01-01', to: '2026-12-31', incomeCents: 300000, taxInPaymentsCents: 39000, expensesCents: 80000,
  profitCents: 220000, mileage: { year: 2026, kmTenths: 605, valueCents: 4417, rateYear: 2026, firstCents: 73, afterCents: 67 },
  subs: [{ contactId: 's1', name: 'Mike Drywall', totalCents: 80000, totalExTaxCents: 80000, needsSlip: true }],
  unconfirmedCount: 0, beforeBooksStart: false,
};

function mockHst(summary: Record<string, unknown>) {
  urls.length = 0;
  vi.stubGlobal('fetch', vi.fn(async (url: string) => {
    urls.push(url);
    const path = url.split('?')[0];
    if (path === '/api/reports/hst/periods') return json([PERIOD]);
    if (path === '/api/reports/hst') return json({ from: PERIOD.from, to: PERIOD.to, ...summary });
    if (path === '/api/reports/year') return json(YEAR);
    return json([]);
  }));
}

const company = { name: 'Maple Plumbing', province: 'ON', timeZone: 'America/Toronto', gstRegistered: true } as never;
const renderIt = (path = '/reports?tab=hst') =>
  render(
    <MemoryRouter initialEntries={[path]}>
      <CompanyContext.Provider value={company}>
        <Reports />
      </CompanyContext.Provider>
    </MemoryRouter>,
  );

afterEach(() => {
  vi.useRealTimers();
  cleanup();
  vi.unstubAllGlobals();
});

describe('Reports: GST/HST summary', () => {
  it('shows the server figures for the current period, the due date, the unconfirmed count and the notice', async () => {
    mockHst({
      salesCents: 1200000, taxCollectedCents: 156000, itcCents: 5200, netCents: 150800, unconfirmedCount: 2,
      supported: true, reason: null, beforeBooksStart: true, message: null,
    });
    renderIt();
    await waitFor(() => expect(screen.getByText('$12,000.00')).toBeTruthy());
    expect(urls).toContain('/api/reports/hst?from=2026-10-01&to=2026-12-31');
    expect(screen.getByText('$1,560.00')).toBeTruthy();
    expect(screen.getByText('$52.00')).toBeTruthy();
    expect(screen.getByText('$1,508.00')).toBeTruthy();
    expect(screen.getByText(/Due Jan 31, 2027/)).toBeTruthy();
    expect(screen.getByText(NOTICE)).toBeTruthy();
    expect(screen.getByText('This period starts before your books began in Chalkbook, so totals may be incomplete.')).toBeTruthy();
    expect(screen.getByText(/2 entries in this period were added by AI/)).toBeTruthy();
    expect(screen.getByRole('link', { name: 'Check them' }).getAttribute('href')).toBe('/to-confirm');
  });

  it('shows the not-supported message (Quick Method) with the notice, and no figures', async () => {
    mockHst({
      salesCents: 0, taxCollectedCents: 0, itcCents: 0, netCents: 0, unconfirmedCount: 0,
      supported: false, reason: 'quick_method', beforeBooksStart: false, message: 'Chalkbook does not support the Quick Method yet.',
    });
    renderIt();
    await waitFor(() => expect(screen.getByText('Chalkbook does not support the Quick Method yet.')).toBeTruthy());
    expect(screen.getByText(NOTICE)).toBeTruthy();
    expect(screen.queryByText('Tax collected')).toBeNull();
  });
});

describe('Reports: two tabs', () => {
  it('has only GST/HST and Year end; GST/HST is first and carries the pack for its period', async () => {
    mockHst({ salesCents: 0, taxCollectedCents: 0, itcCents: 0, netCents: 0, unconfirmedCount: 0, supported: true, reason: null, beforeBooksStart: true, message: null });
    renderIt('/reports');
    expect(screen.getAllByRole('tab').map((t) => t.textContent)).toEqual(['GST/HST', 'Year end']);
    await waitFor(() => expect(screen.getByRole('link', { name: /Download bookkeeper pack/ }).getAttribute('href')).toBe('/api/export/pack?from=2026-10-01&to=2026-12-31'));
    await waitFor(() => expect(screen.getByRole('link', { name: 'Change when your books start' }).getAttribute('href')).toBe('/settings'));
  });

  it('Year end shows before-tax totals, mileage, subcontractors with slips, and the pack for the year', async () => {
    // The page opens on the current year, and the sample report is for 2026.
    vi.useFakeTimers({ toFake: ['Date'], now: new Date('2026-12-31T17:00:00Z') });
    mockHst({});
    renderIt('/reports?tab=year');
    await waitFor(() => expect(screen.getByText('$3,000.00')).toBeTruthy());
    expect(screen.getByText('Income before tax')).toBeTruthy();
    expect(screen.getByText('$2,200.00')).toBeTruthy();
    expect(screen.getByText('$390.00')).toBeTruthy();
    // Cash basis, named so it is not mistaken for the GST/HST summary's figure (by invoice date).
    expect(screen.getByText('GST/HST in payments received (not yours to keep)')).toBeTruthy();
    expect(screen.getByText('60.5 km')).toBeTruthy();
    expect(screen.getByText('$44.17')).toBeTruthy();
    expect(screen.getByText('Mike Drywall')).toBeTruthy();
    expect(screen.getByText('Slip needed')).toBeTruthy();
    expect(screen.getByRole('link', { name: /Download bookkeeper pack/ }).getAttribute('href')).toBe('/api/export/pack?from=2026-01-01&to=2026-12-31');
    expect(screen.getByText(NOTICE)).toBeTruthy();
  });
});
