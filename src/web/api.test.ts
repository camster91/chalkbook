import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { api, ApiError, errorMessage, setNavigator, upload } from './api';

const fetchMock = vi.fn();
const go = vi.fn();
const json = (status: number, body: unknown) =>
  new Response(JSON.stringify(body), { status, headers: { 'content-type': 'application/json' } });

beforeEach(() => {
  fetchMock.mockReset();
  go.mockReset();
  vi.stubGlobal('fetch', fetchMock);
  setNavigator(go);
});
afterEach(() => vi.unstubAllGlobals());

describe('api', () => {
  it('returns parsed JSON and sends same-origin credentials, JSON bodies as JSON', async () => {
    fetchMock.mockResolvedValue(json(200, { ok: true }));
    expect(await api('/api/x', { method: 'POST', body: { a: 1 } })).toEqual({ ok: true });
    const [, init] = fetchMock.mock.calls[0];
    expect(init.credentials).toBe('same-origin');
    expect(init.body).toBe('{"a":1}');
    expect(new Headers(init.headers).get('content-type')).toBe('application/json');
  });

  it('throws ApiError with status, error and field', async () => {
    fetchMock.mockResolvedValue(json(422, { error: 'invalid_input', field: 'name' }));
    const err = await api('/api/x').catch((e) => e);
    expect(err).toBeInstanceOf(ApiError);
    expect(err).toMatchObject({ status: 422, error: 'invalid_input', field: 'name' });
  });

  it('401 goes to /signin, 409 needs_company goes to /setup', async () => {
    fetchMock.mockResolvedValueOnce(json(401, { error: 'unauthorized' }));
    await expect(api('/api/x')).rejects.toBeInstanceOf(ApiError);
    expect(go).toHaveBeenLastCalledWith('/signin');
    fetchMock.mockResolvedValueOnce(json(409, { error: 'needs_company' }));
    await expect(api('/api/x')).rejects.toBeInstanceOf(ApiError);
    expect(go).toHaveBeenLastCalledWith('/setup');
    fetchMock.mockResolvedValueOnce(json(409, { error: 'locked' }));
    await expect(api('/api/x')).rejects.toMatchObject({ status: 409, error: 'locked' });
    expect(go).toHaveBeenCalledTimes(2);
  });

  it('a network failure is an ApiError with status 0', async () => {
    fetchMock.mockRejectedValue(new TypeError('offline'));
    await expect(api('/api/x')).rejects.toMatchObject({ status: 0, error: 'network' });
  });

  it('errorMessage shows the server sentence when there is one, and says not found plainly', () => {
    expect(errorMessage(new ApiError(422, 'gst_number_required', 'gstNumber', { message: 'Add your GST/HST number in Settings.' }))).toBe(
      'Add your GST/HST number in Settings.',
    );
    expect(errorMessage(new ApiError(404, 'not_found'))).toMatch(/could not find/);
    expect(errorMessage(new ApiError(500, 'x'))).toBe('Something went wrong. Try again.');
  });
});

describe('upload', () => {
  it('sends the file as it is, and handles 401 and errors like api()', async () => {
    fetchMock.mockResolvedValueOnce(json(200, { ok: true }));
    const file = new Blob(['x'], { type: 'image/png' });
    expect(await upload('/api/company/logo', file, 'image/png')).toEqual({ ok: true });
    const [, init] = fetchMock.mock.calls[0];
    expect(init.method).toBe('PUT');
    expect(init.body).toBe(file);
    expect(new Headers(init.headers).get('content-type')).toBe('image/png');
    fetchMock.mockResolvedValueOnce(json(401, { error: 'unauthorized' }));
    await expect(upload('/api/company/logo', file, 'image/png')).rejects.toBeInstanceOf(ApiError);
    expect(go).toHaveBeenLastCalledWith('/signin');
    fetchMock.mockResolvedValueOnce(json(429, { error: 'slow_down' }));
    expect(errorMessage(await upload('/api/company/logo', file, 'image/png').catch((e) => e))).toMatch(/Too many changes/);
  });
});
