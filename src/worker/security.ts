import { createMiddleware } from 'hono/factory';

// Paths that take bearer tokens or client credentials instead of cookies and so skip the Origin
// check: the MCP endpoint and the OAuth provider's token and client-registration endpoints with
// their .well-known metadata. The provider answers all of these before the Hono app sees the
// request, so the list is the record of what is exempt. Nothing else belongs here: an exemption
// is a hole in the CSRF defence.
export const ORIGIN_EXEMPT_PATHS: readonly string[] = [
  '/mcp',
  '/token',
  '/register',
  '/.well-known/oauth-authorization-server',
  '/.well-known/oauth-protected-resource',
];

// Cookie pages outside /api whose writes need the same Origin check: the OAuth consent page.
export const ORIGIN_CHECKED_PAGES: readonly string[] = ['/authorize'];

function originExempt(path: string): boolean {
  return ORIGIN_EXEMPT_PATHS.some((p) => path === p || path.startsWith(`${p}/`));
}

// The one definition of the HTML security headers. src/web/public/_headers (served with the
// static assets) must carry the same values; tests/security.test.ts checks that they match.
// The only outside origin is Cloudflare Turnstile (script and its frame) for the sign-in check.
export const TURNSTILE_ORIGIN = 'https://challenges.cloudflare.com';
export const CSP =
  `default-src 'self'; script-src 'self' ${TURNSTILE_ORIGIN}; frame-src 'self' ${TURNSTILE_ORIGIN}; ` +
  "img-src 'self' data: blob:; style-src 'self' 'unsafe-inline'; frame-ancestors 'none'";
export const HTML_SECURITY_HEADERS: Readonly<Record<string, string>> = {
  'Content-Security-Policy': CSP,
  'X-Content-Type-Options': 'nosniff',
  // same-origin, not no-referrer: under no-referrer browsers send `Origin: null` on our own form
  // posts (magic-link verify, consent, upload) and originCheck refuses them. Other sites still get
  // no referrer, so /d/ and /u/ tokens never leak.
  'Referrer-Policy': 'same-origin',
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
  const checked = c.req.path.startsWith('/api/') || ORIGIN_CHECKED_PAGES.includes(c.req.path);
  if (method !== 'GET' && method !== 'HEAD' && checked && !originExempt(c.req.path)) {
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
  // Hono's res setter copies the old response's headers over the new one, which would put back a
  // weaker Content-Security-Policy set by the route (the OAuth consent helpers set their own).
  // Clearing it first makes ours win.
  c.res = undefined;
  c.res = res;
});

// Worker responses that are data, not pages (the JSON API, OAuth endpoints and metadata, MCP):
// never sniffed as another type, and never cached unless the route chose its own Cache-Control.
const DATA_PATHS = ['/api/', '/.well-known/', '/mcp', '/token', '/register'];
export function withDataHeaders(path: string, res: Response): Response {
  if (res.status === 101 || !DATA_PATHS.some((p) => path === p || path.startsWith(p))) return res;
  if (res.headers.get('x-content-type-options') && res.headers.get('cache-control')) return res;
  const out = new Response(res.body, res);
  out.headers.set('X-Content-Type-Options', 'nosniff');
  if (!out.headers.get('cache-control')) out.headers.set('Cache-Control', 'no-store');
  return out;
}
