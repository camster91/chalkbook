import { env } from 'cloudflare:workers';
import { expect, it } from 'vitest';
import { app } from '../src/worker/index';
import { get, signUp } from './helpers';

it('unknown /api paths are a JSON 404 for a signed-in user', async () => {
  const { cookie } = await signUp();
  const res = await app.request('/api/nope', get(cookie), env);
  expect(res.status).toBe(404);
  expect(await res.json()).toEqual({ error: 'not_found' });
});

it('health check works', async () => {
  const res = await app.request('/api/health', {}, env);
  expect(await res.json()).toEqual({ ok: true });
});
