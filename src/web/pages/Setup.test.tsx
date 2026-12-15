import { cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react';
import { MemoryRouter, Route, Routes } from 'react-router';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { Setup } from './Setup';

const NOTICE = 'Chalkbook does not handle PST or QST yet. Only GST is calculated.';
const fetchMock = vi.fn();

beforeEach(() => {
  fetchMock.mockReset();
  vi.stubGlobal('fetch', fetchMock);
});
afterEach(() => {
  cleanup();
  vi.unstubAllGlobals();
});

function renderSetup() {
  return render(
    <MemoryRouter initialEntries={['/setup']}>
      <Routes>
        <Route path="/setup" element={<Setup />} />
        <Route path="/" element={<p>Home page</p>} />
      </Routes>
    </MemoryRouter>,
  );
}

const province = () => screen.getByLabelText('Province or territory') as unknown as HTMLSelectElement;
const registered = () => screen.getByRole('switch', { name: 'Registered for GST/HST' }) as HTMLInputElement;

describe('Setup', () => {
  it('shows the GST-only notice for BC, SK and MB, and not for ON', () => {
    renderSetup();
    for (const p of ['BC', 'SK', 'MB']) {
      fireEvent.change(province(), { target: { value: p } });
      expect(screen.getByText(NOTICE), p).toBeTruthy();
    }
    fireEvent.change(province(), { target: { value: 'ON' } });
    expect(screen.queryByText(NOTICE)).toBeNull();
  });

  it('has no Quebec option', () => {
    renderSetup();
    const options = Array.from(province().options);
    expect(options.map((o) => o.value)).not.toContain('QC');
    expect(options.some((o) => /qu[eé]bec/i.test(o.textContent ?? ''))).toBe(false);
    expect(options.filter((o) => o.value).length).toBe(12);
  });

  it('hides the GST/HST number field when not registered', () => {
    renderSetup();
    expect(registered().checked).toBe(false);
    expect(screen.queryByLabelText(/GST\/HST number/)).toBeNull();
    fireEvent.click(registered());
    expect(screen.getByLabelText(/GST\/HST number/)).toBeTruthy();
    expect(screen.getByLabelText(/Registered from/)).toBeTruthy();
    fireEvent.click(registered());
    expect(screen.queryByLabelText(/GST\/HST number/)).toBeNull();
  });

  it('asks only name, province and GST/HST (number and date when registered); the rest waits for Settings', () => {
    renderSetup();
    fireEvent.click(registered());
    expect(screen.queryByText('More about your business')).toBeNull();
    expect(screen.queryByLabelText('How often you file GST/HST')).toBeNull();
    expect(screen.queryByRole('checkbox', { name: /Quick Method/ })).toBeNull();
    expect(screen.queryByRole('checkbox', { name: /taxable/ })).toBeNull();
    expect(screen.queryByLabelText(/year ends/)).toBeNull();
    expect(screen.getAllByRole('textbox').length + screen.getAllByRole('combobox').length).toBe(3);
  });

  it('accepts a GST/HST number typed with hyphens and spaces', async () => {
    fetchMock.mockResolvedValue(new Response(JSON.stringify({ id: 'c1' }), { status: 201, headers: { 'content-type': 'application/json' } }));
    renderSetup();
    fireEvent.change(screen.getByLabelText('Business name'), { target: { value: 'Maple Plumbing' } });
    fireEvent.change(province(), { target: { value: 'ON' } });
    fireEvent.click(registered());
    fireEvent.change(screen.getByLabelText(/GST\/HST number/), { target: { value: '123-456-789 rt-0001' } });
    fireEvent.change(screen.getByLabelText(/Registered from/), { target: { value: '2026-01-01' } });
    fireEvent.click(screen.getByRole('button', { name: 'Start using Chalkbook' }));
    await waitFor(() => expect(fetchMock).toHaveBeenCalled());
    expect(JSON.parse(fetchMock.mock.calls[0][1].body).gstNumber).toBe('123456789RT0001');
  });

  it('a registered business must give its GST/HST number', () => {
    renderSetup();
    fireEvent.change(screen.getByLabelText('Business name'), { target: { value: 'Maple Plumbing' } });
    fireEvent.change(province(), { target: { value: 'ON' } });
    fireEvent.click(registered());
    fireEvent.change(screen.getByLabelText(/Registered from/), { target: { value: '2026-01-01' } });
    fireEvent.click(screen.getByRole('button', { name: 'Start using Chalkbook' }));
    expect(screen.getByLabelText(/GST\/HST number/).getAttribute('aria-invalid')).toBe('true');
    expect(fetchMock).not.toHaveBeenCalled();
  });

  it('shows a connected error and does not post without a name', async () => {
    renderSetup();
    fireEvent.click(screen.getByRole('button', { name: 'Start using Chalkbook' }));
    const name = screen.getByLabelText('Business name');
    expect(name.getAttribute('aria-invalid')).toBe('true');
    const err = document.getElementById(name.getAttribute('aria-describedby')!.split(' ')[0]);
    expect(err?.textContent).toBe('Enter your business name.');
    expect(fetchMock).not.toHaveBeenCalled();
  });

  it('posts the company and goes to the Overview', async () => {
    fetchMock.mockResolvedValue(new Response(JSON.stringify({ id: 'c1' }), { status: 201, headers: { 'content-type': 'application/json' } }));
    renderSetup();
    fireEvent.change(screen.getByLabelText('Business name'), { target: { value: 'Maple Plumbing' } });
    fireEvent.change(province(), { target: { value: 'NS' } });
    fireEvent.click(registered());
    fireEvent.change(screen.getByLabelText(/GST\/HST number/), { target: { value: '123456789RT0001' } });
    fireEvent.change(screen.getByLabelText(/Registered from/), { target: { value: '2026-01-01' } });
    fireEvent.click(screen.getByRole('button', { name: 'Start using Chalkbook' }));
    await waitFor(() => expect(screen.getByText('Home page')).toBeTruthy());
    const [path, init] = fetchMock.mock.calls[0];
    expect(path).toBe('/api/company');
    expect(init.method).toBe('POST');
    expect(JSON.parse(init.body)).toEqual({
      name: 'Maple Plumbing', province: 'NS', gstRegistered: true, gstNumber: '123456789RT0001', gstRegisteredFrom: '2026-01-01',
    });
  });

  it('shows a field error from the server next to that field', async () => {
    fetchMock.mockResolvedValue(new Response(JSON.stringify({ error: 'invalid_input', field: 'gstNumber' }), { status: 422, headers: { 'content-type': 'application/json' } }));
    renderSetup();
    fireEvent.change(screen.getByLabelText('Business name'), { target: { value: 'Maple Plumbing' } });
    fireEvent.click(registered());
    fireEvent.change(screen.getByLabelText(/GST\/HST number/), { target: { value: '123' } });
    fireEvent.change(screen.getByLabelText(/Registered from/), { target: { value: '2026-01-01' } });
    fireEvent.click(screen.getByRole('button', { name: 'Start using Chalkbook' }));
    await waitFor(() => expect(screen.getByLabelText(/GST\/HST number/).getAttribute('aria-invalid')).toBe('true'));
  });
});
