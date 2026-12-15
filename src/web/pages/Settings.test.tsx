import { cleanup, fireEvent, render, screen, waitFor, within } from '@testing-library/react';
import { MemoryRouter, Route, Routes, useLocation } from 'react-router';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { CompanyContext, SessionContext } from '../company';
import { Settings } from './Settings';

const json = (status: number, body: unknown) =>
  new Response(JSON.stringify(body), { status, headers: { 'content-type': 'application/json' } });
const company = {
  id: 'c', name: 'Maple Plumbing', province: 'ON', gstRegistered: true, gstNumber: null, gstRegisteredFrom: '2025-01-01',
  hstFiling: 'annual', usesQuickMethod: false, allSalesTaxable: true, yearEndMonth: 12, booksStart: '2026-01-01',
  timeZone: 'America/Toronto', addressLine1: null, addressLine2: null, city: null, postalCode: null, phone: null,
  email: null, paymentNote: null, hasLogo: false,
};
const calls: { url: string; method: string; body: unknown }[] = [];

beforeEach(() => {
  calls.length = 0;
  shown = { ...company, gstNumber: '123456789RT0001', addressLine1: '1 Main St', detailsConfirmed: true };
  vi.stubGlobal('fetch', vi.fn(async (url: string, init?: RequestInit) => {
    const method = init?.method ?? 'GET';
    calls.push({ url, method, body: init?.body ? JSON.parse(String(init.body)) : undefined });
    if (url === '/api/account' && method === 'DELETE') return json(200, { ok: true });
    if (url === '/api/public-info') return json(200, { supportEmail: 'help@example.test', privacyContactEmail: null });
    if (url === '/api/connections') return json(200, [{ id: 'g1', clientName: 'Claude', createdAt: '2026-12-01T10:00:00Z' }]);
    return json(200, []);
  }));
});
afterEach(() => {
  cleanup();
  vi.unstubAllGlobals();
});

function SignInProbe() {
  const { search } = useLocation();
  return <h1>Sign-in page{search}</h1>;
}

let shown: Record<string, unknown> = company;
function renderIt(isAdmin = false) {
  return render(
    <MemoryRouter initialEntries={['/settings']}>
      <SessionContext.Provider value={{ isAdmin, setCompany: () => {} }}>
        <CompanyContext.Provider value={shown as never}>
          <Routes>
            <Route path="/settings" element={<Settings />} />
            <Route path="/signin" element={<SignInProbe />} />
          </Routes>
        </CompanyContext.Provider>
      </SessionContext.Provider>
    </MemoryRouter>,
  );
}

describe('Settings', () => {
  it('Help and legal shows the support email and links Privacy and Terms', async () => {
    renderIt();
    const card = screen.getByRole('region', { name: 'Help and legal' });
    expect(within(card).getByRole('link', { name: 'Privacy' }).getAttribute('href')).toBe('/privacy');
    expect(within(card).getByRole('link', { name: 'Terms' }).getAttribute('href')).toBe('/terms');
    await waitFor(() => expect(within(card).getByRole('link', { name: 'help@example.test' }).getAttribute('href')).toBe('mailto:help@example.test'));
  });

  it('Delete account needs the company name typed (case and punctuation do not matter), then signs out with a goodbye', async () => {
    renderIt();
    fireEvent.click(screen.getByRole('button', { name: 'Delete account…' }));
    const dialog = screen.getByRole('dialog');
    const go = within(dialog).getByRole('button', { name: 'Delete everything' }) as HTMLButtonElement;
    expect(go.disabled).toBe(true);
    const box = within(dialog).getByLabelText(/Type Maple Plumbing to confirm/);
    fireEvent.change(box, { target: { value: 'Maple Plumb' } });
    expect(go.disabled).toBe(true);
    fireEvent.change(box, { target: { value: 'maple plumbing.' } });
    expect(go.disabled).toBe(false);
    fireEvent.change(box, { target: { value: 'Maple Plumbing' } });
    expect(go.disabled).toBe(false);
    fireEvent.click(go);
    await waitFor(() => expect(screen.getByRole('heading', { name: 'Sign-in page?deleted=1' })).toBeTruthy());
    expect(calls.find((c) => c.method === 'DELETE')).toEqual({ url: '/api/account', method: 'DELETE', body: { confirmName: 'Maple Plumbing' } });
  });

  it('Delete account explains when the only admin cannot leave', async () => {
    vi.stubGlobal('fetch', vi.fn(async (url: string, init?: RequestInit) => {
      if (url === '/api/account' && init?.method === 'DELETE') return json(409, { error: 'last_admin' });
      return json(200, []);
    }));
    renderIt(true);
    fireEvent.click(screen.getByRole('button', { name: 'Delete account…' }));
    const dialog = screen.getByRole('dialog');
    fireEvent.change(within(dialog).getByLabelText(/Type Maple Plumbing to confirm/), { target: { value: 'Maple Plumbing' } });
    fireEvent.click(within(dialog).getByRole('button', { name: 'Delete everything' }));
    await waitFor(() => expect(within(dialog).getByText(/only admin/)).toBeTruthy());
  });

  it('shows the MCP address, the data sentence and the connections list', async () => {
    renderIt();
    expect(screen.getByText(`${location.origin}/mcp`)).toBeTruthy();
    expect(screen.getByText('Connecting an AI app sends your business records to that AI company under your own account with them.')).toBeTruthy();
    await waitFor(() => expect(screen.getByText('Claude')).toBeTruthy());
    expect(screen.getByRole('button', { name: 'Disconnect Claude' })).toBeTruthy();
  });

  it('links to Admin only for admins', () => {
    renderIt(false);
    expect(screen.queryByRole('link', { name: /Admin/ })).toBeNull();
    cleanup();
    renderIt(true);
    expect(screen.getByRole('link', { name: /Admin/ }).getAttribute('href')).toBe('/admin');
  });

  it('a registered company with no GST/HST number is told plainly, next to the GST/HST section', () => {
    shown = { ...shown, gstNumber: null };
    renderIt();
    expect(screen.getByText(/Add your GST\/HST number below\. Invoices cannot be sent until you do/)).toBeTruthy();
    expect(document.getElementById('gst')).toBeTruthy();
  });

  it('asks once to finish the company details until they are saved', () => {
    shown = { ...shown, detailsConfirmed: false };
    renderIt();
    expect(screen.getByRole('heading', { name: 'Finish your company details' })).toBeTruthy();
    cleanup();
    shown = { ...shown, detailsConfirmed: true };
    renderIt();
    expect(screen.queryByRole('heading', { name: 'Finish your company details' })).toBeNull();
  });

  it('gives the real steps for Claude and ChatGPT', () => {
    renderIt();
    const card = screen.getByRole('region', { name: 'Connect Claude or ChatGPT' });
    expect(card.id).toBe('ai');
    expect(within(card).getByText(/Add custom connector/)).toBeTruthy();
    expect(within(card).getByText(/Security and login/)).toBeTruthy();
    expect(within(card).getAllByText(/Developer mode/).length).toBeGreaterThan(0);
    expect(within(card).getByText(/Plus, Pro, Business, Enterprise and Education/)).toBeTruthy();
    expect(within(card).queryByText(/Business, Enterprise or Edu,/)).toBeNull();
  });

  const save = () => fireEvent.click(screen.getByRole('button', { name: 'Save business details' }));
  const patchBody = () => calls.find((c) => c.method === 'PATCH')?.body as Record<string, unknown> | undefined;

  it('saving other details never forces the GST/HST number; the GST/HST fields are sent only when changed', async () => {
    shown = { ...shown, gstNumber: null };
    renderIt();
    fireEvent.change(screen.getByLabelText('Address line 1'), { target: { value: '9 Oak Ave' } });
    save();
    await waitFor(() => expect(patchBody()).toBeTruthy());
    expect(patchBody()).toMatchObject({ addressLine1: '9 Oak Ave' });
    expect(patchBody()).not.toHaveProperty('gstNumber');
    expect(patchBody()).not.toHaveProperty('gstRegistered');
    expect(patchBody()).not.toHaveProperty('gstRegisteredFrom');
    expect(screen.getByText(/Add your GST\/HST number below/)).toBeTruthy();
  });

  it('a GST/HST number typed with hyphens or spaces is accepted and sent compact', async () => {
    shown = { ...shown, gstNumber: null };
    renderIt();
    fireEvent.change(screen.getByLabelText('GST/HST number'), { target: { value: '123456789-rt-0001' } });
    save();
    await waitFor(() => expect(patchBody()).toBeTruthy());
    expect(patchBody()).toMatchObject({ gstRegistered: true, gstNumber: '123456789RT0001' });
  });

  it('an unset year end shows Choose your year-end month and is not sent until chosen', async () => {
    shown = { ...shown, yearEndMonth: null, detailsConfirmed: false };
    renderIt();
    const pick = screen.getByLabelText('Your business year ends in') as unknown as HTMLSelectElement;
    expect(pick.value).toBe('');
    expect(screen.getByRole('option', { name: 'Choose your year-end month' })).toBeTruthy();
    save();
    await waitFor(() => expect(patchBody()).toBeTruthy());
    expect(patchBody()).not.toHaveProperty('yearEndMonth');
    calls.length = 0;
    fireEvent.change(pick, { target: { value: '3' } });
    save();
    await waitFor(() => expect(patchBody()).toMatchObject({ yearEndMonth: 3 }));
  });

  it('warns, without blocking, when a registration change leaves invoices sent with tax outside it', async () => {
    shown = { ...shown, firstTaxedInvoiceDate: '2026-01-10' };
    renderIt();
    const from = screen.getByLabelText(/Registered from/) as HTMLInputElement;
    expect(screen.queryByText(/sent invoices with GST\/HST/)).toBeNull();
    fireEvent.change(from, { target: { value: '2026-01-10' } });
    expect(screen.queryByText(/sent invoices with GST\/HST/)).toBeNull();
    fireEvent.change(from, { target: { value: '2026-02-01' } });
    expect(screen.getByText(/sent invoices with GST\/HST/)).toBeTruthy();
    fireEvent.change(from, { target: { value: '2025-01-01' } });
    fireEvent.click(screen.getByRole('switch', { name: 'Registered for GST/HST' }));
    expect(screen.getByText(/sent invoices with GST\/HST/)).toBeTruthy();
    expect((screen.getByRole('button', { name: 'Save business details' }) as HTMLButtonElement).disabled).toBe(false);
  });

  it('a limit on a logo upload says so in plain words (401 handling: api.test upload)', async () => {
    const real = fetch;
    vi.stubGlobal('fetch', vi.fn(async (url: string, init?: RequestInit) =>
      url === '/api/company/logo' && init?.method === 'PUT' ? json(429, { error: 'slow_down' }) : (real as typeof fetch)(url, init)));
    renderIt();
    const file = new File(['x'], 'logo.png', { type: 'image/png' });
    const box = document.querySelector('input[type=file]') as HTMLInputElement;
    fireEvent.change(box, { target: { files: [file] } });
    await waitFor(() => expect(screen.getByText(/Too many changes in a short time/)).toBeTruthy());
  });
});
