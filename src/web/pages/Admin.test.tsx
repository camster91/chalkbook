import { cleanup, render, screen } from '@testing-library/react';
import { MemoryRouter } from 'react-router';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { SessionContext } from '../company';
import { Admin } from './Admin';

const json = (status: number, body: unknown) =>
  new Response(JSON.stringify(body), { status, headers: { 'content-type': 'application/json' } });

beforeEach(() => {
  vi.stubGlobal('fetch', vi.fn(async (url: string) => {
    if (url === '/api/admin/settings') return json(200, { admin_email: 'boss@example.test', google_client_secret_set: false, turnstile_secret_set: false });
    if (url === '/api/admin/usage') return json(200, { companyCount: 0, companies: [] });
    return json(200, {});
  }));
});
afterEach(() => {
  cleanup();
  vi.unstubAllGlobals();
});

describe('Admin', () => {
  it('shows the admin email setting with plain help', async () => {
    render(
      <MemoryRouter>
        <SessionContext.Provider value={{ isAdmin: true, setCompany: () => {} }}>
          <Admin />
        </SessionContext.Provider>
      </MemoryRouter>,
    );
    const box = (await screen.findByLabelText('Admin email')) as HTMLInputElement;
    expect(box.value).toBe('boss@example.test');
    expect(screen.getByText(/Only someone who signs in with this email becomes an admin/)).toBeTruthy();
  });

  it('offers a reviewer link for a sample account', async () => {
    render(
      <MemoryRouter>
        <SessionContext.Provider value={{ isAdmin: true, setCompany: () => {} }}>
          <Admin />
        </SessionContext.Provider>
      </MemoryRouter>,
    );
    expect(await screen.findByRole('button', { name: 'Make reviewer link' })).toBeTruthy();
    expect(screen.getByText(/not to anyone’s real books/)).toBeTruthy();
  });
});
