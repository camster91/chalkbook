import { cleanup, render, screen, waitFor } from '@testing-library/react';
import { MemoryRouter } from 'react-router';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { CompanyContext } from '../company';
import { Reports } from './Reports';

const json = (body: unknown) => new Response(JSON.stringify(body), { status: 200, headers: { 'content-type': 'application/json' } });
const NOTICE = 'Check these numbers before you file. Sprig is a tool, not a licensed accountant.';
const PERIOD = { from: '2026-10-01', to: '2026-12-31', dueDate: '2027-01-31' };
const urls: string[] = [];

function mockHst(summary: Record<string, unknown>) {
  urls.length = 0;
  vi.stubGlobal('fetch', vi.fn(async (url: string) => {
    urls.push(url);
    const path = url.split('?')[0];
    if (path === '/api/reports/hst/periods') return json([PERIOD]);
    if (path === '/api/reports/hst') return json({ from: PERIOD.from, to: PERIOD.to, ...summary });
    return json([]);
  }));
}

const company = { name: 'Maple Plumbing', province: 'ON', timeZone: 'America/Toronto', gstRegistered: true } as never;
const renderIt = () =>
  render(
    <MemoryRouter initialEntries={['/reports?tab=hst']}>
      <CompanyContext.Provider value={company}>
        <Reports />
      </CompanyContext.Provider>
    </MemoryRouter>,
  );

afterEach(() => {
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
    expect(screen.getByText('This period starts before your books began in Sprig, so totals may be incomplete.')).toBeTruthy();
    expect(screen.getByText(/2 entries in this period were added by AI/)).toBeTruthy();
    expect(screen.getByRole('link', { name: 'Check them' }).getAttribute('href')).toBe('/to-confirm');
  });

  it('shows the not-supported message (Quick Method) with the notice, and no figures', async () => {
    mockHst({
      salesCents: 0, taxCollectedCents: 0, itcCents: 0, netCents: 0, unconfirmedCount: 0,
      supported: false, reason: 'quick_method', beforeBooksStart: false, message: 'Sprig does not support the Quick Method yet.',
    });
    renderIt();
    await waitFor(() => expect(screen.getByText('Sprig does not support the Quick Method yet.')).toBeTruthy());
    expect(screen.getByText(NOTICE)).toBeTruthy();
    expect(screen.queryByText('Tax collected')).toBeNull();
  });
});
