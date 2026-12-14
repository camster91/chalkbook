// Drives the real worker entry (OAuth provider in front of the Hono app) in-process: registers a
// client, approves it on the consent page with a signed-in session, and swaps the code for a token.
import { createExecutionContext, waitOnExecutionContext } from 'cloudflare:test';
import { expect } from 'vitest';
import worker from '../../src/worker/index';
import { testEnv } from '../helpers';

export const ORIGIN = 'https://x';
export const REDIRECT = 'https://client.example/cb';

export async function call(path: string, init: RequestInit = {}): Promise<Response> {
  const ctx = createExecutionContext();
  const res = await worker.fetch(new Request(`${ORIGIN}${path}`, init) as Request<unknown, IncomingRequestCfProperties>, testEnv, ctx);
  await waitOnExecutionContext(ctx);
  return res;
}

const b64url = (bytes: ArrayBuffer | Uint8Array) =>
  btoa(String.fromCharCode(...new Uint8Array(bytes))).replace(/\+/g, '-').replace(/\//g, '_').replace(/=+$/, '');

export async function registerClient(name = 'Test AI'): Promise<string> {
  const res = await call('/register', {
    method: 'POST',
    headers: { 'content-type': 'application/json' },
    body: JSON.stringify({
      client_name: name,
      redirect_uris: [REDIRECT],
      token_endpoint_auth_method: 'none',
      grant_types: ['authorization_code', 'refresh_token'],
      response_types: ['code'],
    }),
  });
  expect(res.status, await res.clone().text()).toBe(201);
  return ((await res.json()) as { client_id: string }).client_id;
}

export interface Pkce {
  verifier: string;
  challenge: string;
}

export async function pkce(): Promise<Pkce> {
  const verifier = b64url(crypto.getRandomValues(new Uint8Array(32)));
  const challenge = b64url(await crypto.subtle.digest('SHA-256', new TextEncoder().encode(verifier)));
  return { verifier, challenge };
}

export function authorizeUrl(clientId: string, p: Pkce): string {
  const q = new URLSearchParams({
    response_type: 'code',
    client_id: clientId,
    redirect_uri: REDIRECT,
    code_challenge: p.challenge,
    code_challenge_method: 'S256',
    state: 'st8',
    resource: `${ORIGIN}/mcp`,
  });
  return `/authorize?${q}`;
}

// Cookie header values ("name=value") from a response's Set-Cookie headers.
export const cookiesOf = (res: Response) => res.headers.getSetCookie().map((c) => c.split(';')[0]);

// Opens the consent page as the signed-in user. Returns the page, its handle and its cookies.
export async function openConsent(sessionCookie: string, clientId: string, p: Pkce) {
  const res = await call(authorizeUrl(clientId, p), { headers: { cookie: sessionCookie } });
  const html = await res.text();
  const handle = /name="handle" value="([^"]+)"/.exec(html)?.[1] ?? '';
  return { res, html, handle, cookies: cookiesOf(res) };
}

export function postConsent(sessionCookie: string, consentCookies: string[], handle: string, decision: string, origin: string | null = ORIGIN) {
  const headers: Record<string, string> = {
    'content-type': 'application/x-www-form-urlencoded',
    cookie: [sessionCookie, ...consentCookies].join('; '),
  };
  if (origin) headers.origin = origin;
  return call('/authorize', {
    method: 'POST',
    redirect: 'manual',
    headers,
    body: new URLSearchParams({ handle, decision }).toString(),
  });
}

export async function exchangeCode(clientId: string, code: string, p: Pkce): Promise<Response> {
  return call('/token', {
    method: 'POST',
    headers: { 'content-type': 'application/x-www-form-urlencoded' },
    body: new URLSearchParams({
      grant_type: 'authorization_code',
      code,
      redirect_uri: REDIRECT,
      client_id: clientId,
      code_verifier: p.verifier,
      resource: `${ORIGIN}/mcp`,
    }).toString(),
  });
}

// The whole flow: returns an access token for the signed-in user's company.
export async function connect(sessionCookie: string, name = 'Test AI'): Promise<{ token: string; clientId: string }> {
  const clientId = await registerClient(name);
  const p = await pkce();
  const consent = await openConsent(sessionCookie, clientId, p);
  expect(consent.res.status, consent.html).toBe(200);
  const approved = await postConsent(sessionCookie, consent.cookies, consent.handle, 'approve');
  expect(approved.status, await approved.clone().text()).toBe(302);
  const code = new URL(approved.headers.get('location')!).searchParams.get('code')!;
  const tok = await exchangeCode(clientId, code, p);
  expect(tok.status, await tok.clone().text()).toBe(200);
  return { token: ((await tok.json()) as { access_token: string }).access_token, clientId };
}

let rpcId = 0;

// One JSON-RPC request to /mcp. Reads a JSON body or the first SSE data frame.
export async function rpc(token: string | null, method: string, params: unknown = {}, headers: Record<string, string> = {}) {
  const h: Record<string, string> = {
    'content-type': 'application/json',
    accept: 'application/json, text/event-stream',
    ...headers,
  };
  if (token) h.authorization = `Bearer ${token}`;
  const res = await call('/mcp', { method: 'POST', headers: h, body: JSON.stringify({ jsonrpc: '2.0', id: ++rpcId, method, params }) });
  const text = await res.text();
  let body: any = null;
  if ((res.headers.get('content-type') ?? '').includes('text/event-stream')) {
    const data = text.split('\n').find((l) => l.startsWith('data:'));
    body = data ? JSON.parse(data.slice(5)) : null;
  } else if (text) {
    try {
      body = JSON.parse(text);
    } catch {
      body = text;
    }
  }
  return { status: res.status, headers: res.headers, body };
}
