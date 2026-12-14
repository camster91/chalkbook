import { env } from 'cloudflare:workers';
import { beforeEach, describe, expect, it } from 'vitest';
import { setSetting } from '../src/worker/settings';
import { api, get, post, resetAuthState, signUp } from './helpers';

beforeEach(resetAuthState);

const write = (cookie: string, name = 'Ann') => api('/api/contacts', post({ name }, cookie));

describe('per-company write limit', () => {
  it('allows the set number of writes per hour, then 429 slow_down with Retry-After', async () => {
    await setSetting(env.DB, 'write_limit_per_hour', '3');
    const { cookie } = await signUp();
    for (let i = 0; i < 3; i++) expect((await write(cookie)).status).toBe(201);
    const res = await write(cookie);
    expect(res.status).toBe(429);
    expect(await res.json()).toEqual({ error: 'slow_down' });
    const retry = Number(res.headers.get('retry-after'));
    expect(retry).toBeGreaterThan(0);
    expect(retry).toBeLessThanOrEqual(3600);
    // Reads still work.
    expect((await api('/api/contacts', get(cookie))).status).toBe(200);
  });

  it('reads are not counted, and each company has its own count', async () => {
    await setSetting(env.DB, 'write_limit_per_hour', '2');
    const a = await signUp();
    const b = await signUp();
    for (let i = 0; i < 5; i++) await api('/api/contacts', get(a.cookie));
    expect((await write(a.cookie)).status).toBe(201);
    expect((await write(a.cookie)).status).toBe(201);
    expect((await write(a.cookie)).status).toBe(429);
    expect((await write(b.cookie)).status).toBe(201);
    const row = await env.DB.prepare(`SELECT count FROM rate_limits WHERE key = ?1`).bind(`writes:${a.companyId}`).first<{ count: number }>();
    expect(row?.count).toBeGreaterThanOrEqual(2);
  });

  it('the Origin check comes first and a refused request is not counted', async () => {
    await setSetting(env.DB, 'write_limit_per_hour', '1');
    const { cookie } = await signUp();
    const bad = await api('/api/contacts', { ...post({ name: 'x' }, cookie), origin: 'https://evil.example' });
    expect(bad.status).toBe(403);
    expect(await bad.json()).toEqual({ error: 'bad_origin' });
    expect((await write(cookie)).status).toBe(201);
    expect((await write(cookie)).status).toBe(429);
  });

  it('does not count sign-in routes or the admin page', async () => {
    await setSetting(env.DB, 'write_limit_per_hour', '1');
    const { cookie, companyId } = await signUp({ isAdmin: true });
    for (let i = 0; i < 3; i++) {
      expect((await api('/api/admin/settings', post({ support_email: 'a@b.ca' }, cookie, 'PUT'))).status).toBe(200);
      await api('/api/auth/logout', post({}, 'cb_session=nothing'));
    }
    expect(await env.DB.prepare(`SELECT 1 FROM rate_limits WHERE key = ?1`).bind(`writes:${companyId}`).first()).toBeNull();
    expect((await write(cookie)).status).toBe(201);
  });

  it('uses 300 when the setting is not set', async () => {
    const { cookie, companyId } = await signUp();
    await env.DB.prepare(`INSERT INTO rate_limits (key, window_start, count) VALUES (?1, ?2, 299)`)
      .bind(`writes:${companyId}`, new Date(Math.floor(Date.now() / 3_600_000) * 3_600_000).toISOString())
      .run();
    expect((await write(cookie)).status).toBe(201);
    expect((await write(cookie)).status).toBe(429);
  });

  it('the admin can set write_limit_per_hour; it must be a whole number', async () => {
    const { cookie } = await signUp({ isAdmin: true });
    expect((await api('/api/admin/settings', post({ write_limit_per_hour: '50' }, cookie, 'PUT'))).status).toBe(200);
    expect(await j(await api('/api/admin/settings', get(cookie)))).toMatchObject({ write_limit_per_hour: '50' });
    expect((await api('/api/admin/settings', post({ write_limit_per_hour: 'lots' }, cookie, 'PUT'))).status).toBe(422);
    expect((await api('/api/admin/settings', post({ write_limit_per_hour: '0' }, cookie, 'PUT'))).status).toBe(422);
  });
});

const j = async (r: Response) => (await r.json()) as Record<string, unknown>;
