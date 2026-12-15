import { act, cleanup, renderHook, waitFor } from '@testing-library/react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { useLoad } from './hooks';

const json = (body: unknown) => new Response(JSON.stringify(body), { status: 200, headers: { 'content-type': 'application/json' } });
let version = 1;

beforeEach(() => {
  version = 1;
  vi.stubGlobal('fetch', vi.fn(async (url: string) => json({ url, version })));
});
afterEach(() => {
  cleanup();
  vi.unstubAllGlobals();
});

describe('useLoad', () => {
  it('never shows the last path’s data under a new path', async () => {
    const { result, rerender } = renderHook(({ p }: { p: string | null }) => useLoad<{ url: string }>(p), { initialProps: { p: '/a' } });
    await waitFor(() => expect(result.current.data?.url).toBe('/a'));
    rerender({ p: '/b' });
    expect(result.current.data).toBeNull();
    await waitFor(() => expect(result.current.data?.url).toBe('/b'));
  });

  it('closing and reopening the same path waits for fresh data, never the old copy', async () => {
    const { result, rerender } = renderHook(({ p }: { p: string | null }) => useLoad<{ version: number }>(p), { initialProps: { p: '/a' as string | null } });
    await waitFor(() => expect(result.current.data?.version).toBe(1));
    rerender({ p: null });
    expect(result.current.data).toBeNull();
    version = 2;
    rerender({ p: '/a' });
    expect(result.current.data).toBeNull();
    await waitFor(() => expect(result.current.data?.version).toBe(2));
  });

  it('retry keeps showing the data while it loads again, then shows the new data', async () => {
    const { result } = renderHook(() => useLoad<{ version: number }>('/a'));
    await waitFor(() => expect(result.current.data?.version).toBe(1));
    version = 2;
    act(() => result.current.retry());
    expect(result.current.data?.version).toBe(1);
    await waitFor(() => expect(result.current.data?.version).toBe(2));
  });
});
