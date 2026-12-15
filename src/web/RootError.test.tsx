import { cleanup, render, screen } from '@testing-library/react';
import { createMemoryRouter, RouterProvider } from 'react-router';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import type { RootError as RootErrorType } from './RootError';

// A fresh copy of the module for each test, as after a real page load.
let RootError: typeof RootErrorType;
beforeEach(async () => {
  vi.resetModules();
  ({ RootError } = await import('./RootError'));
});

function Boom({ message }: { message: string }): never {
  throw new TypeError(message);
}
const renderWith = (message: string) =>
  render(
    <RouterProvider router={createMemoryRouter([{ path: '/', element: <Boom message={message} />, errorElement: <RootError /> }])} />,
  );

const reload = vi.fn();
beforeEach(() => {
  sessionStorage.clear();
  reload.mockReset();
  vi.stubGlobal('location', { ...window.location, reload });
  vi.spyOn(console, 'error').mockImplementation(() => {});
  vi.spyOn(console, 'warn').mockImplementation(() => {});
});
afterEach(() => {
  cleanup();
  vi.unstubAllGlobals();
  vi.restoreAllMocks();
});

describe('RootError', () => {
  it('a missing code file reloads once by itself, then shows Reload instead of looping', async () => {
    renderWith('Failed to fetch dynamically imported module: /assets/Settings-old.js');
    expect(reload).toHaveBeenCalledTimes(1);
    expect(screen.getByRole('heading', { name: /Updating/ })).toBeTruthy();
    cleanup();
    // The page reloaded (a fresh module) and the file is still missing: no second reload.
    vi.resetModules();
    ({ RootError } = await import('./RootError'));
    renderWith('Failed to fetch dynamically imported module: /assets/Settings-old.js');
    expect(reload).toHaveBeenCalledTimes(1);
    expect(screen.getByRole('heading', { name: 'Something went wrong' })).toBeTruthy();
    expect(screen.getByText(/was updated while this page was open/)).toBeTruthy();
    expect(screen.getByRole('button', { name: 'Reload' })).toBeTruthy();
  });

  it('any other error shows the plain screen, never the router’s raw error', () => {
    renderWith('Cannot read properties of undefined');
    expect(reload).not.toHaveBeenCalled();
    expect(screen.getByRole('heading', { name: 'Something went wrong' })).toBeTruthy();
    expect(document.body.textContent).not.toMatch(/Unexpected Application Error/);
  });
});
