import { env } from 'cloudflare:workers';
import { expect, it } from 'vitest';
import app from '../src/worker/index';

it('unknown /api paths are a JSON 404', async () => {
  const res = await app.request('/api/nope', {}, env);
  expect(res.status).toBe(404);
  expect(await res.json()).toEqual({ error: 'not_found' });
});

it('health check works', async () => {
  const res = await app.request('/api/health', {}, env);
  expect(await res.json()).toEqual({ ok: true });
});
