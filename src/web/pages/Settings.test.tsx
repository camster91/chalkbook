import { cleanup, fireEvent, render, screen, waitFor, within } from '@testing-library/react';
import { MemoryRouter, Route, Routes } from 'react-router';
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

function renderIt(isAdmin = false) {
  return render(
    <MemoryRouter initialEntries={['/settings']}>
      <SessionContext.Provider value={{ isAdmin, setCompany: () => {} }}>
        <CompanyContext.Provider value={company as never}>
          <Routes>
            <Route path="/settings" element={<Settings />} />
            <Route path="/signin" element={<h1>Sign-in page</h1>} />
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

  it('Delete account needs the company name typed exactly, then signs out to sign-in', async () => {
    renderIt();
    fireEvent.click(screen.getByRole('button', { name: 'Delete account…' }));
    const dialog = screen.getByRole('dialog');
    const go = within(dialog).getByRole('button', { name: 'Delete everything' }) as HTMLButtonElement;
    expect(go.disabled).toBe(true);
    const box = within(dialog).getByLabelText(/Type Maple Plumbing to confirm/);
    fireEvent.change(box, { target: { value: 'maple plumbing' } });
    expect(go.disabled).toBe(true);
    fireEvent.change(box, { target: { value: 'Maple Plumbing ' } });
    expect(go.disabled).toBe(true);
    fireEvent.change(box, { target: { value: 'Maple Plumbing' } });
    expect(go.disabled).toBe(false);
    fireEvent.click(go);
    await waitFor(() => expect(screen.getByRole('heading', { name: 'Sign-in page' })).toBeTruthy());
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
});
