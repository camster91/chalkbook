import { cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react';
import { MemoryRouter, Route, Routes, useLocation } from 'react-router';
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
const posted: Record<string, unknown>[] = [];

beforeEach(() => {
  calls.length = 0;
  posted.length = 0;
  vi.stubGlobal('fetch', vi.fn(async (url: string, init?: RequestInit) => {
    const method = init?.method ?? 'GET';
    calls.push({ url, method });
    const path = url.split('?')[0];
    if (path === '/api/expenses' && method === 'GET') return json(200, [expense]);
    if (path === '/api/expenses' && method === 'POST') {
      posted.push(JSON.parse(String(init!.body)));
      return json(201, { ...expense, id: 'e2', flags: [], confirmedAt: 'x' });
    }
    if (path === '/api/expenses/e2/receipt') return json(413, { error: 'storage_full' });
    if (path === '/api/contacts' && method === 'POST') return json(201, { id: 's9', name: 'Mike Drywall', type: 'sub', email: null, phone: null, province: null });
    if (path === '/api/contacts') return json(200, []);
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

  it('always offers Paid to, with Add a subcontractor right there; the Subcontractors category asks for it', async () => {
    renderIt();
    fireEvent.click(await screen.findByRole('button', { name: /Snap receipt/ }));
    const paidTo = () => screen.getByLabelText('Paid to (subcontractor)') as unknown as HTMLSelectElement;
    expect(paidTo()).toBeTruthy();
    fireEvent.change(screen.getAllByLabelText('Category').at(-1)!, { target: { value: 'subcontractors' } });
    expect(screen.getByText(/Choose who you paid/)).toBeTruthy();
    fireEvent.click(screen.getByRole('button', { name: 'Add a subcontractor' }));
    fireEvent.change(screen.getByLabelText('Subcontractor name'), { target: { value: 'Mike Drywall' } });
    fireEvent.click(screen.getByRole('button', { name: 'Add' }));
    await waitFor(() => expect(paidTo().value).toBe('s9'));
    expect(screen.queryByText(/Choose who you paid/)).toBeNull();
    fireEvent.change(screen.getByLabelText('Total paid (CAD)'), { target: { value: '800' } });
    fireEvent.click(screen.getByRole('button', { name: 'Save expense' }));
    await waitFor(() => expect(posted).toHaveLength(1));
    expect(posted[0]).toMatchObject({ category: 'subcontractors', paidToContactId: 's9', totalCents: 80000 });
  });
});

describe('Snap receipt on a phone', () => {
  it('shows photo, total, tax, category and paid to first; date, seller, job and own money under More details', async () => {
    renderIt();
    fireEvent.click(await screen.findByRole('button', { name: /Snap receipt/ }));
    expect(screen.getByLabelText('Total paid (CAD)')).toBeTruthy();
    expect(screen.queryByLabelText('Seller (optional)')).toBeNull();
    expect(screen.queryByLabelText('Date')).toBeNull();
    fireEvent.click(screen.getByRole('button', { name: /More details/ }));
    expect(screen.getByLabelText('Seller (optional)')).toBeTruthy();
    expect(screen.getByLabelText('Date')).toBeTruthy();
    expect(screen.getByRole('checkbox', { name: /my own money/ })).toBeTruthy();
  });
});

describe('reopening an expense after an edit', () => {
  it('shows the saved values, so saving again never undoes the edit', async () => {
    let server = { ...expense, flags: [] as string[], confirmedAt: 'x' };
    vi.stubGlobal('fetch', vi.fn(async (url: string, init?: RequestInit) => {
      const method = init?.method ?? 'GET';
      const path = url.split('?')[0];
      if (path === '/api/expenses' && method === 'GET') return json(200, [server]);
      if (path === '/api/expenses/e1' && method === 'PATCH') {
        server = { ...server, ...JSON.parse(String(init!.body)) };
        return json(200, server);
      }
      if (path === '/api/expenses/e1') return json(200, server);
      return json(200, []);
    }));
    render(
      <MemoryRouter initialEntries={['/expenses']}>
        <Routes>
          <Route path="/expenses" element={<Expenses />} />
          <Route path="/expenses/:id" element={<Expenses />} />
        </Routes>
      </MemoryRouter>,
    );
    fireEvent.click(await screen.findByRole('button', { name: /Home Depot/ }));
    const total = () => screen.getByLabelText('Total paid (CAD)') as HTMLInputElement;
    await waitFor(() => expect(total().value).toBe('452.00'));
    fireEvent.change(total(), { target: { value: '99.00' } });
    fireEvent.click(screen.getByRole('button', { name: 'Save expense' }));
    await waitFor(() => expect(server.totalCents).toBe(9900));
    await waitFor(() => expect(screen.queryByLabelText('Total paid (CAD)')).toBeNull());
    fireEvent.click(await screen.findByRole('button', { name: /Home Depot/ }));
    await waitFor(() => expect(screen.queryByLabelText('Total paid (CAD)')).not.toBeNull());
    expect(total().value).toBe('99.00');
  });
});

describe('changing the month', () => {
  it('never shows the last month’s rows and totals under the new month while it loads', async () => {
    vi.stubGlobal('fetch', vi.fn(async (url: string) => {
      if (url.startsWith('/api/expenses?from=2026-11-01')) return new Promise<Response>(() => {});
      if (url.startsWith('/api/expenses?')) return json(200, [expense]);
      return json(200, []);
    }));
    renderIt();
    fireEvent.change(await screen.findByLabelText('Month'), { target: { value: '2026-12' } });
    await waitFor(() => expect(screen.getByText('Home Depot')).toBeTruthy());
    fireEvent.change(screen.getByLabelText('Month'), { target: { value: '2026-11' } });
    expect(screen.queryByText('Home Depot')).toBeNull();
    expect(screen.queryByText('$452.00')).toBeNull();
  });
});

describe('Add a subcontractor', () => {
  it('a double click adds one subcontractor', async () => {
    renderIt();
    fireEvent.click(await screen.findByRole('button', { name: /Snap receipt/ }));
    fireEvent.click(screen.getByRole('button', { name: 'Add a subcontractor' }));
    fireEvent.change(screen.getByLabelText('Subcontractor name'), { target: { value: 'Mike Drywall' } });
    const add = screen.getByRole('button', { name: 'Add' });
    fireEvent.click(add);
    fireEvent.click(add);
    await waitFor(() => expect((screen.getByLabelText('Paid to (subcontractor)') as unknown as HTMLSelectElement).value).toBe('s9'));
    expect(calls.filter((c) => c.method === 'POST' && c.url === '/api/contacts')).toHaveLength(1);
  });
});

describe('?new=1', () => {
  it('opens Snap receipt once; closing it drops ?new=1 so a refresh does not open it again', async () => {
    let where = '';
    function Where() {
      where = useLocation().search;
      return null;
    }
    render(
      <MemoryRouter initialEntries={['/expenses?new=1']}>
        <Where />
        <Routes>
          <Route path="/expenses" element={<Expenses />} />
        </Routes>
      </MemoryRouter>,
    );
    expect(await screen.findByLabelText('Total paid (CAD)')).toBeTruthy();
    fireEvent.click(screen.getByRole('button', { name: 'Cancel' }));
    await waitFor(() => expect(screen.queryByLabelText('Total paid (CAD)')).toBeNull());
    expect(where).not.toContain('new=1');
  });
});

describe('row names for screen readers', () => {
  it('an expense row is named by seller, date and total, and says when it needs attention', async () => {
    renderIt();
    const row = await screen.findByRole('button', { name: /^Home Depot, .*2026, \$452\.00, needs attention, added by AI$/ });
    expect(row).toBeTruthy();
  });
});
