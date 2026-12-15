import OAuthProvider from '@cloudflare/workers-oauth-provider';
import { app } from './app';
import { sendMonthlyBackups } from './backup';
import { CRON_BACKUP, CRON_PURGE } from './crons';
import type { Env } from './env';
import { oauthOptions } from './mcp/oauth';
import { mcpApiHandler } from './mcp/server';
import { purgeRemovedReceipts } from './purge';
import { withDataHeaders } from './security';

// The Worker entry. It must export nothing but the default handler: every named export of this
// module is taken as an entrypoint, and the runtime refuses to start on one that is not a handler
// (tests/entry.test.ts checks this). Tests import the app from ./app and crons from ./crons.

// One OAuth provider per origin: the MCP resource URL it guards must be absolute. The provider
// answers /token, /register and the .well-known metadata itself, checks the bearer token on /mcp
// (then calls mcpApiHandler), and hands every other request to the Hono app.
const providers = new Map<string, OAuthProvider<Env>>();
const appHandler = { fetch: (req: Request, env: Env, ctx: ExecutionContext) => app.fetch(req, env, ctx) };

function providerFor(origin: string): OAuthProvider<Env> {
  let p = providers.get(origin);
  if (!p) {
    p = new OAuthProvider<Env>(oauthOptions(origin, { api: mcpApiHandler, fallback: appHandler }));
    providers.set(origin, p);
  }
  return p;
}

export default {
  async fetch(request, env, ctx) {
    const url = new URL(request.url);
    // Some clients look for the protected resource metadata at the root path; it describes /mcp.
    if (url.pathname === '/.well-known/oauth-protected-resource') {
      url.pathname = '/.well-known/oauth-protected-resource/mcp';
      request = new Request(url, request) as typeof request;
    }
    return withDataHeaders(url.pathname, await providerFor(url.origin).fetch(request, env, ctx));
  },
  async scheduled(controller, env, ctx) {
    if (controller.cron === CRON_BACKUP) ctx.waitUntil(sendMonthlyBackups(env));
    else if (controller.cron === CRON_PURGE) ctx.waitUntil(purgeRemovedReceipts(env));
    else console.error('unknown cron', controller.cron);
  },
} satisfies ExportedHandler<Env>;
