// The consent page for connecting an AI app, and the person's list of connections.
import { env } from 'cloudflare:workers';
import { beforeEach, describe, expect, it } from 'vitest';
import { CONSENT_NOTICE } from '../src/worker/mcp/oauth';
import { CSP } from '../src/worker/security';
import { api, lastEmailToken, post, resetAuthState, signInByLink, signUp } from './helpers';
import { call, connect, openConsent, pkce, postConsent, registerClient, REDIRECT, rpc } from './mcp/oauth-helpers';

beforeEach(resetAuthState);

const V = { 'mcp-protocol-version': '2025-06-18' };
const listTool = (token: string) => rpc(token, 'tools/call', { name: 'list_contacts', arguments: {} }, V);

describe('the consent page', () => {
  it('shows the client, the notice above the approve button, and the HTML security headers', async () => {
    const s = await signUp();
    const clientId = await registerClient('<script>alert(1)</script> Bot');
    const { res, html, handle } = await openConsent(s.cookie, clientId, await pkce());
    expect(res.status).toBe(200);
    expect(res.headers.get('content-security-policy')).toBe(CSP);
    expect(res.headers.get('x-content-type-options')).toBe('nosniff');
    expect(res.headers.get('referrer-policy')).toBe('same-origin');
    expect(html).toContain('&lt;script&gt;alert(1)&lt;/script&gt; Bot');
    expect(html).not.toContain('<script');
    expect(html).toContain('client.example');
    expect(handle).not.toBe('');
    const notice = html.indexOf(CONSENT_NOTICE);
    expect(notice).toBeGreaterThan(-1);
    expect(notice).toBeLessThan(html.indexOf('value="approve"'));
    expect(html).not.toMatch(/accountant|\bCPA\b|chartered|licensed|Chalkbook/i);
  });

  it('asks a signed-out person to sign in, naming the app, and remembers where to come back', async () => {
    const clientId = await registerClient('<b>Claude</b>');
    const path = `/authorize?${new URLSearchParams({
      response_type: 'code', client_id: clientId, redirect_uri: REDIRECT, code_challenge: (await pkce()).challenge,
      code_challenge_method: 'S256', state: 's',
    })}`;
    const res = await call(path);
    expect(res.status).toBe(401);
    expect(res.headers.get('content-security-policy')).toBe(CSP);
    const html = await res.text();
    expect(html).toContain('Sign in to Sprig to connect &lt;b&gt;Claude&lt;/b&gt;');
    expect(html).toContain('href="/signin"');
    expect(html).not.toContain('value="approve"');
    const set = res.headers.getSetCookie().find((c) => c.startsWith('cb_return='))!;
    expect(decodeURIComponent(/^cb_return=([^;]*)/.exec(set)![1])).toBe(path);
    expect(set).toMatch(/HttpOnly/i);
    expect(set).toMatch(/Secure/i);
    expect(set).toMatch(/SameSite=Lax/i);
    expect(set).toMatch(/Path=\//);
    expect(set).toMatch(/Max-Age=600/);
  });

  it('end to end: signed out, sign in by email link in the same browser, back on the consent page', async () => {
    const owner = await signUp({ email: 'owner@example.test' });
    const clientId = await registerClient('Claude');
    const p = await pkce();
    const path = `/authorize?${new URLSearchParams({
      response_type: 'code', client_id: clientId, redirect_uri: REDIRECT, code_challenge: p.challenge,
      code_challenge_method: 'S256', state: 's', resource: 'https://x/mcp',
    })}`;
    const first = await call(path);
    const ret = first.headers.getSetCookie().find((c) => c.startsWith('cb_return='))!.split(';')[0];
    await api('/api/auth/link', post({ email: 'owner@example.test' }));
    const verify = await api('/api/auth/verify', {
      method: 'POST',
      redirect: 'manual',
      headers: { 'content-type': 'application/x-www-form-urlencoded', cookie: ret },
      body: `token=${lastEmailToken()}`,
    });
    expect(verify.status).toBe(302);
    expect(verify.headers.get('location')).toBe(path);
    const set = verify.headers.getSetCookie();
    expect(set.some((c) => /^cb_return=;/.test(c))).toBe(true);
    const session = set.find((c) => c.startsWith('cb_session='))!.split(';')[0];
    const again = await call(verify.headers.get('location')!, { headers: { cookie: session } });
    expect(again.status).toBe(200);
    expect(await again.text()).toContain('value="approve"');
    expect(owner.userId).toBeTruthy();
  });

  it('an invalid authorize request sets no return cookie', async () => {
    const res = await call('/authorize?response_type=code&client_id=nope');
    expect(res.headers.getSetCookie().some((c) => c.startsWith('cb_return='))).toBe(false);
  });

  it('a user with no company sees no approve button and cannot approve', async () => {
    const owner = await signUp();
    const clientId = await registerClient();
    const p = await pkce();
    const consent = await openConsent(owner.cookie, clientId, p);
    const noCompany = await signInByLink('new@example.test');
    const page = await openConsent(noCompany, clientId, p);
    expect(page.res.status).toBe(403);
    expect(page.html).not.toContain('value="approve"');
    // Even holding a valid handle from someone else's page.
    const res = await postConsent(noCompany, consent.cookies, consent.handle, 'approve');
    expect(res.status).toBe(403);
    expect(res.headers.get('location')).toBeNull();
  });

  it('the approve POST needs the app Origin', async () => {
    const s = await signUp();
    const clientId = await registerClient();
    const consent = await openConsent(s.cookie, clientId, await pkce());
    for (const origin of [null, 'https://evil.example']) {
      const res = await postConsent(s.cookie, consent.cookies, consent.handle, 'approve', origin);
      expect(res.status).toBe(403);
      expect(await res.json()).toEqual({ error: 'bad_origin' });
    }
  });

  it('the handle works only with its own browser cookie', async () => {
    const s = await signUp();
    const clientId = await registerClient();
    const consent = await openConsent(s.cookie, clientId, await pkce());
    const res = await postConsent(s.cookie, [], consent.handle, 'approve');
    expect(res.status).toBe(400);
    expect(res.headers.get('location')).toBeNull();
  });

  it('deny sends the browser back with access_denied', async () => {
    const s = await signUp();
    const clientId = await registerClient();
    const consent = await openConsent(s.cookie, clientId, await pkce());
    const res = await postConsent(s.cookie, consent.cookies, consent.handle, 'deny');
    expect(res.status).toBe(302);
    const loc = new URL(res.headers.get('location')!);
    expect(loc.origin + loc.pathname).toBe(REDIRECT);
    expect(loc.searchParams.get('error')).toBe('access_denied');
  });

  it('approving writes an audit row for the connection', async () => {
    const s = await signUp();
    await connect(s.cookie, 'Claude');
    const row = await env.DB.prepare(`SELECT actor, user_id, action, after_json FROM audit_log WHERE entity = 'connection'`).first<any>();
    expect(row).toMatchObject({ actor: 'user', user_id: s.userId, action: 'create' });
    expect(JSON.parse(row.after_json)).toEqual({ clientName: 'Claude' });
  });
});

describe('/api/connections', () => {
  it('lists this user\'s connections with no secrets', async () => {
    const a = await signUp();
    const b = await signUp();
    await connect(a.cookie, 'Claude');
    await connect(b.cookie, 'ChatGPT');
    const res = await call('/api/connections', { headers: { cookie: a.cookie } });
    expect(res.status).toBe(200);
    const list = (await res.json()) as Record<string, unknown>[];
    expect(list).toHaveLength(1);
    expect(Object.keys(list[0]).sort()).toEqual(['clientName', 'createdAt', 'id']);
    expect(list[0]).toMatchObject({ clientName: 'Claude' });
    expect(Date.parse(list[0].createdAt as string)).toBeGreaterThan(Date.now() - 60_000);
  });

  it('needs a session', async () => {
    expect((await call('/api/connections')).status).toBe(401);
  });

  it('DELETE revokes: the next tool call is 401, and it is audited', async () => {
    const s = await signUp();
    const { token } = await connect(s.cookie);
    expect((await listTool(token)).status).toBe(200);
    const [conn] = (await (await call('/api/connections', { headers: { cookie: s.cookie } })).json()) as { id: string }[];

    const noOrigin = await call(`/api/connections/${conn.id}`, { method: 'DELETE', headers: { cookie: s.cookie } });
    expect(noOrigin.status).toBe(403);
    expect((await listTool(token)).status).toBe(200);

    const res = await call(`/api/connections/${conn.id}`, { method: 'DELETE', headers: { cookie: s.cookie, origin: 'https://x' } });
    expect(res.status).toBe(200);
    expect((await listTool(token)).status).toBe(401);
    expect(await (await call('/api/connections', { headers: { cookie: s.cookie } })).json()).toEqual([]);
    const row = await env.DB.prepare(`SELECT actor, user_id, entity_id FROM audit_log WHERE entity = 'connection' AND action = 'delete'`).first<any>();
    expect(row).toEqual({ actor: 'user', user_id: s.userId, entity_id: conn.id });
  });

  it('cannot revoke another user\'s connection', async () => {
    const a = await signUp();
    const b = await signUp();
    const { token } = await connect(b.cookie);
    const [conn] = (await (await call('/api/connections', { headers: { cookie: b.cookie } })).json()) as { id: string }[];
    const res = await call(`/api/connections/${conn.id}`, { method: 'DELETE', headers: { cookie: a.cookie, origin: 'https://x' } });
    expect(res.status).toBe(404);
    expect((await listTool(token)).status).toBe(200);
  });

  it('deleting the account revokes its connections', async () => {
    const s = await signUp();
    const { token } = await connect(s.cookie);
    const res = await call('/api/account', {
      method: 'DELETE',
      headers: { cookie: s.cookie, origin: 'https://x', 'content-type': 'application/json' },
      body: JSON.stringify({ confirmName: 'Test Co' }),
    });
    expect(res.status).toBe(200);
    expect((await listTool(token)).status).toBe(401);
  });
});
