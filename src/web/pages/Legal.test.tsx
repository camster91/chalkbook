import { cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react';
import { MemoryRouter } from 'react-router';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { App } from '../App';

const json = (status: number, body: unknown) =>
  new Response(JSON.stringify(body), { status, headers: { 'content-type': 'application/json' } });

function mockApi(routes: Record<string, () => Response>) {
  const fn = vi.fn(async (url: string) => (routes[url.split('?')[0]] ?? (() => json(401, { error: 'unauthorized' })))());
  vi.stubGlobal('fetch', fn);
  return fn;
}

const renderAt = (path: string) => render(<MemoryRouter initialEntries={[path]}><App /></MemoryRouter>);
const INFO = { supportEmail: 'help@example.test', privacyContactEmail: 'privacy@example.test' };

afterEach(() => {
  cleanup();
  vi.unstubAllGlobals();
});

describe('Privacy and Terms', () => {
  it('Privacy works signed out, is marked as a draft, and shows the privacy and support contacts', async () => {
    const fetch = mockApi({ '/api/public-info': () => json(200, INFO) });
    renderAt('/privacy');
    expect(screen.getByRole('heading', { name: 'Privacy', level: 1 })).toBeTruthy();
    expect(screen.getByText(/to be reviewed by a lawyer/)).toBeTruthy();
    expect(screen.getByText(/Sprig never stores social insurance numbers/)).toBeTruthy();
    expect(screen.getByText(/may be stored and processed in the United States/)).toBeTruthy();
    expect(screen.getByText(/under your own account with that AI company/)).toBeTruthy();
    await waitFor(() => expect(screen.getByRole('link', { name: 'privacy@example.test' }).getAttribute('href')).toBe('mailto:privacy@example.test'));
    expect(screen.getByRole('link', { name: 'help@example.test' })).toBeTruthy();
    expect(fetch.mock.calls.map((c) => c[0])).not.toContain('/api/me');
    expect(document.body.textContent).not.toMatch(/hosted in Canada|Chalkbook/);
  });

  it('Privacy Questions: with no email set, points to the Help link; with only a support email, uses it', async () => {
    mockApi({ '/api/public-info': () => json(200, { supportEmail: null, privacyContactEmail: null }) });
    renderAt('/privacy');
    await waitFor(() => expect(screen.getByText(/Use the Help link in the app/)).toBeTruthy());
    expect(document.body.textContent).not.toMatch(/contact the person who runs/);
    cleanup();
    mockApi({ '/api/public-info': () => json(200, { supportEmail: 'help@example.test', privacyContactEmail: null }) });
    renderAt('/privacy');
    await waitFor(() => expect(screen.getAllByRole('link', { name: 'help@example.test' }).length).toBeGreaterThan(0));
    expect(screen.queryByText(/Use the Help link in the app/)).toBeNull();
  });

  it('Privacy says what the backup email holds, and names Google sign-in, Turnstile and Admin usage', () => {
    mockApi({ '/api/public-info': () => json(200, INFO) });
    renderAt('/privacy');
    const text = document.body.textContent ?? '';
    expect(text).toMatch(/emails you a copy of all your records, or a sign-in link to download it when your records are larger/);
    expect(text).toMatch(/Google receives the sign-in/);
    expect(text).toMatch(/Cloudflare Turnstile/);
    expect(text).toMatch(/can see company names and how many records each one has/);
  });

  it('Terms works signed out and carries the tool statement', async () => {
    mockApi({ '/api/public-info': () => json(200, { supportEmail: null, privacyContactEmail: null }) });
    renderAt('/terms');
    expect(screen.getByRole('heading', { name: 'Terms of use', level: 1 })).toBeTruthy();
    expect(screen.getByText(/to be reviewed by a lawyer/)).toBeTruthy();
    expect(screen.getByText('Check these numbers before you file. Sprig is a tool, not a licensed accountant.')).toBeTruthy();
  });
});

describe('Sign-in page', () => {
  it('links Privacy and Terms, and shows the support email when set', async () => {
    mockApi({ '/api/auth/options': () => json(200, { google: false }), '/api/public-info': () => json(200, INFO) });
    renderAt('/signin');
    expect(screen.getByRole('link', { name: 'Privacy' }).getAttribute('href')).toBe('/privacy');
    expect(screen.getByRole('link', { name: 'Terms' }).getAttribute('href')).toBe('/terms');
    await waitFor(() => expect(screen.getByRole('link', { name: 'help@example.test' })).toBeTruthy());
  });

  it('says plainly when the sign-in email could not be sent', async () => {
    mockApi({
      '/api/auth/options': () => json(200, { google: false }),
      '/api/public-info': () => json(200, INFO),
      '/api/auth/link': () => json(503, { error: 'email_failed' }),
    });
    renderAt('/signin');
    fireEvent.change(screen.getByLabelText('Email'), { target: { value: 'a@b.ca' } });
    fireEvent.click(screen.getByRole('button', { name: /Email me a sign-in link/ }));
    await waitFor(() => expect(screen.getByRole('alert').textContent).toContain('We could not send the sign-in email'));
    expect(screen.queryByRole('heading', { name: 'Check your email' })).toBeNull();
  });
});
