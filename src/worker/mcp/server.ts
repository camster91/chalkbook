// The remote MCP endpoint (/mcp, Streamable HTTP). Stateless: a fresh low-level MCP server per
// request, so no Durable Object is needed. The OAuth provider has already checked the bearer token
// and passes what the consent page stored ({ userId, companyId }) as ctx.props.
import { Server } from '@modelcontextprotocol/server';
import { createMcpHandler } from 'agents/mcp/server';
import { APP_NAME } from '../../shared/brand';
import type { Env } from '../env';
import { INSTRUCTIONS } from './instructions';
import { MCP_PATH } from './oauth';
import { callTool, TOOLS, type ToolProps } from './tools';

export const SERVER_VERSION = '0.1.0';

export function buildServer(env: Env, props: ToolProps, baseUrl: string): Server {
  const server = new Server(
    { name: APP_NAME, version: SERVER_VERSION },
    { capabilities: { tools: {} }, instructions: INSTRUCTIONS },
  );
  server.setRequestHandler('tools/list', async () => ({ tools: TOOLS }));
  server.setRequestHandler('tools/call', async (req) =>
    server.projectCallToolResult(await callTool({ env, props, baseUrl }, req.params.name, req.params.arguments), undefined),
  );
  return server;
}

// The provider's apiHandler: only reached with a valid, unrevoked token for this resource.
export const mcpApiHandler = {
  fetch(request: Request, env: Env, ctx: ExecutionContext): Promise<Response> {
    const props = (ctx as ExecutionContext & { props?: ToolProps }).props as ToolProps;
    const baseUrl = new URL(request.url).origin;
    const handler = createMcpHandler(() => buildServer(env, props, baseUrl), { route: MCP_PATH });
    return handler(request, env, ctx);
  },
};
