import { describe, expect, it } from 'vitest';
import { isChunkLoadError, reloadOnce } from './reload';

const memory = () => {
  const m = new Map<string, string>();
  return { getItem: (k: string) => m.get(k) ?? null, setItem: (k: string, v: string) => void m.set(k, v) } as Storage;
};

describe('reloadOnce', () => {
  it('allows one reload, then refuses again within the window, then allows after it', () => {
    const s = memory();
    expect(reloadOnce(s, 1_000_000)).toBe(true);
    expect(reloadOnce(s, 1_000_000 + 5_000)).toBe(false);
    expect(reloadOnce(s, 1_000_000 + 59_000)).toBe(false);
    expect(reloadOnce(s, 1_000_000 + 61_000)).toBe(true);
  });

  it('never reloads when storage is unavailable (no way to stop a loop)', () => {
    const broken = { getItem: () => { throw new Error('denied'); }, setItem: () => { throw new Error('denied'); } } as unknown as Storage;
    expect(reloadOnce(broken, 1)).toBe(false);
  });
});

describe('isChunkLoadError', () => {
  it('knows the browsers’ wordings for a missing code file', () => {
    expect(isChunkLoadError(new TypeError('Failed to fetch dynamically imported module: https://x/assets/Settings-abc.js'))).toBe(true);
    expect(isChunkLoadError(new TypeError('Importing a module script failed.'))).toBe(true);
    expect(isChunkLoadError(new Error('error loading dynamically imported module'))).toBe(true);
    expect(isChunkLoadError(new Error('Cannot read properties of undefined'))).toBe(false);
    expect(isChunkLoadError('x')).toBe(false);
  });
});
