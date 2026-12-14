import { act, cleanup, fireEvent, render, screen } from '@testing-library/react';
import { MemoryRouter } from 'react-router';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { SearchDialog } from './SearchDialog';

const fetchMock = vi.fn();
beforeEach(() => {
  vi.useFakeTimers();
  fetchMock.mockReset();
  vi.stubGlobal('fetch', fetchMock);
});
afterEach(() => {
  cleanup();
  vi.useRealTimers();
  vi.unstubAllGlobals();
});

const reply = (body: unknown) => new Response(JSON.stringify(body), { status: 200, headers: { 'content-type': 'application/json' } });
const renderIt = () => render(<MemoryRouter><SearchDialog open onClose={() => {}} /></MemoryRouter>);
const type = (v: string) => fireEvent.change(screen.getByLabelText('Client, invoice number, job or expense'), { target: { value: v } });

describe('SearchDialog', () => {
  it('waits 200 ms after typing, then searches once', async () => {
    fetchMock.mockResolvedValue(reply([{ kind: 'invoice', id: 'd1', title: 'INV-0007', subtitle: 'Forma', amountCents: 11300 }]));
    renderIt();
    type('in');
    type('inv');
    await act(async () => vi.advanceTimersByTime(199));
    expect(fetchMock).not.toHaveBeenCalled();
    await act(async () => vi.advanceTimersByTime(1));
    expect(fetchMock).toHaveBeenCalledTimes(1);
    expect(fetchMock.mock.calls[0][0]).toBe('/api/search?q=inv');
    await act(async () => {});
    const link = screen.getByRole('link', { name: /INV-0007/ });
    expect(link.getAttribute('href')).toBe('/invoices/d1');
    expect(link.textContent).toContain('$113.00');
  });

  it('shows "No matches" when nothing is found', async () => {
    fetchMock.mockResolvedValue(reply([]));
    renderIt();
    type('zzz');
    await act(async () => vi.advanceTimersByTime(200));
    await act(async () => {});
    expect(screen.getByText('No matches')).toBeTruthy();
  });
});
