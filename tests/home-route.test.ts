import { env } from 'cloudflare:workers';
import { describe, expect, it } from 'vitest';
import { app } from '../src/worker/app';
import { HTML_SECURITY_HEADERS } from '../src/worker/security';

// A stand-in for the static assets: /home is the marketing page, / the app shell.
const seen: string[] = [];
const assets = {
  fetch: async (req: Request) => {
    const path = new URL(req.url).pathname;
    seen.push(path);
    const html = { 'content-type': 'text/html; charset=utf-8' };
    if (path === '/home') return new Response('<h1>Free bookkeeping for Canadian trades and studios.</h1>', { headers: html });
    if (path === '/') return new Response('<div id="root"></div>', { headers: html });
    return new Response('nope', { status: 404 });
  },
};
const testEnv = Object.assign(Object.create(env), { ASSETS: assets }) as typeof env;
const req = (path: string, init: RequestInit = {}) => app.request(`https://x${path}`, init, testEnv);

describe('GET /', () => {
  it('shows the home page with the HTML security headers when signed out', async () => {
    const res = await req('/');
    expect(res.status).toBe(200);
    expect(await res.text()).toContain('Free bookkeeping for Canadian trades and studios.');
    for (const [k, v] of Object.entries(HTML_SECURITY_HEADERS)) expect(res.headers.get(k), k).toBe(v);
    expect(res.headers.get('cache-control')).toBe('no-store');
  });

  it('shows the app when a session cookie is present', async () => {
    const res = await req('/', { headers: { cookie: 'cb_session=x' } });
    expect(await res.text()).toContain('<div id="root">');
    for (const [k, v] of Object.entries(HTML_SECURITY_HEADERS)) expect(res.headers.get(k), k).toBe(v);
  });

  it('shows the home page when the cookie is only similar to the session cookie', async () => {
    for (const cookie of ['xcb_session=x', 'cb_session_old=x', 'cb_session=']) {
      const res = await req('/', { headers: { cookie } });
      expect(await res.text(), cookie).toContain('Free bookkeeping');
    }
  });

  it('adds Vary: Cookie to the app shell', async () => {
    const res = await req('/', { headers: { cookie: 'cb_session=x' } });
    expect(res.headers.get('vary')?.toLowerCase()).toContain('cookie');
  });

  it('HEAD / with a cookie gets the app shell', async () => {
    const res = await req('/', { method: 'HEAD', headers: { cookie: 'cb_session=x' } });
    expect(res.status).toBe(200);
    expect(seen.at(-1)).toBe('/');
  });

  it('does not pass the conditional headers on to the home page', async () => {
    let got: Request | undefined;
    const real = assets.fetch;
    assets.fetch = async (r: Request) => ((got = r), new Response(null, { status: 304 }));
    let res: Response;
    try {
      res = await req('/', { headers: { 'if-none-match': '"abc"', 'if-modified-since': 'Mon, 01 Jan 2024 00:00:00 GMT' } });
    } finally {
      assets.fetch = real;
    }
    expect(got?.headers.get('if-none-match')).toBeNull();
    expect(got?.headers.get('if-modified-since')).toBeNull();
    expect(res.headers.get('cache-control')).toBe('no-store');
  });

  it('HEAD / is 200 signed out', async () => {
    const res = await req('/', { method: 'HEAD' });
    expect(res.status).toBe(200);
    expect(res.headers.get('content-security-policy')).toBe(HTML_SECURITY_HEADERS['Content-Security-Policy']);
  });
});

describe('the fallback is unchanged', () => {
  it('an app route gets the app shell', async () => {
    const res = await req('/invoices');
    expect(res.status).toBe(200);
    expect(await res.text()).toContain('<div id="root">');
  });

  it('a missing file is a text 404', async () => {
    const res = await req('/nope.png');
    expect(res.status).toBe(404);
    expect(res.headers.get('content-type')).toContain('text/plain');
  });
});
