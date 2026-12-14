import { createMiddleware } from 'hono/factory';

// Paths under /api that take bearer tokens instead of cookies and so skip the Origin check.
// The MCP endpoint and the OAuth token routes will be listed here when they exist. Keep it empty
// until then: an exemption is a hole in the CSRF defence.
export const ORIGIN_EXEMPT_PATHS: readonly string[] = [];

function originExempt(path: string): boolean {
  return ORIGIN_EXEMPT_PATHS.some((p) => path === p || path.startsWith(`${p}/`));
}

export const CSP =
  "default-src 'self'; img-src 'self' data: blob:; style-src 'self' 'unsafe-inline'; frame-ancestors 'none'";

// Cookie-based writes must come from our own pages: Origin has to equal the request's origin.
// A missing Origin is refused, since a browser sends it on every cross-site write.
export const originCheck = createMiddleware(async (c, next) => {
  const method = c.req.method;
  const url = new URL(c.req.url);
  if (method !== 'GET' && method !== 'HEAD' && url.pathname.startsWith('/api/') && !originExempt(url.pathname)) {
    if (c.req.header('origin') !== url.origin) return c.json({ error: 'bad_origin' }, 403);
  }
  await next();
});

// Every HTML response gets the same three headers, whichever route produced it.
export const htmlHeaders = createMiddleware(async (c, next) => {
  await next();
  if (!(c.res.headers.get('content-type') ?? '').toLowerCase().startsWith('text/html')) return;
  // Responses from other fetchers can have immutable headers, so copy before setting.
  const res = new Response(c.res.body, c.res);
  res.headers.set('Content-Security-Policy', CSP);
  res.headers.set('X-Content-Type-Options', 'nosniff');
  res.headers.set('Referrer-Policy', 'no-referrer');
  c.res = res;
});
