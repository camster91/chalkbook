import { env } from 'cloudflare:workers';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { app } from '../src/worker/app';
import { sendEmail } from '../src/worker/email';
import { getSetting, setSetting } from '../src/worker/settings';
import { api, get, post, resetAuthState, signUp } from './helpers';

beforeEach(resetAuthState);
afterEach(() => vi.restoreAllMocks());

describe('public info', () => {
  it('signed out, returns only the support and privacy addresses (null when not set)', async () => {
    const empty = await api('/api/public-info');
    expect(empty.status).toBe(200);
    expect(await empty.json()).toEqual({ supportEmail: null, privacyContactEmail: null });

    await setSetting(env.DB, 'support_email', 'help@example.test');
    await setSetting(env.DB, 'privacy_contact_email', 'privacy@example.test');
    await setSetting(env.DB, 'google_client_secret', 'shh-secret');
    const res = await api('/api/public-info');
    const text = await res.text();
    expect(JSON.parse(text)).toEqual({ supportEmail: 'help@example.test', privacyContactEmail: 'privacy@example.test' });
    expect(text).not.toContain('shh-secret');
    expect(text).not.toContain('noreply@example.test');
  });
});

// An EMAIL binding that always fails, with a message that names the recipient.
function failingEnv() {
  return Object.assign(Object.create(env), {
    EMAIL: {
      async send() {
        throw Object.assign(new Error('destination address not verified: person@private.test'), { code: 'E_RECIPIENT_PLAN_RESTRICTED' });
      },
    },
  }) as typeof env;
}

describe('email errors', () => {
  it('a failed send is logged without the address, stored with a time, and still throws', async () => {
    const log = vi.spyOn(console, 'error').mockImplementation(() => {});
    const e = failingEnv();
    await expect(sendEmail(e, { to: 'person@private.test', subject: 'S', text: 'secret body' })).rejects.toThrow();
    const stored = JSON.parse((await getSetting(env.DB, 'last_email_error'))!) as { at: string; message: string };
    expect(stored.at).toMatch(/^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}(\.\d+)?Z$/);
    expect(stored.message).toContain('E_RECIPIENT_PLAN_RESTRICTED: destination address not verified');
    expect(stored.message).not.toContain('person@');
    expect(stored.message).toContain('private.test');
    const logged = JSON.stringify(log.mock.calls);
    expect(logged).not.toContain('person@');
    expect(logged).not.toContain('secret body');
    expect(logged).toContain('private.test');
  });

  it('a missing from address is stored as the error too', async () => {
    vi.spyOn(console, 'error').mockImplementation(() => {});
    await env.DB.prepare(`DELETE FROM settings WHERE key = 'email_from'`).run();
    await expect(sendEmail(env, { to: 'a@b.ca', subject: 'S', text: 'T' })).rejects.toThrow();
    const stored = JSON.parse((await getSetting(env.DB, 'last_email_error'))!) as { message: string };
    expect(stored.message).toContain('email_from');
  });

  it('the admin settings show the last email error read-only; PUT cannot set it', async () => {
    vi.spyOn(console, 'error').mockImplementation(() => {});
    const { cookie } = await signUp({ isAdmin: true });
    const none = (await (await api('/api/admin/settings', get(cookie))).json()) as Record<string, unknown>;
    expect(none.last_email_error).toBeNull();
    await sendEmail(failingEnv(), { to: 'x@y.ca', subject: 'S', text: 'T' }).catch(() => {});
    const got = (await (await api('/api/admin/settings', get(cookie))).json()) as {
      last_email_error: { at: string; message: string } | null;
    };
    expect(got.last_email_error?.message).toContain('destination address not verified');
    const res = await api('/api/admin/settings', post({ last_email_error: 'x' }, cookie, 'PUT'));
    expect(res.status).toBe(422);
  });

  it('a sign-in link that cannot be sent answers 503 email_failed, not ok', async () => {
    vi.spyOn(console, 'error').mockImplementation(() => {});
    const req = new Request('https://x/api/auth/link', {
      method: 'POST',
      headers: { 'content-type': 'application/json', origin: 'https://x', 'cf-connecting-ip': '10.9.9.9' },
      body: JSON.stringify({ email: 'a@b.ca' }),
    });
    const res = await app.request(req, undefined, failingEnv());
    expect(res.status).toBe(503);
    expect(await res.json()).toEqual({ error: 'email_failed' });
    expect(await getSetting(env.DB, 'last_email_error')).not.toBeNull();
  });
});
