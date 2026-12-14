import { describe, expect, it } from 'vitest';
import * as entry from '../src/worker/index';

// The Workers runtime treats every named export of the entry module as an entrypoint and refuses
// to start when one is not a handler (a string constant broke startup once). Only default.
describe('worker entry module', () => {
  it('exports only the default handler', () => {
    expect(Object.keys(entry)).toEqual(['default']);
    expect(typeof entry.default.fetch).toBe('function');
    expect(typeof entry.default.scheduled).toBe('function');
  });
});
