import { auditStatement } from '../audit';
import { bad, isFail, type Fail } from '../company-fields';
import type { CompanyRow } from '../company';
import { kmRate, mileageValueCents } from '../tax/mileage';
import { newId, type CompanyDb } from '../tenant';
import { checkDate } from './ledger';
import { dateFilters, jobFilter, jobProblem, optId, optText } from './links';
import { aiClears, conflict, fail, notFound, ok, type Actor, type Result } from './types';

const MAX_NOTE = 500;
const MAX_KM_TENTHS = 10_000_000; // 1,000,000 km

export interface TripRow {
  id: string;
  job_id: string | null;
  trip_date: string;
  km_tenths: number;
  note: string | null;
  entered_by: 'user' | 'ai';
  confirmed_at: string | null;
  removed_at: string | null;
}

export function tripJson(r: TripRow) {
  return {
    id: r.id,
    jobId: r.job_id,
    tripDate: r.trip_date,
    kmTenths: r.km_tenths,
    note: r.note,
    enteredBy: r.entered_by,
    confirmedAt: r.confirmed_at,
    removedAt: r.removed_at,
  };
}
export type TripOut = ReturnType<typeof tripJson>;

const SELECT_TRIP = `SELECT id, job_id, trip_date, km_tenths, note, entered_by, confirmed_at, removed_at FROM trips`;

function getRow(cdb: CompanyDb, id: string): Promise<TripRow | null> {
  return cdb.first<TripRow>(`${SELECT_TRIP} WHERE company_id = ?1 AND id = ?2`, id);
}

async function view(cdb: CompanyDb, id: string): Promise<TripOut> {
  return tripJson((await getRow(cdb, id))!);
}

export async function getTrip(cdb: CompanyDb, _company: CompanyRow, id: string): Promise<Result<TripOut>> {
  const row = await getRow(cdb, id);
  return row ? ok(tripJson(row)) : notFound;
}

export async function listTrips(
  cdb: CompanyDb,
  _company: CompanyRow,
  query: Record<string, string | undefined>,
): Promise<Result<TripOut[]>> {
  const params: unknown[] = [];
  const where = ['company_id = ?1', 'removed_at IS NULL'];
  const job = jobFilter(query, 'job_id', params);
  if (isFail(job)) return fail(job);
  if (job) where.push(job);
  const dates = dateFilters(query, 'trip_date', params);
  if (isFail(dates)) return fail(dates);
  where.push(...dates);
  const rows = await cdb.all<TripRow>(`${SELECT_TRIP} WHERE ${where.join(' AND ')} ORDER BY trip_date DESC, rowid DESC`, ...params);
  return ok(rows.map(tripJson));
}

interface Checked {
  tripDate: string;
  kmTenths: number;
  jobId: string | null;
  note: string | null;
}

async function check(cdb: CompanyDb, b: Record<string, unknown>): Promise<Checked | Fail> {
  const tripDate = checkDate(b.tripDate, 'tripDate');
  if (isFail(tripDate)) return tripDate;
  const km = b.kmTenths;
  if (typeof km !== 'number' || !Number.isSafeInteger(km) || km <= 0 || km > MAX_KM_TENTHS) return bad('kmTenths');
  const jobId = optId(b.jobId, 'jobId');
  if (isFail(jobId)) return jobId;
  const note = optText(b.note, 'note', MAX_NOTE);
  if (isFail(note)) return note;
  const problem = await jobProblem(cdb, jobId);
  if (problem) return problem;
  return { tripDate, kmTenths: km, jobId, note };
}

const isObject = (v: unknown): v is Record<string, unknown> => typeof v === 'object' && v !== null && !Array.isArray(v);
const storedValues = (r: TripRow): Record<string, unknown> => ({
  tripDate: r.trip_date, kmTenths: r.km_tenths, jobId: r.job_id, note: r.note,
});
const FIELDS = ['tripDate', 'kmTenths', 'jobId', 'note'];

export async function createTrip(
  cdb: CompanyDb,
  _company: CompanyRow,
  input: unknown,
  actor: Actor,
  now: Date = new Date(),
): Promise<Result<TripOut>> {
  if (!isObject(input)) return fail(bad('body'));
  const v = await check(cdb, input);
  if (isFail(v)) return fail(v);
  const id = newId();
  const at = now.toISOString();
  await cdb.batch([
    {
      sql: `INSERT INTO trips (id, company_id, job_id, trip_date, km_tenths, note, entered_by, confirmed_at)
        VALUES (?2, ?1, ?3, ?4, ?5, ?6, ?7, ?8)`,
      params: [id, v.jobId, v.tripDate, v.kmTenths, v.note, actor.actor, actor.actor === 'user' ? at : null],
    },
    auditStatement({ ...actor, entity: 'trip', entityId: id, action: 'create', after: v }),
  ]);
  return ok(await view(cdb, id));
}

export async function updateTrip(
  cdb: CompanyDb,
  _company: CompanyRow,
  id: string,
  input: unknown,
  actor: Actor,
): Promise<Result<TripOut>> {
  const row = await getRow(cdb, id);
  if (!row) return notFound;
  if (!isObject(input)) return fail(bad('body'));
  if (row.removed_at) return conflict('removed');
  const merged = storedValues(row);
  for (const k of FIELDS) if (Object.prototype.hasOwnProperty.call(input, k)) merged[k] = input[k];
  const v = await check(cdb, merged);
  if (isFail(v)) return fail(v);
  await cdb.batch([
    {
      sql: `UPDATE trips SET job_id = ?3, trip_date = ?4, km_tenths = ?5, note = ?6${aiClears(actor)}
        WHERE company_id = ?1 AND id = ?2 AND removed_at IS NULL`,
      params: [id, v.jobId, v.tripDate, v.kmTenths, v.note],
    },
    auditStatement({ ...actor, entity: 'trip', entityId: id, action: 'update', before: storedValues(row), after: v }),
  ]);
  return ok(await view(cdb, id));
}

export async function removeTrip(cdb: CompanyDb, _company: CompanyRow, id: string, actor: Actor, now: Date = new Date()): Promise<Result<TripOut>> {
  const row = await getRow(cdb, id);
  if (!row) return notFound;
  if (row.removed_at) return conflict('already_removed');
  await cdb.batch([
    { sql: `UPDATE trips SET removed_at = ?3 WHERE company_id = ?1 AND id = ?2 AND removed_at IS NULL`, params: [id, now.toISOString()] },
    auditStatement({ ...actor, entity: 'trip', entityId: id, action: 'delete', before: tripJson(row) }),
  ]);
  return ok(await view(cdb, id));
}

export async function restoreTrip(cdb: CompanyDb, _company: CompanyRow, id: string, actor: Actor): Promise<Result<TripOut>> {
  const row = await getRow(cdb, id);
  if (!row) return notFound;
  if (!row.removed_at) return conflict('not_removed');
  await cdb.batch([
    { sql: `UPDATE trips SET removed_at = NULL WHERE company_id = ?1 AND id = ?2 AND removed_at IS NOT NULL`, params: [id] },
    auditStatement({ ...actor, entity: 'trip', entityId: id, action: 'restore', after: { removedAt: null } }),
  ]);
  return ok(await view(cdb, id));
}

export interface TripSummary {
  year: number;
  kmTenths: number;
  valueCents: number;
  rateYear: number;
  firstCents: number;
  afterCents: number;
}

// GET /api/trips/summary?year=. The calendar year's non-removed trips at CRA per-km rates.
export async function tripsSummary(
  cdb: CompanyDb,
  company: CompanyRow,
  query: Record<string, string | undefined>,
): Promise<Result<TripSummary>> {
  const raw = query.year;
  if (raw === undefined || !/^\d{4}$/.test(raw)) return fail(bad('year'));
  const year = Number(raw);
  if (year < 2000 || year > 2099) return fail(bad('year'));
  const row = await cdb.first<{ n: number }>(
    `SELECT COALESCE(SUM(km_tenths), 0) AS n FROM trips
     WHERE company_id = ?1 AND removed_at IS NULL AND trip_date >= ?2 AND trip_date <= ?3`,
    `${year}-01-01`,
    `${year}-12-31`,
  );
  const kmTenths = row?.n ?? 0;
  const { firstCents, afterCents, rateYear } = kmRate(year, company.province);
  return ok({ year, kmTenths, valueCents: mileageValueCents(kmTenths, year, company.province), rateYear, firstCents, afterCents });
}
