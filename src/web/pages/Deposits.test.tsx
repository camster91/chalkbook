import { cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react';
import { MemoryRouter } from 'react-router';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { Deposits } from './Deposits';

const json = (status: number, body: unknown) => new Response(JSON.stringify(body), { status, headers: { 'content-type': 'application/json' } });
const posted: unknown[] = [];

beforeEach(() => {
  posted.length = 0;
  vi.stubGlobal('fetch', vi.fn(async (url: string, init?: RequestInit) => {
    const path = url.split('?')[0];
    if (init?.method === 'POST') {
      posted.push(JSON.parse(String(init.body)));
      return json(201, {});
    }
    if (path === '/api/contacts') return json(200, [{ id: 'c1', name: 'Sarah Thompson', type: 'client' }]);
    if (path === '/api/jobs') return json(200, [{ id: 'j1', name: 'Kitchen', clientId: 'c1', province: 'ON', status: 'quoted', profitCents: 0 }]);
    return json(200, []);
  }));
});
afterEach(() => {
  cleanup();
  vi.unstubAllGlobals();
});

describe('Record a deposit', () => {
  it('offers the client’s jobs, so two deposits for one client can be told apart', async () => {
    render(<MemoryRouter><Deposits /></MemoryRouter>);
    fireEvent.click(await screen.findByRole('button', { name: /Record deposit/ }));
    await waitFor(() => expect(screen.getByRole('option', { name: 'Sarah Thompson' })).toBeTruthy());
    expect(screen.queryByLabelText('Job (optional)')).toBeNull();
    fireEvent.change(screen.getByLabelText('Client'), { target: { value: 'c1' } });
    await waitFor(() => expect(screen.getByLabelText('Job (optional)')).toBeTruthy());
    fireEvent.change(screen.getByLabelText('Job (optional)'), { target: { value: 'j1' } });
    fireEvent.change(screen.getByLabelText('Amount (CAD)'), { target: { value: '500' } });
    fireEvent.click(screen.getAllByRole('button', { name: 'Record deposit' }).at(-1)!);
    await waitFor(() => expect(posted).toEqual([expect.objectContaining({ clientId: 'c1', jobId: 'j1', amountCents: 50000 })]));
  });
});

describe('Apply a deposit', () => {
  const dep = { id: 'p1', clientId: 'c1', jobId: null, amountCents: 5000, receivedDate: '2026-12-01', method: 'cash', appliedDocumentId: null, enteredBy: 'user', confirmedAt: 'x' };
  const inv = { id: 'd1', kind: 'invoice', number: 'INV-0001', status: 'sent', clientId: 'c1', balanceCents: 11300, totalCents: 11300 };

  it('applies to the invoice shown even when the invoices load after the dialog opens', async () => {
    let releaseInvoices: () => void = () => {};
    const invoicesReady = new Promise<void>((r) => (releaseInvoices = r));
    vi.stubGlobal('fetch', vi.fn(async (url: string, init?: RequestInit) => {
      const path = url.split('?')[0];
      if (init?.method === 'POST') {
        posted.push({ url, ...JSON.parse(String(init.body)) });
        return json(200, {});
      }
      if (path === '/api/deposits') return json(200, [dep]);
      if (path === '/api/contacts') return json(200, [{ id: 'c1', name: 'Sarah Thompson', type: 'client' }]);
      if (path === '/api/documents') {
        await invoicesReady;
        return json(200, [inv]);
      }
      return json(200, []);
    }));
    render(<MemoryRouter><Deposits /></MemoryRouter>);
    fireEvent.click(await screen.findByRole('button', { name: /Apply/ }));
    releaseInvoices();
    await waitFor(() => expect(screen.getByRole('option', { name: /INV-0001/ })).toBeTruthy());
    fireEvent.click(screen.getByRole('button', { name: 'Apply deposit' }));
    await waitFor(() => expect(posted).toEqual([expect.objectContaining({ url: '/api/deposits/p1/apply', documentId: 'd1' })]));
  });

  it('says so when the client names cannot be loaded, instead of showing "Client"', async () => {
    vi.stubGlobal('fetch', vi.fn(async (url: string) => {
      const path = url.split('?')[0];
      if (path === '/api/deposits') return json(200, [dep]);
      if (path === '/api/contacts') return json(500, { error: 'x' });
      return json(200, []);
    }));
    render(<MemoryRouter><Deposits /></MemoryRouter>);
    await waitFor(() => expect(screen.getByRole('button', { name: 'Try again' })).toBeTruthy());
  });
});
