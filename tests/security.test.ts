import { beforeEach, describe, expect, it } from 'vitest';
import { api, get, post, resetAuthState, signUp } from './helpers';

beforeEach(resetAuthState);

describe('Origin check', () => {
  it('a write without an Origin header is 403 bad_origin', async () => {
    const { cookie } = await signUp();
    const res = await api('/api/company', { ...post({ name: 'New' }, cookie, 'PATCH'), origin: null });
    expect(res.status).toBe(403);
    expect(await res.json()).toEqual({ error: 'bad_origin' });
  });

  it('a write with a foreign Origin is 403 bad_origin', async () => {
    const { cookie } = await signUp();
    const init = post({ name: 'New' }, cookie, 'PATCH');
    const res = await api('/api/company', { ...init, headers: { ...(init.headers as object), origin: 'https://evil.test' } });
    expect(res.status).toBe(403);
    expect(await res.json()).toEqual({ error: 'bad_origin' });
  });

  it('an Origin that only starts like ours is refused', async () => {
    const res = await api('/api/auth/link', {
      ...post({ email: 'a@b.ca' }),
      headers: { 'content-type': 'application/json', origin: 'https://x.evil.test' },
    });
    expect(res.status).toBe(403);
  });

  it('the same Origin passes', async () => {
    const { cookie } = await signUp();
    expect((await api('/api/company', post({ name: 'New' }, cookie, 'PATCH'))).status).toBe(200);
  });

  it('applies to the public sign-in routes too, including verify', async () => {
    const link = await api('/api/auth/link', { ...post({ email: 'a@b.ca' }), origin: null });
    expect(link.status).toBe(403);
    const verify = await api('/api/auth/verify', { ...post({ token: '0'.repeat(64) }), origin: null });
    expect(verify.status).toBe(403);
  });

  it('GET and HEAD need no Origin', async () => {
    const { cookie } = await signUp();
    expect((await api('/api/company', get(cookie))).status).toBe(200);
    expect((await api('/api/health', { method: 'HEAD' })).status).toBe(200);
  });

  it('does not touch paths outside /api', async () => {
    const res = await api('/mcp', { method: 'POST', origin: null });
    expect(res.status).not.toBe(403);
  });
});

describe('HTML security headers', () => {
  it('the verify pages carry the three headers', async () => {
    const bad = await api('/api/auth/verify?token=nope');
    expect(bad.headers.get('content-type')).toContain('text/html');
    expect(bad.headers.get('content-security-policy')).toBe(
      "default-src 'self'; img-src 'self' data: blob:; style-src 'self' 'unsafe-inline'; frame-ancestors 'none'",
    );
    expect(bad.headers.get('x-content-type-options')).toBe('nosniff');
    expect(bad.headers.get('referrer-policy')).toBe('no-referrer');
  });

  it('JSON responses do not get a CSP', async () => {
    const res = await api('/api/health');
    expect(res.headers.get('content-security-policy')).toBeNull();
  });
});
