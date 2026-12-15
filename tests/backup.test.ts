import { env } from 'cloudflare:workers';
import { strFromU8, unzipSync } from 'fflate';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { APP_NAME } from '../src/shared/brand';
import { BACKUP_BODY, BACKUPS_PER_RUN, D1_QUERY_LIMIT, MAX_ATTACH_BYTES, QUERIES_PER_COMPANY, sendMonthlyBackups } from '../src/worker/backup';
import { readUpTo, zipStream } from '../src/worker/export/zip';
import { purgeRemovedReceipts } from '../src/worker/purge';
import worker from '../src/worker/index';
import { CRON_BACKUP, CRON_PURGE } from '../src/worker/crons';
import wranglerConfig from '../wrangler.jsonc?raw';
import { setSetting } from '../src/worker/settings';
import { api, post, resetAuthState, signUp } from './helpers';
import { del, j, newClient } from './doc-helpers';

beforeEach(resetAuthState);
afterEach(() => vi.restoreAllMocks());

const PNG = new Uint8Array([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a, 1, 2, 3, 4]);
const NOW = new Date('2026-12-01T13:00:00Z');

interface Captured {
  to: string;
  subject: string;
  text?: string;
  attachments?: { filename: string; type: string; disposition: string; content: Uint8Array }[];
}

function mailEnv(failFor: string[] = []) {
  const sent: Captured[] = [];
  const e = Object.assign(Object.create(env), {
    EMAIL: {
      async send(msg: Captured) {
        if (failFor.includes(msg.to)) throw new Error('send failed');
        sent.push(msg);
        return { messageId: `m-${sent.length}` };
      },
    },
  }) as typeof env;
  return { e, sent };
}

async function company(email: string, clientName: string) {
  const s = await signUp({ email });
  await newClient(s.cookie, { name: clientName });
  return s;
}

const logRows = async (companyId: string) =>
  (await env.DB.prepare(`SELECT ok, bytes, sent_at FROM backup_log WHERE company_id = ?1`).bind(companyId).all<{ ok: number; bytes: number; sent_at: string }>()).results;

describe('monthly backup', () => {
  it('the body text is exact', () => {
    expect(BACKUP_BODY).toBe(
      `Here is this month's copy of your ${APP_NAME} records. CRA requires business records to be kept in Canada, so save this file on a computer or drive you keep in Canada.`,
    );
  });

  it('two companies get one email each with only their own records attached', async () => {
    const a = await company('a@example.test', 'Alpha Client');
    const b = await company('b@example.test', 'Beta Client');
    const { e, sent } = mailEnv();
    await sendMonthlyBackups(e, NOW);
    expect(sent).toHaveLength(2);
    for (const [s, own, theirs] of [[a, 'Alpha', 'Beta'], [b, 'Beta', 'Alpha']] as const) {
      const msg = sent.find((m) => m.to === (s === a ? 'a@example.test' : 'b@example.test'))!;
      expect(msg.text).toBe(BACKUP_BODY);
      expect(msg.subject).toContain(APP_NAME);
      expect(msg.attachments).toHaveLength(1);
      expect(msg.attachments![0]).toMatchObject({ disposition: 'attachment', type: 'application/zip' });
      expect(msg.attachments![0].filename).toMatch(new RegExp(`^${APP_NAME.toLowerCase()}-records-\\d{4}-\\d{2}-\\d{2}\\.zip$`));
      const files = unzipSync(msg.attachments![0].content);
      const all = Object.values(files).map((d) => strFromU8(d)).join('\n');
      expect(all).toContain(`${own} Client`);
      expect(all).not.toContain(`${theirs} Client`);
      expect(strFromU8(files['company.csv'])).toContain(s.companyId);
      const log = await logRows(s.companyId);
      expect(log).toHaveLength(1);
      expect(log[0].ok).toBe(1);
      expect(log[0].bytes).toBe(msg.attachments![0].content.byteLength);
    }
  });

  it('a rerun in the same month sends nothing again; next month sends again', async () => {
    await company('a@example.test', 'Alpha Client');
    const { e, sent } = mailEnv();
    await sendMonthlyBackups(e, NOW);
    await sendMonthlyBackups(e, new Date('2026-12-15T00:00:00Z'));
    expect(sent).toHaveLength(1);
    await sendMonthlyBackups(e, new Date('2027-01-01T13:00:00Z'));
    expect(sent).toHaveLength(2);
  });

  it('a failed send for the first company still sends the second and logs ok = 0', async () => {
    const err = vi.spyOn(console, 'error').mockImplementation(() => {});
    const a = await company('a@example.test', 'Alpha Client');
    const b = await company('b@example.test', 'Beta Client');
    const { e, sent } = mailEnv(['a@example.test']);
    await sendMonthlyBackups(e, NOW);
    expect(sent.map((m) => m.to)).toEqual(['b@example.test']);
    expect((await logRows(a.companyId)).map((r) => r.ok)).toEqual([0]);
    expect((await logRows(b.companyId)).map((r) => r.ok)).toEqual([1]);
    expect(err).toHaveBeenCalled();
    expect(JSON.stringify(err.mock.calls)).not.toContain('Alpha Client');
    // A failed month is tried again on the next run.
    const retry = mailEnv();
    await sendMonthlyBackups(retry.e, NOW);
    expect(retry.sent.map((m) => m.to)).toEqual(['a@example.test']);
  });

  it('over 5 MB: a sign-in download link instead of an attachment', async () => {
    const a = await company('a@example.test', 'Alpha Client');
    await setSetting(env.DB, 'app_url', 'https://app.example.test/');
    const big = crypto.getRandomValues(new Uint8Array(65536));
    const blob = new Uint8Array(2_000_000);
    for (let i = 0; i < blob.length; i += big.length) blob.set(big.subarray(0, Math.min(big.length, blob.length - i)), i);
    blob.set(PNG);
    for (let i = 0; i < 3; i++) {
      const ex = await j(await api('/api/expenses', post({ expenseDate: '2026-06-01', category: 'materials', totalCents: 100 }, a.cookie)));
      expect((await api(`/api/expenses/${ex.id}/receipt`, { method: 'PUT', headers: { cookie: a.cookie }, body: blob })).status).toBe(200);
    }
    const { e, sent } = mailEnv();
    await sendMonthlyBackups(e, NOW);
    expect(sent).toHaveLength(1);
    expect(sent[0].attachments).toBeUndefined();
    expect(sent[0].text).toBe(
      `${BACKUP_BODY}\n\nYour records are too large to attach this month. Download them here (you will need to sign in):\nhttps://app.example.test/api/export/all`,
    );
    const log = await logRows(a.companyId);
    expect(log[0].ok).toBe(1);
    expect(log[0].bytes).toBeGreaterThan(MAX_ATTACH_BYTES);
  });

  it('over 5 MB with no app_url set: no email, logged ok = 0', async () => {
    const err = vi.spyOn(console, 'error').mockImplementation(() => {});
    const a = await company('a@example.test', 'Alpha Client');
    const big = new Uint8Array(2_000_000);
    crypto.getRandomValues(big.subarray(0, 65536));
    for (let i = 65536; i < big.length; i += 65536) big.copyWithin(i, 0, Math.min(65536, big.length - i));
    big.set(PNG);
    for (let i = 0; i < 3; i++) {
      const ex = await j(await api('/api/expenses', post({ expenseDate: '2026-06-01', category: 'materials', totalCents: 100 }, a.cookie)));
      await api(`/api/expenses/${ex.id}/receipt`, { method: 'PUT', headers: { cookie: a.cookie }, body: big });
    }
    const { e, sent } = mailEnv();
    await sendMonthlyBackups(e, NOW);
    expect(sent).toHaveLength(0);
    expect((await logRows(a.companyId)).map((r) => r.ok)).toEqual([0]);
    expect(err).toHaveBeenCalled();
  });
});

// Counts every D1 query (a batch counts as one), the way D1's per-invocation limit does.
function countingEnv(base: typeof env) {
  let n = 0;
  const wrapStmt = (st: D1PreparedStatement): D1PreparedStatement =>
    new Proxy(st, {
      get(t, k) {
        if (k === 'bind') return (...a: unknown[]) => wrapStmt(t.bind(...a));
        if (k === 'first' || k === 'all' || k === 'run' || k === 'raw') return (...a: unknown[]) => (n++, (t as any)[k](...a));
        const v = (t as any)[k];
        return typeof v === 'function' ? v.bind(t) : v;
      },
    });
  const DB = new Proxy(base.DB, {
    get(t, k) {
      if (k === 'prepare') return (sql: string) => wrapStmt(t.prepare(sql));
      if (k === 'batch') return (sts: D1PreparedStatement[]) => (n++, t.batch(sts));
      const v = (t as any)[k];
      return typeof v === 'function' ? v.bind(t) : v;
    },
  });
  // defineProperty, not assignment: a setter on env would change env.DB for every later test.
  return { e: Object.create(base, { DB: { value: DB } }) as typeof env, count: () => n };
}

describe('backup query budget', () => {
  it('a company with a little of everything stays inside the per-company estimate, and a full run inside half the D1 limit', async () => {
    const a = await company('a@example.test', 'Alpha Client');
    const ex = await j(await api('/api/expenses', post({ expenseDate: '2026-06-01', category: 'materials', totalCents: 100 }, a.cookie)));
    await api(`/api/expenses/${ex.id}/receipt`, { method: 'PUT', headers: { cookie: a.cookie }, body: PNG });
    const { e: mail, sent } = mailEnv();
    const { e, count } = countingEnv(mail);
    await sendMonthlyBackups(e, NOW);
    expect(sent).toHaveLength(1);
    // The run itself: one list query, then the company.
    expect(count() - 1).toBeLessThanOrEqual(QUERIES_PER_COMPANY);
    expect(1 + BACKUPS_PER_RUN * QUERIES_PER_COMPANY).toBeLessThanOrEqual(D1_QUERY_LIMIT / 2);
  });

  it('each run backs up at most BACKUPS_PER_RUN companies; the next run carries on', async () => {
    for (let i = 0; i < BACKUPS_PER_RUN + 2; i++) await signUp({ email: `c${i}@example.test` });
    const { e, sent } = mailEnv();
    await sendMonthlyBackups(e, NOW);
    expect(sent).toHaveLength(BACKUPS_PER_RUN);
    await sendMonthlyBackups(e, new Date('2026-12-01T14:00:00Z'));
    expect(sent).toHaveLength(BACKUPS_PER_RUN + 2);
    expect(new Set(sent.map((m) => m.to)).size).toBe(BACKUPS_PER_RUN + 2);
    await sendMonthlyBackups(e, new Date('2026-12-01T15:00:00Z'));
    expect(sent).toHaveLength(BACKUPS_PER_RUN + 2);
  });

  it('a company that failed three times this month is not tried again until next month', async () => {
    vi.spyOn(console, 'error').mockImplementation(() => {});
    const a = await company('a@example.test', 'Alpha Client');
    const bad = mailEnv(['a@example.test']);
    for (let h = 0; h < 4; h++) await sendMonthlyBackups(bad.e, new Date(`2026-12-01T1${h}:00:00Z`));
    expect((await logRows(a.companyId)).map((r) => r.ok)).toEqual([0, 0, 0]);
    const good = mailEnv();
    await sendMonthlyBackups(good.e, new Date('2026-12-02T10:00:00Z'));
    expect(good.sent).toHaveLength(0);
    await sendMonthlyBackups(good.e, new Date('2027-01-01T00:00:00Z'));
    expect(good.sent).toHaveLength(1);
  });
});

describe('receipt purge', () => {
  const day = 86_400_000;
  async function removedWithReceipt(cookie: string, companyId: string, removedAt: Date | null) {
    const ex = await j(await api('/api/expenses', post({ expenseDate: '2026-06-01', category: 'materials', totalCents: 100 }, cookie)));
    await api(`/api/expenses/${ex.id}/receipt`, { method: 'PUT', headers: { cookie }, body: PNG });
    if (removedAt) {
      await api(`/api/expenses/${ex.id}`, del(cookie));
      await env.DB.prepare(`UPDATE expenses SET removed_at = ?3 WHERE company_id = ?1 AND id = ?2`).bind(companyId, ex.id, removedAt.toISOString()).run();
    }
    return ex.id as string;
  }
  const row = (id: string) => env.DB.prepare(`SELECT receipt_key, receipt_bytes FROM expenses WHERE id = ?1`).bind(id).first<{ receipt_key: string | null; receipt_bytes: number }>();

  it('erases receipts of expenses removed more than 30 days ago, with a system audit row; leaves the rest', async () => {
    const log = vi.spyOn(console, 'log').mockImplementation(() => {});
    const now = new Date('2026-12-14T08:00:00Z');
    const a = await signUp();
    const b = await signUp();
    const old = await removedWithReceipt(a.cookie, a.companyId, new Date(now.getTime() - 31 * day));
    const recent = await removedWithReceipt(a.cookie, a.companyId, new Date(now.getTime() - 29 * day));
    const kept = await removedWithReceipt(a.cookie, a.companyId, null);
    const otherOld = await removedWithReceipt(b.cookie, b.companyId, new Date(now.getTime() - 40 * day));

    await purgeRemovedReceipts(env, now);

    expect(await row(old)).toEqual({ receipt_key: null, receipt_bytes: 0 });
    expect(await env.RECEIPTS.head(`receipts/${a.companyId}/${old}`)).toBeNull();
    expect(await row(otherOld)).toEqual({ receipt_key: null, receipt_bytes: 0 });
    for (const id of [recent, kept]) {
      expect((await row(id))!.receipt_key).toBe(`receipts/${a.companyId}/${id}`);
      expect(await env.RECEIPTS.head(`receipts/${a.companyId}/${id}`)).not.toBeNull();
    }
    const audit = await env.DB.prepare(`SELECT company_id, actor, action FROM audit_log WHERE entity_id = ?1 ORDER BY at DESC, rowid DESC`).bind(old).first();
    expect(audit).toEqual({ company_id: a.companyId, actor: 'system', action: 'update' });
    const otherAudit = await env.DB.prepare(`SELECT company_id, actor FROM audit_log WHERE entity_id = ?1 AND actor = 'system'`).bind(otherOld).first();
    expect(otherAudit).toEqual({ company_id: b.companyId, actor: 'system' });
    expect(log).toHaveBeenCalledWith('receipts purged', 2);

    // Running again finds nothing more.
    await purgeRemovedReceipts(env, now);
    expect(log).toHaveBeenLastCalledWith('receipts purged', 0);
  });

  it('stops inside its query budget and finishes the rest on the next run', async () => {
    const log = vi.spyOn(console, 'log').mockImplementation(() => {});
    const now = new Date('2026-12-14T08:00:00Z');
    const a = await signUp();
    const ids = [
      await removedWithReceipt(a.cookie, a.companyId, new Date(now.getTime() - 31 * day)),
      await removedWithReceipt(a.cookie, a.companyId, new Date(now.getTime() - 32 * day)),
      await removedWithReceipt(a.cookie, a.companyId, new Date(now.getTime() - 33 * day)),
    ];
    // 1 for the company list, then 1 per company and 1 per receipt: 4 leaves room for 2 receipts.
    expect(await purgeRemovedReceipts(env, now, { queryBudget: 4 })).toBe(2);
    expect(await purgeRemovedReceipts(env, now, { queryBudget: 4 })).toBe(1);
    for (const id of ids) expect((await row(id))!.receipt_key).toBeNull();
    log.mockRestore();
  });

  it('clears expired sessions, old sign-in tokens, old write counters and long-expired upload links', async () => {
    vi.spyOn(console, 'log').mockImplementation(() => {});
    const now = new Date('2026-12-14T08:00:00Z');
    const a = await signUp();
    const iso = (ms: number) => new Date(now.getTime() + ms).toISOString();
    await env.DB.batch([
      env.DB.prepare(`INSERT INTO sessions (id, user_id, expires_at) VALUES ('old', ?1, ?2), ('live', ?1, ?3)`).bind(a.userId, iso(-day), iso(day)),
      env.DB.prepare(`INSERT INTO login_tokens (token_hash, email, expires_at) VALUES ('t-old', 'x@y.ca', ?1), ('t-new', 'x@y.ca', ?2)`).bind(iso(-2 * day), iso(60_000)),
      env.DB.prepare(`INSERT INTO rate_limits (key, window_start, count) VALUES ('writes:x', ?1, 3), ('writes:y', ?2, 3)`).bind(iso(-3 * 3_600_000), iso(-60_000)),
      env.DB.prepare(`INSERT INTO upload_links (token_hash, company_id, expense_id, expires_at) VALUES ('u-old', ?1, 'e', ?2), ('u-new', ?1, 'e', ?3)`).bind(a.companyId, iso(-31 * day), iso(-day)),
    ]);
    await purgeRemovedReceipts(env, now);
    const keys = async (sql: string) => (await env.DB.prepare(sql).all<{ k: string }>()).results.map((r) => r.k).sort();
    expect(await keys(`SELECT id AS k FROM sessions WHERE id IN ('old', 'live')`)).toEqual(['live']);
    expect(await keys(`SELECT token_hash AS k FROM login_tokens`)).toEqual(['t-new']);
    expect(await keys(`SELECT key AS k FROM rate_limits WHERE key LIKE 'writes:%'`)).toEqual(['writes:y']);
    expect(await keys(`SELECT token_hash AS k FROM upload_links`)).toEqual(['u-new']);
  });
});

describe('receipt purge and a restore at the same time', () => {
  it('an expense restored after it was selected keeps its receipt, gets no audit row and is not counted', async () => {
    const log = vi.spyOn(console, 'log').mockImplementation(() => {});
    const now = new Date('2026-12-14T08:00:00Z');
    const a = await signUp();
    const ids: string[] = [];
    for (let i = 0; i < 2; i++) {
      const ex = await j(await api('/api/expenses', post({ expenseDate: '2026-06-01', category: 'materials', totalCents: 100 }, a.cookie)));
      await api(`/api/expenses/${ex.id}/receipt`, { method: 'PUT', headers: { cookie: a.cookie }, body: PNG });
      await api(`/api/expenses/${ex.id}`, del(a.cookie));
      await env.DB.prepare(`UPDATE expenses SET removed_at = ?2 WHERE id = ?1`).bind(ex.id, new Date(now.getTime() - 31 * 86_400_000).toISOString()).run();
      ids.push(ex.id);
    }
    const [restored, purged] = ids;
    const count = await purgeRemovedReceipts(env, now, {
      afterSelect: async (_companyId, selected) => {
        expect([...selected].sort()).toEqual([...ids].sort());
        expect((await api(`/api/expenses/${restored}/restore`, post({}, a.cookie))).status).toBe(200);
      },
    });
    expect(count).toBe(1);
    expect(log).toHaveBeenCalledWith('receipts purged', 1);
    const row = await env.DB.prepare(`SELECT receipt_key, receipt_bytes, removed_at FROM expenses WHERE id = ?1`).bind(restored).first();
    expect(row).toEqual({ receipt_key: `receipts/${a.companyId}/${restored}`, receipt_bytes: PNG.length, removed_at: null });
    expect(await env.RECEIPTS.head(`receipts/${a.companyId}/${restored}`)).not.toBeNull();
    const sys = await env.DB.prepare(`SELECT COUNT(*) AS n FROM audit_log WHERE entity_id = ?1 AND actor = 'system'`).bind(restored).first('n');
    expect(sys).toBe(0);
    expect(await env.RECEIPTS.head(`receipts/${a.companyId}/${purged}`)).toBeNull();
    expect(await env.DB.prepare(`SELECT receipt_key FROM expenses WHERE id = ?1`).bind(purged).first('receipt_key')).toBeNull();
  });
});

describe('scheduled handler', () => {
  it('runs the purge on its cron and the backup on its cron', async () => {
    const log = vi.spyOn(console, 'log').mockImplementation(() => {});
    await signUp({ email: 'a@example.test' });
    const { e, sent } = mailEnv();
    const waits: Promise<unknown>[] = [];
    const ctx = { waitUntil: (p: Promise<unknown>) => waits.push(p), passThroughOnException() {}, props: {} } as unknown as ExecutionContext;
    await worker.scheduled!({ cron: '0 8 * * *', scheduledTime: Date.now(), noRetry() {} } as ScheduledController, e, ctx);
    await Promise.all(waits);
    expect(sent).toHaveLength(0);
    expect(log).toHaveBeenCalledWith('receipts purged', 0);
    await worker.scheduled!({ cron: CRON_BACKUP, scheduledTime: Date.now(), noRetry() {} } as ScheduledController, e, ctx);
    await Promise.all(waits);
    expect(sent).toHaveLength(1);
    // Days 2 and 3 run it again: a company already backed up this month is skipped, so a run cut
    // short on the 1st resumes where it stopped and nobody gets two emails.
    await worker.scheduled!({ cron: CRON_BACKUP, scheduledTime: Date.now(), noRetry() {} } as ScheduledController, e, ctx);
    await Promise.all(waits);
    expect(sent).toHaveLength(1);
  });

  it('the backup runs every hour on the 1st, 2nd and 3rd; wrangler.jsonc has the same schedules', () => {
    expect(CRON_BACKUP).toBe('0 * 1-3 * *');
    expect(wranglerConfig).toContain(`"crons": ["${CRON_BACKUP}", "${CRON_PURGE}"]`);
    expect(wranglerConfig).not.toContain('--test-scheduled');
  });
});

describe('capped zip reading', () => {
  it('stops one byte past the cap and cancels the zip; under the cap returns the bytes', async () => {
    const make = () =>
      zipStream(async (zip) => {
        await zip.text('a.txt', (function* () {
          for (let i = 0; i < 200; i++) yield `${crypto.randomUUID()}\n`.repeat(50);
        })());
      });
    const over = await readUpTo(make(), 1000);
    expect(over.bytes).toBeNull();
    expect(over.size).toBeGreaterThan(1000);
    const all = await readUpTo(make(), 10_000_000);
    expect(all.bytes!.byteLength).toBe(all.size);
    expect(strFromU8(unzipSync(all.bytes!)['a.txt']).length).toBe(200 * 50 * 37);
  });
});
