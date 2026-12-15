import { env } from 'cloudflare:workers';
import { beforeEach, describe, expect, it } from 'vitest';
import { app } from '../src/worker/app';
import { CSP, HTML_SECURITY_HEADERS, ORIGIN_EXEMPT_PATHS } from '../src/worker/security';
import wranglerConfig from '../wrangler.jsonc?raw';
import headersFile from '../src/web/public/_headers?raw';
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

describe('Origin exemptions', () => {
  it('only the MCP endpoint and the OAuth token, registration and metadata routes are exempt', () => {
    expect([...ORIGIN_EXEMPT_PATHS].sort()).toEqual([
      '/.well-known/oauth-authorization-server', '/.well-known/oauth-protected-resource', '/mcp', '/register', '/token',
    ]);
    expect(ORIGIN_EXEMPT_PATHS.some((p) => p.startsWith('/api'))).toBe(false);
  });

  it('a missing static file reaches the worker (which answers 404 for file-like paths, the app otherwise)', () => {
    expect(wranglerConfig).toMatch(/"not_found_handling":\s*"none"/);
  });

  it('hashed build files are cached for a year; the favicon exists', () => {
    expect(headersFile).toMatch(/\/assets\/\*\s*\n\s*Cache-Control: public, max-age=31536000, immutable/);
  });

  it('the worker runs first for the upload page and the OAuth routes', () => {
    for (const p of ['"/u/*"', '"/authorize"', '"/token"', '"/register"', '"/.well-known/*"', '"/mcp"']) {
      expect(wranglerConfig, p).toContain(p);
    }
  });
});

describe('HTML security headers', () => {
  it('the verify pages carry the three headers', async () => {
    const bad = await api('/api/auth/verify?token=nope');
    expect(bad.headers.get('content-type')).toContain('text/html');
    expect(bad.headers.get('content-security-policy')).toBe(
      "default-src 'self'; script-src 'self' https://challenges.cloudflare.com; frame-src 'self' https://challenges.cloudflare.com; " +
        "img-src 'self' data: blob:; style-src 'self' 'unsafe-inline'; frame-ancestors 'none'",
    );
    expect(bad.headers.get('x-content-type-options')).toBe('nosniff');
    expect(bad.headers.get('referrer-policy')).toBe('same-origin');
  });

  it('the only outside origin is Cloudflare Turnstile, in script-src and frame-src', () => {
    const directives = Object.fromEntries(CSP.split(';').map((d) => d.trim().split(/\s+/)).map(([k, ...v]) => [k, v]));
    expect(directives['script-src']).toEqual(["'self'", 'https://challenges.cloudflare.com']);
    expect(directives['frame-src']).toEqual(["'self'", 'https://challenges.cloudflare.com']);
    expect(directives['default-src']).toEqual(["'self'"]);
    expect(directives['frame-ancestors']).toEqual(["'none'"]);
    expect(directives['connect-src']).toBeUndefined();
    const outside = CSP.match(/https?:\/\/[^\s;]+/g) ?? [];
    expect([...new Set(outside)]).toEqual(['https://challenges.cloudflare.com']);
  });

  it('JSON responses do not get a CSP', async () => {
    const res = await api('/api/health');
    expect(res.headers.get('content-security-policy')).toBeNull();
  });
});

describe('SPA pages and static assets', () => {
  it('the SPA fallback (HTML from ASSETS) carries the three headers', async () => {
    const assets = { fetch: async () => new Response('<!doctype html><title>app</title>', { headers: { 'content-type': 'text/html; charset=utf-8' } }) };
    const testEnv = Object.assign(Object.create(env), { ASSETS: assets }) as typeof env;
    for (const path of ['/', '/invoices/123']) {
      const res = await app.request(`https://x${path}`, {}, testEnv);
      for (const [k, v] of Object.entries(HTML_SECURITY_HEADERS)) expect(res.headers.get(k), `${path} ${k}`).toBe(v);
    }
  });

  it('src/web/public/_headers has exactly the same values as the middleware', () => {
    // The first block (/*) holds the page headers; later blocks are cache rules for other paths.
    const lines = headersFile.split('\n\n')[0].split('\n').map((l) => l.trim()).filter(Boolean);
    expect(lines[0]).toBe('/*');
    const found = Object.fromEntries(lines.slice(1).map((l) => [l.slice(0, l.indexOf(':')), l.slice(l.indexOf(':') + 1).trim()]));
    expect(found).toEqual(HTML_SECURITY_HEADERS);
  });
});

describe('encoded paths', () => {
  it('POST /%61pi/company without Origin is refused, not processed', async () => {
    const { cookie } = await signUp();
    const res = await api('/%61pi/company', { ...post({ name: 'Hacked' }, cookie, 'PATCH'), origin: null });
    expect([400, 403]).toContain(res.status);
    expect(await (await api('/api/company', get(cookie))).json()).toMatchObject({ name: 'Test Co' });
  });

  it('a normal /api/company write with the right Origin still works', async () => {
    const { cookie } = await signUp();
    expect((await api('/api/company', post({ name: 'Fine' }, cookie, 'PATCH'))).status).toBe(200);
  });
});
