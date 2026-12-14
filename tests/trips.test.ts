import { env } from 'cloudflare:workers';
import { beforeEach, describe, expect, it } from 'vitest';
import { loadCompany } from '../src/worker/company';
import { createTrip } from '../src/worker/services/trips';
import { companyDb } from '../src/worker/tenant';
import { api, get, post, resetAuthState, signUp } from './helpers';
import { act, auditRows, del, j, newClient, newJob, patch, type Json } from './doc-helpers';

beforeEach(resetAuthState);

const trip = (b: Json = {}) => ({ tripDate: '2026-06-01', kmTenths: 1250, ...b });
async function newTrip(cookie: string, b: Json = {}) {
  const res = await api('/api/trips', post(trip(b), cookie));
  return { res, body: await j(res) };
}
const list = async (cookie: string, qs = '') => (await j(await api(`/api/trips${qs}`, get(cookie)))) as unknown as Json[];
const summary = (cookie: string, qs: string) => api(`/api/trips/summary${qs}`, get(cookie));

describe('creating a trip', () => {
  it('stores distance in tenths of a km', async () => {
    const { cookie, companyId, userId } = await signUp();
    const { res, body } = await newTrip(cookie, { note: 'Supply run' });
    expect(res.status).toBe(201);
    expect(body).toMatchObject({ tripDate: '2026-06-01', kmTenths: 1250, note: 'Supply run', jobId: null, enteredBy: 'user', removedAt: null });
    expect(body.confirmedAt).toBeTruthy();
    expect((await auditRows(companyId, 'trip'))[0]).toMatchObject({ action: 'create', entity_id: body.id, actor: 'user', user_id: userId });
  });

  it('refuses bad input with 422', async () => {
    const { cookie } = await signUp();
    const cases: [string, Json][] = [
      ['zero', { kmTenths: 0 }],
      ['negative', { kmTenths: -5 }],
      ['fraction', { kmTenths: 10.5 }],
      ['string', { kmTenths: '10' }],
      ['over a million km', { kmTenths: 10_000_001 }],
      ['no distance', { kmTenths: undefined }],
      ['bad date', { tripDate: '2026-02-30' }],
      ['no date', { tripDate: undefined }],
      ['note too long', { note: 'x'.repeat(501) }],
      ['note not text', { note: 7 }],
      ['unknown job', { jobId: 'nope' }],
    ];
    for (const [name, b] of cases) expect((await newTrip(cookie, b)).res.status, name).toBe(422);
    expect((await newTrip(cookie, { kmTenths: 10_000_000 })).res.status).toBe(201);
    for (const raw of ['{nope', 'null', '[]']) {
      const res = await api('/api/trips', { method: 'POST', headers: { cookie, 'content-type': 'application/json' }, body: raw });
      expect(res.status, raw).toBe(422);
    }
  });

  it('the job must be this company\'s', async () => {
    const a = await signUp();
    const b = await signUp();
    const job = await newJob(a.cookie, (await newClient(a.cookie)).id);
    expect((await newTrip(a.cookie, { jobId: job.id })).body.jobId).toBe(job.id);
    expect((await newTrip(b.cookie, { jobId: job.id })).res.status).toBe(422);
  });

  it('rows created by the AI are unconfirmed', async () => {
    const { companyId } = await signUp();
    const res = await createTrip(companyDb(env.DB, companyId), (await loadCompany(env.DB, companyId))!, trip(), { actor: 'ai' });
    expect(res.ok && res.value).toMatchObject({ enteredBy: 'ai', confirmedAt: null });
    expect((await auditRows(companyId, 'trip'))[0]).toMatchObject({ actor: 'ai' });
  });
});

describe('summary', () => {
  it('6,000 km in 2026 in ON is $4,320.00 at the 2026 rates', async () => {
    const { cookie } = await signUp({ province: 'ON' });
    await newTrip(cookie, { kmTenths: 40000 });
    await newTrip(cookie, { kmTenths: 20000, tripDate: '2026-12-31' });
    const res = await summary(cookie, '?year=2026');
    expect(res.status).toBe(200);
    expect(await j(res)).toMatchObject({ kmTenths: 60000, valueCents: 432000, rateYear: 2026, firstCents: 73, afterCents: 67 });
  });

  it('counts only the calendar year and never removed trips', async () => {
    const { cookie } = await signUp();
    await newTrip(cookie, { tripDate: '2025-12-31', kmTenths: 100 });
    await newTrip(cookie, { tripDate: '2026-01-01', kmTenths: 200 });
    const gone = (await newTrip(cookie, { tripDate: '2026-06-01', kmTenths: 400 })).body;
    await newTrip(cookie, { tripDate: '2027-01-01', kmTenths: 800 });
    await api(`/api/trips/${gone.id}`, del(cookie));
    expect(await j(await summary(cookie, '?year=2026'))).toMatchObject({ kmTenths: 200 });
    await api(`/api/trips/${gone.id}/restore`, act(cookie));
    expect(await j(await summary(cookie, '?year=2026'))).toMatchObject({ kmTenths: 600 });
  });

  it('uses the territory rate for a territory company, and a year with no table says which year it used', async () => {
    const { cookie } = await signUp({ province: 'YT' });
    await newTrip(cookie, { tripDate: '2030-02-01', kmTenths: 10000 });
    expect(await j(await summary(cookie, '?year=2030'))).toMatchObject({ rateYear: 2026, firstCents: 77, afterCents: 71, valueCents: 77000 });
  });

  it('an empty year is zero', async () => {
    const { cookie } = await signUp();
    expect(await j(await summary(cookie, '?year=2026'))).toMatchObject({ kmTenths: 0, valueCents: 0 });
  });

  it('year is required and must be 2000 to 2099', async () => {
    const { cookie } = await signUp();
    for (const qs of ['', '?year=', '?year=abc', '?year=1999', '?year=2100', '?year=2026.5', '?year=-2026', '?year=02026', '?year=2026x']) {
      expect((await summary(cookie, qs)).status, qs).toBe(422);
    }
    expect((await summary(cookie, '?year=2000')).status).toBe(200);
    expect((await summary(cookie, '?year=2099')).status).toBe(200);
  });

  it('only counts this company', async () => {
    const a = await signUp();
    const b = await signUp();
    await newTrip(a.cookie, { kmTenths: 500 });
    expect(await j(await summary(b.cookie, '?year=2026'))).toMatchObject({ kmTenths: 0 });
  });
});

describe('lists, edits, remove and restore', () => {
  it('lists newest first and filters by job and dates; bad filters are 422', async () => {
    const { cookie } = await signUp();
    const job = await newJob(cookie, (await newClient(cookie)).id);
    const a = (await newTrip(cookie, { tripDate: '2026-01-10' })).body;
    const b = (await newTrip(cookie, { tripDate: '2026-03-10', jobId: job.id })).body;
    const c = (await newTrip(cookie, { tripDate: '2026-05-10', jobId: job.id })).body;
    const ids = async (qs: string) => (await list(cookie, qs)).map((x) => x.id);
    expect(await ids('')).toEqual([c.id, b.id, a.id]);
    expect(await ids(`?jobId=${job.id}`)).toEqual([c.id, b.id]);
    expect(await ids('?from=2026-03-10')).toEqual([c.id, b.id]);
    expect(await ids('?to=2026-03-10')).toEqual([b.id, a.id]);
    for (const qs of ['?from=2026-13-01', '?to=x', '?jobId=', '?from=']) {
      expect((await api(`/api/trips${qs}`, get(cookie))).status, qs).toBe(422);
    }
  });

  it('PATCH changes fields and validates the whole result', async () => {
    const { cookie, companyId } = await signUp();
    const { body: t } = await newTrip(cookie);
    const res = await api(`/api/trips/${t.id}`, patch({ kmTenths: 3000, note: 'Changed' }, cookie));
    expect(await j(res)).toMatchObject({ kmTenths: 3000, note: 'Changed', tripDate: '2026-06-01' });
    expect((await api(`/api/trips/${t.id}`, patch({ kmTenths: 0 }, cookie))).status).toBe(422);
    expect((await api(`/api/trips/${t.id}`, patch({ note: null }, cookie))).status).toBe(200);
    expect((await auditRows(companyId, 'trip')).map((r) => r.action)).toEqual(['create', 'update', 'update']);
  });

  it('remove sets removed_at and drops it from lists; restore brings it back; both audit', async () => {
    const { cookie, companyId } = await signUp();
    const { body: t } = await newTrip(cookie);
    const res = await api(`/api/trips/${t.id}`, del(cookie));
    expect((await j(res)).removedAt).toBeTruthy();
    expect(await list(cookie)).toEqual([]);
    expect((await api(`/api/trips/${t.id}`, del(cookie))).status).toBe(409);
    expect((await api(`/api/trips/${t.id}`, patch({ kmTenths: 5 }, cookie))).status).toBe(409);
    const back = await api(`/api/trips/${t.id}/restore`, act(cookie));
    expect((await j(back)).removedAt).toBeNull();
    expect((await list(cookie)).map((x) => x.id)).toEqual([t.id]);
    expect((await api(`/api/trips/${t.id}/restore`, act(cookie))).status).toBe(409);
    expect((await auditRows(companyId, 'trip')).map((r) => r.action)).toEqual(['create', 'delete', 'restore']);
    const row = await env.DB.prepare(`SELECT COUNT(*) AS n FROM trips WHERE id = ?1`).bind(t.id).first<Json>();
    expect(row!.n).toBe(1);
  });

  it('company B gets 404 on A\'s trip for get, patch, delete and restore', async () => {
    const a = await signUp();
    const b = await signUp();
    const { body: t } = await newTrip(a.cookie);
    expect((await api(`/api/trips/${t.id}`, get(b.cookie))).status).toBe(404);
    expect((await api(`/api/trips/${t.id}`, patch({ kmTenths: 5 }, b.cookie))).status).toBe(404);
    expect((await api(`/api/trips/${t.id}`, del(b.cookie))).status).toBe(404);
    await api(`/api/trips/${t.id}`, del(a.cookie));
    expect((await api(`/api/trips/${t.id}/restore`, act(b.cookie))).status).toBe(404);
    expect(await list(b.cookie)).toEqual([]);
  });

  it('needs a session', async () => {
    expect((await api('/api/trips', get())).status).toBe(401);
    expect((await api('/api/trips/summary?year=2026', get())).status).toBe(401);
  });
});
