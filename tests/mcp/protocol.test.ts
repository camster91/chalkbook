// The MCP protocol end to end through the worker's real entry: OAuth provider, bearer token check,
// the stateless MCP handler and the tool table.
import { Client, StreamableHTTPClientTransport } from '@modelcontextprotocol/client';
import { env } from 'cloudflare:workers';
import { beforeEach, describe, expect, it } from 'vitest';
import { APP_NAME } from '../../src/shared/brand';
import { INSTRUCTIONS } from '../../src/worker/mcp/instructions';
import { FOOTER, TOOLS } from '../../src/worker/mcp/tools';
import { resetAuthState, signUp } from '../helpers';
import { call, connect, ORIGIN, rpc } from './oauth-helpers';

beforeEach(resetAuthState);

const INIT = { protocolVersion: '2025-06-18', capabilities: {}, clientInfo: { name: 'test-client', version: '1.0.0' } };

describe('discovery', () => {
  it('serves the protected resource and authorization server metadata', async () => {
    const pr = await call('/.well-known/oauth-protected-resource/mcp');
    expect(pr.status).toBe(200);
    expect(await pr.json()).toMatchObject({ resource: `${ORIGIN}/mcp`, authorization_servers: [ORIGIN] });
    const as = await call('/.well-known/oauth-authorization-server');
    expect(as.status).toBe(200);
    expect(await as.json()).toMatchObject({
      issuer: ORIGIN,
      authorization_endpoint: `${ORIGIN}/authorize`,
      token_endpoint: `${ORIGIN}/token`,
      registration_endpoint: `${ORIGIN}/register`,
    });
  });
});

describe('bearer token', () => {
  it('no token is 401 with a challenge naming the resource metadata', async () => {
    const r = await rpc(null, 'initialize', INIT);
    expect(r.status).toBe(401);
    expect(r.headers.get('www-authenticate')).toContain('resource_metadata=');
  });

  it('a made-up token is 401', async () => {
    expect((await rpc('nobody:nothing:abcdef', 'initialize', INIT)).status).toBe(401);
  });

  it('a session cookie is not enough', async () => {
    const s = await signUp();
    const res = await call('/mcp', {
      method: 'POST',
      headers: { 'content-type': 'application/json', accept: 'application/json, text/event-stream', cookie: s.cookie },
      body: JSON.stringify({ jsonrpc: '2.0', id: 1, method: 'initialize', params: INIT }),
    });
    expect(res.status).toBe(401);
  });
});

describe('with a valid token', () => {
  it('initialize names the app and sends the instructions', async () => {
    const s = await signUp();
    const { token } = await connect(s.cookie);
    const r = await rpc(token, 'initialize', INIT);
    expect(r.status, JSON.stringify(r.body)).toBe(200);
    expect(r.body.result.serverInfo.name).toBe(APP_NAME);
    expect(r.body.result.instructions).toBe(INSTRUCTIONS);
    expect(r.body.result.capabilities.tools).toBeDefined();
  });

  it('tools/list returns the tool table with titles and hints', async () => {
    const s = await signUp();
    const { token } = await connect(s.cookie);
    const r = await rpc(token, 'tools/list', {}, { 'mcp-protocol-version': '2025-06-18' });
    expect(r.status, JSON.stringify(r.body)).toBe(200);
    const tools = r.body.result.tools as { name: string; title: string; annotations: { readOnlyHint: boolean }; inputSchema: any }[];
    expect(tools.map((t) => t.name)).toEqual(TOOLS.map((t) => t.name));
    const doc = tools.find((t) => t.name === 'create_document')!;
    expect(doc.inputSchema.additionalProperties).toBe(false);
    expect(doc.inputSchema.properties.tax).toBeUndefined();
    expect(tools.find((t) => t.name === 'list_jobs')!.annotations.readOnlyHint).toBe(true);
  });

  it('tools/call runs a tool for the token company as the AI', async () => {
    const s = await signUp();
    const { token } = await connect(s.cookie);
    const r = await rpc(token, 'tools/call', {
      name: 'create_expense',
      arguments: { expenseDate: '2026-06-01', category: 'materials', amount: '56.50', taxPaid: '6.50', sellerName: 'Home Depot' },
    }, { 'mcp-protocol-version': '2025-06-18' });
    expect(r.status, JSON.stringify(r.body)).toBe(200);
    expect(r.body.result.isError ?? false).toBe(false);
    const text: string = r.body.result.content[0].text;
    expect(text.endsWith(FOOTER)).toBe(true);
    const row = await env.DB.prepare(`SELECT company_id, entered_by, confirmed_at, total_cents FROM expenses`).first<any>();
    expect(row).toEqual({ company_id: s.companyId, entered_by: 'ai', confirmed_at: null, total_cents: 5650 });
  });

  it('a tool error comes back as a tool result with isError', async () => {
    const s = await signUp();
    const { token } = await connect(s.cookie);
    const r = await rpc(token, 'tools/call', {
      name: 'create_document',
      arguments: { kind: 'invoice', clientId: 'x', issueDate: '2026-06-01', lines: [], total: '1.00' },
    }, { 'mcp-protocol-version': '2025-06-18' });
    expect(r.body.result.isError).toBe(true);
    expect(r.body.result.content[0].text).toMatch(/^unknown_field: total/);
  });

  it('a deleted account makes its token stop working', async () => {
    const s = await signUp();
    const { token } = await connect(s.cookie);
    await env.DB.prepare(`DELETE FROM users WHERE id = ?1`).bind(s.userId).run();
    const r = await rpc(token, 'tools/call', { name: 'list_contacts', arguments: {} }, { 'mcp-protocol-version': '2025-06-18' });
    expect(r.body.result.isError).toBe(true);
    expect(r.body.result.structuredContent.error).toBe('unauthorized');
  });
});

describe('the official MCP client', () => {
  for (const mode of ['legacy', 'modern'] as const) {
    it(`connects, lists tools and calls one (${mode} protocol)`, async () => {
      const s = await signUp();
      const { token } = await connect(s.cookie);
      const client = new Client(
        { name: 'test-client', version: '1.0.0' },
        mode === 'modern' ? { versionNegotiation: { mode: { pin: '2026-07-28' } } } : {},
      );
      const transport = new StreamableHTTPClientTransport(new URL(`${ORIGIN}/mcp`), {
        fetch: (input, init) => call(new URL(String(input instanceof Request ? input.url : input)).pathname, { ...init, headers: { ...Object.fromEntries(new Headers(init?.headers)), authorization: `Bearer ${token}` } }),
      });
      await client.connect(transport);
      expect(client.getInstructions()).toBe(INSTRUCTIONS);
      const { tools } = await client.listTools();
      expect(tools).toHaveLength(TOOLS.length);
      const res = await client.callTool({ name: 'get_company', arguments: {} });
      expect(res.isError ?? false).toBe(false);
      expect(JSON.parse((res.content as { text: string }[])[0].text)).toMatchObject({ id: s.companyId, name: 'Test Co' });
      await client.close();
    });
  }
});
