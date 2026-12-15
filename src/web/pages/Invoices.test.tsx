import { cleanup, fireEvent, render, screen, waitFor, within } from '@testing-library/react';
import { MemoryRouter } from 'react-router';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { Invoices } from './Invoices';

const json = (body: unknown) => new Response(JSON.stringify(body), { status: 200, headers: { 'content-type': 'application/json' } });
const row = (id: string, clientName: string, displayStatus: string, totalCents: number, dueDate: string) => ({
  id, kind: 'invoice', number: `INV-${id}`, status: 'sent', displayStatus, clientId: `c-${id}`, clientName, jobId: null,
  issueDate: '2026-11-01', dueDate, subtotalCents: totalCents, taxCents: 0, totalCents, paidCents: 0, balanceCents: totalCents,
  enteredBy: 'user', confirmedAt: '2026-11-01T00:00:00Z',
});
const ROWS = [
  row('0001', 'Birch Dental', 'Overdue', 50000, '2026-11-20'),
  row('0002', 'Cedar Cafe', 'Pending', 20000, '2027-01-05'),
  row('0003', 'Aspen Law', 'Overdue', 90000, '2026-12-01'),
  { ...row('0004', 'Dogwood Inn', 'Paid', 10000, '2026-11-30'), status: 'paid' },
];

const urls: string[] = [];
beforeEach(() => {
  urls.length = 0;
  vi.stubGlobal('fetch', vi.fn(async (url: string) => {
    urls.push(url);
    const u = new URL(url, 'http://x');
    if (u.pathname !== '/api/documents') return json([]);
    const rows = [...ROWS];
    // The server sorts by integer cents.
    if (u.searchParams.get('sort') === 'amount') {
      rows.sort((a, b) => a.totalCents - b.totalCents);
      if (u.searchParams.get('dir') === 'desc') rows.reverse();
    }
    return json(rows);
  }));
});
afterEach(() => {
  cleanup();
  vi.unstubAllGlobals();
});

const clientsInTable = () =>
  within(screen.getByRole('table')).getAllByRole('row').slice(1).map((r) => within(r).getAllByRole('cell')[1].textContent);

describe('Invoices', () => {
  it('one Show list replaces the status chips: Unpaid, Overdue, Paid, then All again', async () => {
    render(<MemoryRouter initialEntries={['/invoices']}><Invoices /></MemoryRouter>);
    await waitFor(() => expect(clientsInTable()).toHaveLength(4));
    expect(screen.queryByRole('button', { name: 'Overdue' })).toBeNull();
    const show = screen.getByLabelText('Show');
    fireEvent.change(show, { target: { value: 'overdue' } });
    expect(clientsInTable().sort()).toEqual(['Aspen Law', 'Birch Dental']);
    expect(screen.getByRole('status').textContent).toMatch(/2 invoices/);
    fireEvent.change(show, { target: { value: 'unpaid' } });
    expect(clientsInTable().sort()).toEqual(['Aspen Law', 'Birch Dental', 'Cedar Cafe']);
    fireEvent.change(show, { target: { value: 'paid' } });
    expect(clientsInTable()).toEqual(['Dogwood Inn']);
    fireEvent.change(show, { target: { value: 'all' } });
    expect(clientsInTable()).toHaveLength(4);
  });

  it('sorts by amount on the server, in integer cents, both ways', async () => {
    render(<MemoryRouter initialEntries={['/invoices']}><Invoices /></MemoryRouter>);
    await waitFor(() => expect(clientsInTable()).toHaveLength(4));
    fireEvent.click(screen.getByRole('button', { name: /Amount/ }));
    await waitFor(() => expect(clientsInTable()).toEqual(['Dogwood Inn', 'Cedar Cafe', 'Birch Dental', 'Aspen Law']));
    expect(urls.some((u) => u.includes('sort=amount') && u.includes('dir=asc'))).toBe(true);
    expect(screen.getByRole('columnheader', { name: /Amount/ }).getAttribute('aria-sort')).toBe('ascending');
    fireEvent.click(screen.getByRole('button', { name: /Amount/ }));
    await waitFor(() => expect(clientsInTable()).toEqual(['Aspen Law', 'Birch Dental', 'Cedar Cafe', 'Dogwood Inn']));
    expect(screen.getByRole('columnheader', { name: /Amount/ }).getAttribute('aria-sort')).toBe('descending');
  });
});

describe('a new invoice made from the register', () => {
  it('shows up in the list after Save draft, with no page reload', async () => {
    const made = row('0005', 'Elm Bakery', 'Draft', 11300, '2027-01-09');
    let rows = [...ROWS];
    vi.stubGlobal('fetch', vi.fn(async (url: string, init?: RequestInit) => {
      const u = new URL(url, 'http://x');
      const method = init?.method ?? 'GET';
      if (u.pathname === '/api/contacts') return json([{ id: 'c1', name: 'Elm Bakery', type: 'client', province: 'ON', country: 'CA' }]);
      if (u.pathname === '/api/documents/preview') return json({ taxLabel: 'HST', taxBp: 1300, subtotalCents: 10000, taxCents: 1300, totalCents: 11300 });
      if (u.pathname === '/api/documents' && method === 'POST') {
        rows = [...rows, made];
        return new Response(JSON.stringify({ ...made, lines: [], payments: [] }), { status: 201, headers: { 'content-type': 'application/json' } });
      }
      if (u.pathname === '/api/documents') return json(rows);
      return json([]);
    }));
    render(<MemoryRouter initialEntries={['/invoices']}><Invoices /></MemoryRouter>);
    await waitFor(() => expect(clientsInTable()).toHaveLength(4));
    fireEvent.click(screen.getAllByRole('button', { name: 'New invoice' })[0]);
    await waitFor(() => expect(screen.getByRole('option', { name: 'Elm Bakery' })).toBeTruthy());
    fireEvent.change(screen.getByLabelText('Client'), { target: { value: 'c1' } });
    fireEvent.change(screen.getByLabelText('Description'), { target: { value: 'Shelves' } });
    fireEvent.change(screen.getByLabelText('Unit price'), { target: { value: '100' } });
    fireEvent.click(screen.getByRole('button', { name: 'Save draft' }));
    await waitFor(() => expect(clientsInTable()).toContain('Elm Bakery'));
  });
});
