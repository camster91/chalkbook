import { cleanup, render, screen, waitFor } from '@testing-library/react';
import { MemoryRouter } from 'react-router';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { App } from './App';

const json = (status: number, body: unknown) =>
  new Response(JSON.stringify(body), { status, headers: { 'content-type': 'application/json' } });

function mockApi(routes: Record<string, () => Response>) {
  vi.stubGlobal('fetch', vi.fn(async (url: string) => (routes[url.split('?')[0]] ?? (() => json(200, [])))()));
}

const renderAt = (path: string) => render(<MemoryRouter initialEntries={[path]}><App /></MemoryRouter>);

afterEach(() => {
  cleanup();
  vi.unstubAllGlobals();
});

describe('App routes', () => {
  it('a signed-out visit goes to the sign-in page', async () => {
    mockApi({ '/api/me': () => json(200, { signedIn: false }), '/api/auth/options': () => json(200, { google: false }) });
    renderAt('/');
    await waitFor(() => expect(screen.getByRole('heading', { name: 'Sign in to Chalkbook' })).toBeTruthy());
    expect(screen.queryByRole('button', { name: 'Sign in with Google' })).toBeNull();
    expect(screen.queryByRole('link', { name: 'Sign in with Google' })).toBeNull();
  });

  it('Start free opens the sign-in page worded for someone new', async () => {
    mockApi({ '/api/auth/options': () => json(200, { google: true }) });
    renderAt('/signin?new=1');
    await waitFor(() => expect(screen.getByRole('link', { name: 'Continue with Google' })).toBeTruthy());
    expect(screen.getByRole('heading', { name: 'Start free with your email' })).toBeTruthy();
    expect(screen.getByRole('button', { name: 'Email me my link' })).toBeTruthy();
    expect(screen.queryByText(/Sign in to/)).toBeNull();
    expect(document.title).toMatch(/^Start free/);
  });

  it('after deleting the account, sign-in says so', async () => {
    mockApi({ '/api/me': () => json(200, { signedIn: false }), '/api/auth/options': () => json(200, { google: false }) });
    renderAt('/signin?deleted=1');
    await waitFor(() => expect(screen.getByText('Your account and everything in it were deleted.')).toBeTruthy());
  });

  it('a signed-in person with no company goes to setup', async () => {
    mockApi({ '/api/me': () => json(200, { signedIn: true, id: 'u', email: 'a@b.ca', companyId: null, isAdmin: false }) });
    renderAt('/');
    await waitFor(() => expect(screen.getByRole('heading', { name: 'Set up your business' })).toBeTruthy());
  });

  it('Google sign-in shows only when it is set up', async () => {
    mockApi({ '/api/auth/options': () => json(200, { google: true }) });
    renderAt('/signin');
    await waitFor(() => expect(screen.getByRole('link', { name: 'Sign in with Google' }).getAttribute('href')).toBe('/api/auth/google/start'));
  });

  it('an unknown page inside the app shows Page not found; Task 12 pages show their title', async () => {
    mockApi({
      '/api/me': () => json(200, { signedIn: true, id: 'u', email: 'a@b.ca', companyId: 'c', isAdmin: false }),
      '/api/company': () => json(200, { name: 'Maple Plumbing' }),
      '/api/notifications': () => json(200, { items: [], unseen: false }),
    });
    renderAt('/nowhere');
    await waitFor(() => expect(screen.getByRole('heading', { name: 'Page not found' })).toBeTruthy());
    cleanup();
    renderAt('/to-confirm');
    await waitFor(() => expect(screen.getByRole('heading', { name: 'AI entries to check' })).toBeTruthy());
    cleanup();
    renderAt('/jobs');
    await waitFor(() => expect(screen.getByRole('heading', { name: 'Jobs' })).toBeTruthy());
    expect(screen.getByRole('link', { name: 'Jobs' }).getAttribute('aria-current')).toBe('page');
  });

  it('Admin is only for admins: no menu entry and no page for anyone else', async () => {
    mockApi({
      '/api/me': () => json(200, { signedIn: true, id: 'u', email: 'a@b.ca', companyId: 'c', isAdmin: false }),
      '/api/company': () => json(200, { name: 'Maple Plumbing' }),
      '/api/notifications': () => json(200, { items: [], unseen: false }),
    });
    renderAt('/admin');
    await waitFor(() => expect(screen.getByRole('heading', { name: 'Page not found' })).toBeTruthy());
    expect(screen.queryByRole('link', { name: 'Admin' })).toBeNull();
  });
});

describe('Help', () => {
  it('answers five how-do-I questions', async () => {
    mockApi({
      '/api/me': () => json(200, { signedIn: true, id: 'u', email: 'a@b.ca', companyId: 'c', isAdmin: false }),
      '/api/company': () => json(200, { name: 'Maple Plumbing' }),
      '/api/notifications': () => json(200, { items: [], unseen: false }),
      '/api/public-info': () => json(200, { supportEmail: null, privacyContactEmail: null }),
    });
    renderAt('/to-confirm');
    const { fireEvent } = await import('@testing-library/react');
    fireEvent.click(await screen.findByRole('button', { name: 'Help' }));
    for (const q of ['Send an invoice', 'Take a deposit', 'Snap a receipt', 'File GST/HST', 'Give my bookkeeper what they need']) {
      expect(screen.getByText(q)).toBeTruthy();
    }
  });
});
