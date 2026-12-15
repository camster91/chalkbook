import { cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react';
import { MemoryRouter, Route, Routes } from 'react-router';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { Expenses } from './Expenses';

const json = (status: number, body: unknown) =>
  new Response(JSON.stringify(body), { status, headers: { 'content-type': 'application/json' } });
const expense = {
  id: 'e1', jobId: null, paidToContactId: null, expenseDate: '2026-12-03', category: 'materials', totalCents: 45200,
  taxPaidCents: 5200, itcCents: 5200, sellerName: 'Home Depot', sellerGstNumber: null, paidPersonally: false,
  hasReceipt: false, flags: ['needs_gst_number', 'possible_duplicate'], enteredBy: 'ai', confirmedAt: null,
};
const calls: { url: string; method: string }[] = [];

beforeEach(() => {
  calls.length = 0;
  vi.stubGlobal('fetch', vi.fn(async (url: string, init?: RequestInit) => {
    const method = init?.method ?? 'GET';
    calls.push({ url, method });
    const path = url.split('?')[0];
    if (path === '/api/expenses' && method === 'GET') return json(200, [expense]);
    if (path === '/api/expenses' && method === 'POST') return json(201, { ...expense, id: 'e2', flags: [], confirmedAt: 'x' });
    if (path === '/api/expenses/e2/receipt') return json(413, { error: 'storage_full' });
    return json(200, []);
  }));
  vi.stubGlobal('createImageBitmap', vi.fn(async () => ({ width: 3000, height: 4000, close() {} })));
  vi.spyOn(HTMLCanvasElement.prototype, 'getContext').mockImplementation(() => ({ drawImage() {} }) as never);
  vi.spyOn(HTMLCanvasElement.prototype, 'toBlob').mockImplementation((cb) => cb(new Blob(['j'], { type: 'image/jpeg' })));
  URL.createObjectURL = () => 'blob:x';
  URL.revokeObjectURL = () => {};
});
afterEach(() => {
  cleanup();
  vi.unstubAllGlobals();
  vi.restoreAllMocks();
});

const renderIt = () =>
  render(
    <MemoryRouter initialEntries={['/expenses']}>
      <Routes>
        <Route path="/expenses" element={<Expenses />} />
      </Routes>
    </MemoryRouter>,
  );

describe('Expenses', () => {
  it('shows the receipt flags in plain words and the Added by AI badge', async () => {
    renderIt();
    await waitFor(() => expect(screen.getByText('Home Depot')).toBeTruthy());
    expect(screen.getByText('Add the seller’s GST/HST number to claim this tax back.')).toBeTruthy();
    expect(screen.getByText('This looks like a receipt you already entered.')).toBeTruthy();
    expect(screen.getByText('Added by AI')).toBeTruthy();
    expect(screen.getAllByText('$452.00').length).toBeGreaterThan(0);
  });

  it('saves the expense, then uploads the shrunk photo, and says plainly when storage is full', async () => {
    renderIt();
    fireEvent.click(await screen.findByRole('button', { name: /Snap receipt/ }));
    const file = new File(['raw'], 'r.jpg', { type: 'image/jpeg' });
    fireEvent.change(screen.getByLabelText('Receipt photo'), { target: { files: [file] } });
    await waitFor(() => expect(screen.getByAltText('The receipt you chose')).toBeTruthy());
    fireEvent.change(screen.getByLabelText('Total paid (CAD)'), { target: { value: '45.20' } });
    fireEvent.change(screen.getAllByLabelText('Category').at(-1)!, { target: { value: 'fuel' } });
    fireEvent.click(screen.getByRole('button', { name: 'Save expense' }));
    await waitFor(() => expect(screen.getByText(/The expense is saved, but the photo is not/)).toBeTruthy());
    expect(screen.getByText(/receipt storage is full/)).toBeTruthy();
    expect(calls.map((c) => `${c.method} ${c.url.split('?')[0]}`)).toEqual(
      expect.arrayContaining(['POST /api/expenses', 'PUT /api/expenses/e2/receipt']),
    );
  });
});
