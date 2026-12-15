import { cleanup, fireEvent, render, screen, waitFor, within } from '@testing-library/react';
import { MemoryRouter, Route, Routes } from 'react-router';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { DocumentEditor } from './DocumentEditor';
import { DocumentView } from './DocumentView';

const json = (status: number, body: unknown) =>
  new Response(JSON.stringify(body), { status, headers: { 'content-type': 'application/json' } });

const client = { id: 'c1', name: 'Maple Homes', type: 'client', province: 'ON', country: 'CA' };
const doc = {
  id: 'd1', kind: 'invoice', number: 'INV-0007', status: 'draft', displayStatus: 'Draft', clientId: 'c1',
  clientName: 'Maple Homes', jobId: null, issueDate: '2026-12-10', dueDate: '2027-01-09', taxProvince: 'ON',
  taxLabel: 'HST', taxBp: 1300, subtotalCents: 10000, taxCents: 1301, totalCents: 11301, paidCents: 0,
  balanceCents: 11301, notes: null, publicToken: 'tok123', enteredBy: 'user', confirmedAt: '2026-12-10T00:00:00Z',
  createdAt: '2026-12-10T00:00:00Z',
  lines: [{ description: 'Replace water heater', qtyHundredths: 100, unitCents: 10000, lineCents: 10000 }],
  payments: [],
};

let posted: { url: string; method: string; body: unknown }[] = [];

beforeEach(() => {
  posted = [];
  vi.stubGlobal('fetch', vi.fn(async (url: string, init?: RequestInit) => {
    const path = url.split('?')[0];
    const method = init?.method ?? 'GET';
    if (method !== 'GET') posted.push({ url, method, body: init?.body ? JSON.parse(String(init.body)) : undefined });
    if (path === '/api/contacts') return json(200, [client]);
    if (path === '/api/jobs') return json(200, []);
    if (path === '/api/documents' && method === 'POST') return json(201, doc);
    if (path === '/api/documents/d1' || path === '/api/documents/d2') return json(200, docFor(path));
    return json(200, []);
  }));
});
afterEach(() => {
  cleanup();
  vi.unstubAllGlobals();
});

let sentDoc = doc;
const docFor = (path: string) => (path.endsWith('d2') ? sentDoc : doc);

describe('DocumentEditor', () => {
  it('shows the server’s tax and total after save, not its own preview', async () => {
    render(
      <MemoryRouter>
        <DocumentEditor open kind="invoice" onClose={() => {}} />
      </MemoryRouter>,
    );
    await waitFor(() => expect(screen.getByRole('option', { name: 'Maple Homes' })).toBeTruthy());
    fireEvent.change(screen.getByLabelText('Client'), { target: { value: 'c1' } });
    fireEvent.change(screen.getByLabelText('Description'), { target: { value: 'Replace water heater' } });
    fireEvent.change(screen.getByLabelText('Unit price'), { target: { value: '100' } });

    // The preview is a subtotal estimate only; it never shows tax or a total.
    expect(screen.getByText(/Estimate/)).toBeTruthy();
    expect(screen.queryByText('$13.01')).toBeNull();
    expect(screen.queryByText('$113.01')).toBeNull();

    fireEvent.click(screen.getByRole('button', { name: 'Save draft' }));
    await waitFor(() => expect(screen.getByText('$113.01')).toBeTruthy());
    expect(screen.getByText('$13.01')).toBeTruthy();
    expect(screen.queryByText(/Estimate/)).toBeNull();

    const body = posted.find((p) => p.method === 'POST')!.body as Record<string, unknown>;
    expect(body).toMatchObject({ kind: 'invoice', clientId: 'c1', lines: [{ description: 'Replace water heater', qtyHundredths: 100, unitCents: 10000 }] });
    expect(body).not.toHaveProperty('taxCents');
    expect(body).not.toHaveProperty('totalCents');
  });

  it('shows the GST-only notice for a company in BC', async () => {
    const { CompanyContext } = await import('../company');
    render(
      <MemoryRouter>
        <CompanyContext.Provider value={{ name: 'Coast Co', province: 'BC', timeZone: 'America/Vancouver' } as never}>
          <DocumentEditor open kind="invoice" onClose={() => {}} />
        </CompanyContext.Provider>
      </MemoryRouter>,
    );
    expect(screen.getByText('Sprig does not handle PST or QST yet. Only GST is calculated.')).toBeTruthy();
  });
});

describe('DocumentView', () => {
  const renderView = (id: string) =>
    render(
      <MemoryRouter initialEntries={[`/invoices/${id}`]}>
        <Routes>
          <Route path="/invoices/:id" element={<DocumentView />} />
        </Routes>
      </MemoryRouter>,
    );

  it('a sent invoice has no editable fields and offers Void, Mark paid, Copy client link and Download PDF', async () => {
    sentDoc = { ...doc, id: 'd2', status: 'sent', displayStatus: 'Pending' };
    renderView('d2');
    await waitFor(() => expect(screen.getByRole('heading', { name: /INV-0007/ })).toBeTruthy());
    expect(screen.queryAllByRole('textbox')).toHaveLength(0);
    expect(screen.queryAllByRole('combobox')).toHaveLength(0);
    expect(screen.queryAllByRole('spinbutton')).toHaveLength(0);
    expect(screen.queryByRole('button', { name: 'Edit' })).toBeNull();
    expect(screen.getByRole('button', { name: 'Void' })).toBeTruthy();
    expect(screen.getByRole('button', { name: 'Mark paid' })).toBeTruthy();
    expect(screen.getByRole('button', { name: 'Copy client link' })).toBeTruthy();
    expect(screen.getByRole('link', { name: 'Download PDF' }).getAttribute('href')).toBe('/api/documents/d2/pdf');
    expect(screen.getAllByText('$113.01').length).toBeGreaterThan(0);
  });

  it('Void asks first, naming what will happen, then voids', async () => {
    sentDoc = { ...doc, id: 'd2', status: 'sent', displayStatus: 'Pending' };
    renderView('d2');
    await waitFor(() => expect(screen.getByRole('button', { name: 'Void' })).toBeTruthy());
    fireEvent.click(screen.getByRole('button', { name: 'Void' }));
    const dialog = await screen.findByRole('dialog');
    expect(within(dialog).getByText(/cannot be undone/)).toBeTruthy();
    expect(posted).toHaveLength(0);
    fireEvent.click(within(dialog).getByRole('button', { name: 'Void invoice' }));
    await waitFor(() => expect(posted.some((p) => p.url === '/api/documents/d2/void' && p.method === 'POST')).toBe(true));
  });
});
