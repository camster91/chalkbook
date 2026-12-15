import { cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { DownloadLink } from './DownloadLink';

afterEach(() => {
  cleanup();
  vi.unstubAllGlobals();
  vi.restoreAllMocks();
});

describe('DownloadLink', () => {
  it('checks the download first and says so on screen when it would fail', async () => {
    vi.stubGlobal('fetch', vi.fn(async () => new Response(null, { status: 500 })));
    render(<DownloadLink href="/api/export/all">Download</DownloadLink>);
    fireEvent.click(screen.getByRole('link', { name: 'Download' }));
    await waitFor(() => expect(screen.getByRole('alert').textContent).toMatch(/could not be downloaded/));
    expect((fetch as unknown as { mock: { calls: [string, RequestInit][] } }).mock.calls[0][1].method).toBe('HEAD');
  });

  it('starts the real download when the check passes', async () => {
    vi.stubGlobal('fetch', vi.fn(async () => new Response(null, { status: 200 })));
    const clicked = vi.spyOn(HTMLAnchorElement.prototype, 'click').mockImplementation(() => {});
    render(<DownloadLink href="/api/export/all">Download</DownloadLink>);
    fireEvent.click(screen.getByRole('link', { name: 'Download' }));
    await waitFor(() => expect(clicked).toHaveBeenCalled());
    expect(screen.queryByRole('alert')).toBeNull();
  });
});
