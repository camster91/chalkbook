// OAuth for the MCP server, with @cloudflare/workers-oauth-provider. The provider serves the token,
// client registration and .well-known metadata endpoints itself and checks the bearer token on
// /mcp. This file holds its options, the consent page (/authorize, a signed-in cookie page) and
// the person's list of connections (GET and DELETE /api/connections).
import {
  AuthorizationError, CimdFetchError, getOAuthApi, type ConsentDescription, type OAuthHelpers, type OAuthProviderOptions,
} from '@cloudflare/workers-oauth-provider';
import { Hono, type Context } from 'hono';
import { APP_NAME } from '../../shared/brand';
import { audit } from '../audit';
import { saveReturnTo } from '../auth/return-to';
import { readSession, sessionCookieValue, type AppEnv, type AuthUser } from '../auth/session';
import { loadCompany } from '../company';
import type { Env } from '../env';
import { escapeHtml } from '../routes/public';
import { companyDb } from '../tenant';
import type { ToolProps } from './tools';

export const MCP_PATH = '/mcp';
export const AUTHORIZE_PATH = '/authorize';
export const TOKEN_PATH = '/token';
export const REGISTER_PATH = '/register';

export const CONSENT_NOTICE = 'Connecting an AI app sends your business records to that AI company under your own account with them.';

type Handler = ExportedHandler<Env> & { fetch: NonNullable<ExportedHandler<Env>['fetch']> };

const unused: Handler = { fetch: () => new Response(null, { status: 404 }) };

// The provider's options for one origin. The resource (the MCP URL) must be absolute, so it is
// built from the origin the request came in on.
export function oauthOptions(origin: string, handlers: { api: Handler; fallback: Handler } = { api: unused, fallback: unused }): OAuthProviderOptions<Env> {
  return {
    apiRoute: MCP_PATH,
    apiHandler: handlers.api,
    defaultHandler: handlers.fallback,
    authorizeEndpoint: AUTHORIZE_PATH,
    tokenEndpoint: TOKEN_PATH,
    clientRegistrationEndpoint: REGISTER_PATH,
    resourceMetadata: { resource: `${origin}${MCP_PATH}`, resource_name: APP_NAME },
    accessTokenTTL: 3600,
  };
}

const helpers = (env: Env, url: string): OAuthHelpers => getOAuthApi(oauthOptions(new URL(url).origin), env);

// ---- the consent page ----

export const oauthRoutes = new Hono<AppEnv>();

const PAGE_HEADERS = { 'content-type': 'text/html; charset=utf-8', 'cache-control': 'no-store' };

function page(title: string, body: string): string {
  return (
    `<!doctype html><html lang="en"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1">` +
    `<title>${escapeHtml(title)}</title></head>` +
    `<body style="font-family:system-ui,sans-serif;max-width:32rem;margin:3rem auto;padding:0 1rem;line-height:1.5">` +
    `<h1 style="font-size:1.4rem">${escapeHtml(APP_NAME)}</h1>${body}</body></html>`
  );
}

const message = (status: number, title: string, text: string) =>
  new Response(page(title, `<p>${escapeHtml(text)}</p>`), { status, headers: PAGE_HEADERS });

async function signedIn(c: Context<AppEnv>): Promise<AuthUser | null> {
  const raw = sessionCookieValue(c);
  return raw ? readSession(c.env.DB, raw) : null;
}

const signInPage = (clientName: string) =>
  page(
    'Sign in to connect',
    `<p>To connect ${escapeHtml(clientName)}, sign in to ${escapeHtml(APP_NAME)} first. After you sign in in this browser, you come back here to approve it.</p>` +
      `<p><a href="/signin" style="display:inline-block;min-height:44px;line-height:44px">Sign in to ${escapeHtml(APP_NAME)} to connect ${escapeHtml(clientName)}</a></p>`,
  );

const NOT_SIGNED_IN = () =>
  new Response(
    page(
      'Sign in first',
      `<p>Sign in to ${escapeHtml(APP_NAME)} in this browser first, then connect again from your AI app.</p>` +
        `<p><a href="/signin">Sign in</a></p>`,
    ),
    { status: 401, headers: PAGE_HEADERS },
  );

const NO_COMPANY = () =>
  message(403, 'Set up your business first', `Set up your business in ${APP_NAME} first, then connect again from your AI app.`);

function oauthError(e: unknown): Response {
  if (e instanceof AuthorizationError && e.redirectTo) return Response.redirect(e.redirectTo, 302);
  if (e instanceof AuthorizationError) return message(400, 'Cannot connect', e.description);
  if (e instanceof CimdFetchError) return message(400, 'Cannot connect', 'This app could not be verified.');
  throw e;
}

function consentPage(d: ConsentDescription, handle: string, companyName: string): string {
  const name = escapeHtml(d.clientName);
  const origin = d.clientDomain
    ? `<p>Published by <strong>${escapeHtml(d.clientDomain)}</strong>.</p>`
    : '<p>This app named itself; its name is not checked.</p>';
  const local = d.redirectIsLoopback
    ? '<p><strong>This sends access to an app on your computer.</strong> Continue only if you just started connecting from it.</p>'
    : '';
  return page(
    `Connect ${d.clientName}`,
    `<h2 style="font-size:1.2rem">Connect ${name} to ${escapeHtml(companyName)}?</h2>${origin}` +
      `<p>Access goes to <strong>${escapeHtml(d.redirectHost)}</strong>.</p>${local}` +
      `<p>${name} will be able to read your records and add or change entries. Entries it adds stay marked until you confirm them here. ` +
      `It cannot void, remove, confirm or delete anything.</p>` +
      `<p><strong>${escapeHtml(CONSENT_NOTICE)}</strong></p>` +
      `<form method="post" action="${AUTHORIZE_PATH}">` +
      `<input type="hidden" name="handle" value="${escapeHtml(handle)}">` +
      `<p><button type="submit" name="decision" value="approve" style="min-height:44px;padding:0 1.5rem;font-size:1rem">Approve</button> ` +
      `<button type="submit" name="decision" value="deny" style="min-height:44px;padding:0 1.5rem;font-size:1rem">Deny</button></p></form>`,
  );
}

oauthRoutes.get(AUTHORIZE_PATH, async (c) => {
  const api = helpers(c.env, c.req.url);
  try {
    const request = await api.parseAuthRequest(c.req.raw);
    const user = await signedIn(c);
    if (!user) {
      // Come back here after signing in (magic link or Google), in this browser.
      const { clientName } = await api.describeConsent(request);
      saveReturnTo(c, c.req.url);
      return c.html(signInPage(clientName), 401, PAGE_HEADERS);
    }
    const company = user.companyId ? await loadCompany(c.env.DB, user.companyId) : null;
    if (!company) return NO_COMPANY();
    const details = await api.describeConsent(request);
    const consent = await api.beginConsent(request);
    const headers = new Headers(consent.headers);
    for (const [k, v] of Object.entries(PAGE_HEADERS)) headers.set(k, v);
    return new Response(consentPage(details, consent.handle, company.name), { headers });
  } catch (e) {
    return oauthError(e);
  }
});

// The Origin check (security.ts) has already run on this POST.
oauthRoutes.post(AUTHORIZE_PATH, async (c) => {
  const user = await signedIn(c);
  if (!user) return NOT_SIGNED_IN();
  const company = user.companyId ? await loadCompany(c.env.DB, user.companyId) : null;
  if (!company) return NO_COMPANY();
  const form = await c.req.parseBody().catch(() => ({}) as Record<string, unknown>);
  const handle = typeof form.handle === 'string' ? form.handle : '';
  const api = helpers(c.env, c.req.url);
  try {
    if (form.decision !== 'approve') {
      const denied = await api.denyConsent(c.req.raw, handle);
      return new Response(null, { status: 302, headers: denied.headers });
    }
    const approved = await api.approveConsent(c.req.raw, handle);
    const { clientName } = await api.describeConsent(approved.request);
    const props: ToolProps = { userId: user.id, companyId: company.id };
    const { redirectTo } = await api.completeAuthorization({
      request: approved.request,
      userId: user.id,
      metadata: { clientName },
      scope: approved.request.scope,
      props,
    });
    await audit(companyDb(c.env.DB, company.id), {
      actor: 'user', userId: user.id, entity: 'connection', entityId: approved.request.clientId, action: 'create',
      after: { clientName },
    });
    approved.headers.set('Location', redirectTo);
    return new Response(null, { status: 302, headers: approved.headers });
  } catch (e) {
    return oauthError(e);
  }
});

// ---- connections (behind requireUser, mounted at /api/connections) ----

export const connectionRoutes = new Hono<AppEnv>();

interface Connection {
  id: string;
  clientName: string;
  createdAt: string;
}

async function grantsOf(api: OAuthHelpers, userId: string): Promise<Connection[]> {
  const out: Connection[] = [];
  let cursor: string | undefined;
  do {
    const page = await api.listUserGrants(userId, { cursor, limit: 100 });
    for (const g of page.items) {
      const name = typeof g.metadata?.clientName === 'string' ? g.metadata.clientName : g.clientId;
      out.push({ id: g.id, clientName: name, createdAt: new Date(g.createdAt * 1000).toISOString() });
    }
    cursor = page.cursor;
  } while (cursor);
  return out.sort((a, b) => b.createdAt.localeCompare(a.createdAt));
}

// After the account is deleted: revoke every connection the user made, so their tokens get 401.
// (The tools already refuse a user who no longer exists; this also clears the grants out of KV.)
export async function revokeAllConnections(env: Env, url: string, userId: string): Promise<void> {
  const api = helpers(env, url);
  for (const g of await grantsOf(api, userId)) await api.revokeGrant(g.id, userId);
}

connectionRoutes.get('/', async (c) => c.json(await grantsOf(helpers(c.env, c.req.url), c.var.user.id)));

connectionRoutes.delete('/:id', async (c) => {
  const api = helpers(c.env, c.req.url);
  const id = c.req.param('id');
  const grant = (await grantsOf(api, c.var.user.id)).find((g) => g.id === id);
  if (!grant) return c.json({ error: 'not_found' }, 404);
  await api.revokeGrant(id, c.var.user.id);
  await audit(c.var.cdb, {
    actor: 'user', userId: c.var.user.id, entity: 'connection', entityId: id, action: 'delete', before: grant,
  });
  return c.json({ ok: true });
});
