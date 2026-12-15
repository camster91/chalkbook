import { cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react';
import { MemoryRouter, Route, Routes } from 'react-router';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { JobDetail } from './JobDetail';

const json = (status: number, body: unknown) =>
  new Response(JSON.stringify(body), { status, headers: { 'content-type': 'application/json' } });
const job = { id: 'j1', name: 'Bathroom', clientId: 'c1', province: 'ON', address: null, status: 'active', profitCents: 0, incomeCents: 0, costsCents: 0 };
const paid = {
  id: 'd1', kind: 'invoice', number: 'INV-0001', status: 'paid', displayStatus: 'Paid', clientId: 'c1', clientName: 'Ann', jobId: 'j1',
  issueDate: '2026-12-01', dueDate: null, subtotalCents: 100, taxCents: 0, totalCents: 100, paidCents: 100, balanceCents: 0,
  enteredBy: 'user', confirmedAt: 'x',
};
let patches = 0;

beforeEach(() => {
  patches = 0;
  vi.stubGlobal('fetch', vi.fn(async (url: string, init?: RequestInit) => {
    const path = url.split('?')[0];
    if (path === '/api/jobs/j1' && init?.method === 'PATCH') {
      patches++;
      return json(429, { error: 'slow_down' });
    }
    if (path === '/api/jobs/j1') return json(200, job);
    if (path === '/api/documents') return json(200, [paid]);
    if (path === '/api/documents/d1') return json(200, { ...paid, payments: [] });
    return json(200, []);
  }));
});
afterEach(() => {
  cleanup();
  vi.unstubAllGlobals();
});

describe('Mark the job done', () => {
  it('says plainly when it fails, and a double click sends one change', async () => {
    render(
      <MemoryRouter initialEntries={['/jobs/j1']}>
        <Routes>
          <Route path="/jobs/:id" element={<JobDetail />} />
        </Routes>
      </MemoryRouter>,
    );
    const done = await screen.findByRole('button', { name: 'Mark the job done' });
    fireEvent.click(done);
    fireEvent.click(done);
    await waitFor(() => expect(screen.getByText(/Too many changes in a short time/)).toBeTruthy());
    expect(patches).toBe(1);
  });

  it('loads the job’s payments in one request', async () => {
    render(
      <MemoryRouter initialEntries={['/jobs/j1']}>
        <Routes>
          <Route path="/jobs/:id" element={<JobDetail />} />
        </Routes>
      </MemoryRouter>,
    );
    await screen.findByRole('button', { name: 'Mark the job done' });
    await waitFor(() => {
      const urls = (fetch as unknown as { mock: { calls: [string][] } }).mock.calls.map((c) => c[0]);
      expect(urls).toContain('/api/payments?jobId=j1');
      expect(urls).not.toContain('/api/documents/d1');
    });
  });
});
