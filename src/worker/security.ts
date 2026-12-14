import { createMiddleware } from 'hono/factory';

// Paths under /api that take bearer tokens instead of cookies and so skip the Origin check.
// The MCP endpoint and the OAuth token routes will be listed here when they exist. Keep it empty
// until then: an exemption is a hole in the CSRF defence.
export const ORIGIN_EXEMPT_PATHS: readonly string[] = [];

function originExempt(path: string): boolean {
  return ORIGIN_EXEMPT_PATHS.some((p) => path === p || path.startsWith(`${p}/`));
}

// The one definition of the HTML security headers. src/web/public/_headers (served with the
// static assets) must carry the same values; tests/security.test.ts checks that they match.
export const CSP =
  "default-src 'self'; img-src 'self' data: blob:; style-src 'self' 'unsafe-inline'; frame-ancestors 'none'";
export const HTML_SECURITY_HEADERS: Readonly<Record<string, string>> = {
  'Content-Security-Policy': CSP,
  'X-Content-Type-Options': 'nosniff',
  'Referrer-Policy': 'no-referrer',
};

// Cookie-based writes must come from our own pages: Origin has to equal the request's origin.
// A missing Origin is refused, since a browser sends it on every cross-site write.
export const originCheck = createMiddleware(async (c, next) => {
  const url = new URL(c.req.url);
  // The router matches on the percent-decoded path, so "/%61pi/x" would be routed as "/api/x".
  // An encoded first segment is never legitimate here: refuse it before anything else.
  if (url.pathname.split('/')[1]?.includes('%')) return c.json({ error: 'bad_path' }, 400);
  const method = c.req.method;
  // c.req.path is the same decoded path the router uses.
  if (method !== 'GET' && method !== 'HEAD' && c.req.path.startsWith('/api/') && !originExempt(c.req.path)) {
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
  for (const [k, v] of Object.entries(HTML_SECURITY_HEADERS)) res.headers.set(k, v);
  c.res = res;
});
