import { env } from 'cloudflare:workers';
import { app } from '../src/worker/app';
import { createSession } from '../src/worker/auth/session';
import { setSetting } from '../src/worker/settings';
import type { Province } from '../src/worker/tax/rates';

export interface SentEmail {
  from: unknown;
  to: unknown;
  subject: string;
  text?: string;
}

export const sentEmails: SentEmail[] = [];

// The real EMAIL binding is replaced so tests can read what would have been sent.
const mockEmail = {
  async send(msg: SentEmail) {
    sentEmails.push(msg);
    return { messageId: `test-${sentEmails.length}` };
  },
};

export const testEnv = Object.assign(Object.create(env), { EMAIL: mockEmail }) as typeof env;

let ipCounter = 0;

// Calls the worker in-process. Each call gets its own client IP unless one is given, so the
// per-IP sign-in limit does not leak between tests.
// Writes carry the app's own Origin unless the test sets one (or passes `origin: null` to omit it).
export async function api(
  path: string,
  init: RequestInit & { ip?: string; origin?: string | null } = {},
): Promise<Response> {
  const { ip, origin, ...rest } = init;
  const headers = new Headers(rest.headers);
  const method = (rest.method ?? 'GET').toUpperCase();
  if (method !== 'GET' && method !== 'HEAD' && origin !== null && !headers.has('origin')) {
    headers.set('origin', origin ?? 'https://x');
  }
  if (!headers.has('cf-connecting-ip')) headers.set('cf-connecting-ip', ip ?? `10.0.0.${++ipCounter % 250}`);
  return app.request(`https://x${path}`, { ...rest, headers }, testEnv);
}

export function post(body: unknown, cookie?: string, method = 'POST'): RequestInit {
  return {
    method,
    headers: { 'content-type': 'application/json', ...(cookie ? { cookie } : {}) },
    body: JSON.stringify(body),
  };
}

export const get = (cookie?: string): RequestInit => ({ headers: cookie ? { cookie } : {} });

export const verifyGet = (token: string) => api(`/api/auth/verify?token=${token}`, { redirect: 'manual' });
export const verifyPost = (token: string) =>
  api('/api/auth/verify', {
    method: 'POST',
    redirect: 'manual',
    headers: { 'content-type': 'application/x-www-form-urlencoded' },
    body: `token=${token}`,
  });

export function lastEmailToken(): string {
  const m = /token=([0-9a-f]{64})/.exec(sentEmails.at(-1)?.text ?? '');
  if (!m) throw new Error('no sign-in email captured');
  return m[1];
}

export async function resetAuthState(): Promise<void> {
  sentEmails.length = 0;
  for (const t of ['audit_log', 'backup_log', 'upload_links', 'document_lines', 'payments', 'expenses', 'trips', 'deposits', 'documents', 'jobs', 'contacts', 'sessions', 'login_tokens', 'rate_limits', 'users', 'companies', 'settings']) {
    await env.DB.prepare(`DELETE FROM ${t}`).run();
  }
  await setSetting(env.DB, 'email_from', 'noreply@example.test');
}

// Inserts a user, a company and a session directly. Returns the cookie header value.
export async function signUp(
  opts: {
    email?: string; province?: Province; gstRegistered?: boolean; gstRegisteredFrom?: string | null; isAdmin?: boolean;
    // A registered company has a GST/HST number unless the test passes null.
    gstNumber?: string | null;
  } = {},
): Promise<{ cookie: string; companyId: string; userId: string }> {
  const userId = crypto.randomUUID();
  const companyId = crypto.randomUUID();
  const now = new Date().toISOString();
  const email = opts.email ?? `${userId}@example.test`;
  const registered = opts.gstRegistered ?? true;
  await env.DB.batch([
    env.DB
      .prepare(
        `INSERT INTO companies (id, name, province, gst_registered, gst_registered_from, year_end_month, created_at,
           books_start, time_zone, gst_number)
         VALUES (?1, ?2, ?3, ?4, ?5, 12, ?6, ?7, 'America/Toronto', ?8)`,
      )
      .bind(
        companyId,
        'Test Co',
        opts.province ?? 'ON',
        registered ? 1 : 0,
        registered ? (opts.gstRegisteredFrom === undefined ? '2020-01-01' : opts.gstRegisteredFrom) : null,
        now,
        now.slice(0, 10),
        registered ? (opts.gstNumber === undefined ? '123456789RT0001' : opts.gstNumber) : null,
      ),
    env.DB.prepare(`INSERT INTO users (id, company_id, email, is_admin, created_at) VALUES (?1, ?2, ?3, ?4, ?5)`).bind(userId, companyId, email, opts.isAdmin ? 1 : 0, now),
  ]);
  const raw = await createSession(env.DB, userId);
  return { cookie: `cb_session=${raw}`, companyId, userId };
}

// Signs in through the real link flow; the user has no company yet.
export async function signInByLink(email: string): Promise<string> {
  await api('/api/auth/link', post({ email }));
  const res = await verifyPost(lastEmailToken());
  return /cb_session=[^;]+/.exec(res.headers.get('set-cookie') ?? '')![0];
}
