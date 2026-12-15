import { cleanup, fireEvent, render, screen, waitFor, within } from '@testing-library/react';
import { MemoryRouter } from 'react-router';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { ToConfirm } from './ToConfirm';

const json = (status: number, body: unknown) =>
  new Response(JSON.stringify(body), { status, headers: { 'content-type': 'application/json' } });
const ITEMS = [
  { kind: 'expense', id: 'e1', date: '2026-12-09', title: 'Home Depot', amountCents: 45200, enteredBy: 'ai', createdAt: null },
  { kind: 'document', id: 'd1', date: '2026-12-08', title: 'Invoice INV-0004 for Aspen Law', amountCents: 113000, enteredBy: 'ai', createdAt: null },
  { kind: 'trip', id: 't1', date: '2026-12-01', title: 'Supplier run', amountCents: null, enteredBy: 'ai', createdAt: null },
];
const posts: unknown[] = [];
let left = ITEMS;

beforeEach(() => {
  posts.length = 0;
  left = ITEMS;
  vi.stubGlobal('fetch', vi.fn(async (url: string, init?: RequestInit) => {
    if (url === '/api/confirm') {
      const body = JSON.parse(String(init!.body));
      posts.push(body);
      left = [];
      return json(200, { confirmed: body.items.length });
    }
    if (url === '/api/unconfirmed') return json(200, left);
    return json(200, []);
  }));
});
afterEach(() => {
  cleanup();
  vi.unstubAllGlobals();
});

const renderIt = () => render(<MemoryRouter><ToConfirm /></MemoryRouter>);

describe('AI entries to check', () => {
  it('groups rows by kind with links, and never uses the word review', async () => {
    renderIt();
    await waitFor(() => expect(screen.getByText('Home Depot')).toBeTruthy());
    expect(screen.getByRole('heading', { name: 'Expenses' })).toBeTruthy();
    expect(screen.getByRole('heading', { name: 'Invoices and quotes' })).toBeTruthy();
    expect(screen.getByRole('heading', { name: 'Trips' })).toBeTruthy();
    expect(screen.getByRole('link', { name: 'Home Depot' }).getAttribute('href')).toBe('/expenses/e1');
    expect(screen.getByRole('link', { name: 'Invoice INV-0004 for Aspen Law' }).getAttribute('href')).toBe('/invoices/d1');
    expect(document.body.textContent).not.toMatch(/review/i);
  });

  it('OK all asks first, then sends every item in one request', async () => {
    renderIt();
    fireEvent.click(await screen.findByRole('button', { name: 'OK all' }));
    expect(posts).toHaveLength(0);
    const dialog = screen.getByRole('dialog');
    fireEvent.click(within(dialog).getByRole('button', { name: 'OK all 3' }));
    await waitFor(() => expect(posts).toHaveLength(1));
    expect(posts[0]).toEqual({
      items: [
        { kind: 'expense', id: 'e1' },
        { kind: 'document', id: 'd1' },
        { kind: 'trip', id: 't1' },
      ],
    });
    await waitFor(() => expect(screen.getByText(/Nothing to check/)).toBeTruthy());
  });

  it('OK on one row sends only that item', async () => {
    renderIt();
    await screen.findByText('Supplier run');
    fireEvent.click(screen.getByRole('button', { name: 'OK Supplier run' }));
    fireEvent.click(within(screen.getByRole('dialog')).getByRole('button', { name: 'OK it' }));
    await waitFor(() => expect(posts).toEqual([{ items: [{ kind: 'trip', id: 't1' }] }]));
  });
});
