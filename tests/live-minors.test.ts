// Live review minors: headers on Worker JSON responses, the root protected-resource metadata,
// asset-like unknown paths, and the signed-out /api/me.
import { beforeEach, describe, expect, it } from 'vitest';
import { api, get, resetAuthState, signUp } from './helpers';
import { call, ORIGIN } from './mcp/oauth-helpers';

beforeEach(resetAuthState);

describe('Worker JSON responses', () => {
  it('API, OAuth metadata, token and MCP responses carry nosniff and no-store', async () => {
    for (const path of ['/api/public-info', '/api/health', '/api/nope', '/.well-known/oauth-authorization-server', '/.well-known/oauth-protected-resource/mcp', '/mcp']) {
      const res = await call(path);
      expect(res.headers.get('x-content-type-options'), path).toBe('nosniff');
      expect(res.headers.get('cache-control'), path).toMatch(/no-store/);
    }
    const token = await call('/token', { method: 'POST' });
    expect(token.headers.get('x-content-type-options')).toBe('nosniff');
  });

  it('serves the protected resource metadata at the root path too', async () => {
    const res = await call('/.well-known/oauth-protected-resource');
    expect(res.status).toBe(200);
    expect(await res.json()).toMatchObject({ resource: `${ORIGIN}/mcp`, authorization_servers: [ORIGIN] });
  });
});

describe('unknown paths', () => {
  it('asset-like unknown paths are 404, not the app page', async () => {
    for (const path of ['/favicon.png', '/icon-192.png', '/nope.js', '/assets/missing.css']) {
      const res = await api(path);
      expect(res.status, path).toBe(404);
      expect(res.headers.get('content-type') ?? '', path).not.toMatch(/text\/html/);
      expect(res.headers.get('x-content-type-options'), path).toBe('nosniff');
      expect(res.headers.get('referrer-policy'), path).toBe('same-origin');
      expect(res.headers.get('content-security-policy'), path).toContain("default-src 'self'");
    }
  });
});

describe('GET /api/me', () => {
  it('signed out is 200 { signedIn: false }, so the browser logs no error; signed in returns the user', async () => {
    const out = await api('/api/me');
    expect(out.status).toBe(200);
    expect(await out.json()).toEqual({ signedIn: false });
    const { cookie } = await signUp();
    const me = await (await api('/api/me', get(cookie))).json();
    expect(me).toMatchObject({ signedIn: true, email: expect.any(String) });
    // Every other API path still needs a session.
    expect((await api('/api/company')).status).toBe(401);
  });
});
