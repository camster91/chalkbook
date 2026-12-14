import type { Env } from '../env';
import { getSetting } from '../settings';

const VERIFY_URL = 'https://challenges.cloudflare.com/turnstile/v0/siteverify';

// Both keys are admin settings. Turnstile is used only when both are saved.
export async function turnstileKeys(db: D1Database): Promise<{ siteKey: string; secret: string } | null> {
  const [siteKey, secret] = [await getSetting(db, 'turnstile_site_key'), await getSetting(db, 'turnstile_secret')];
  return siteKey && secret ? { siteKey, secret } : null;
}

// True when Turnstile is off, or when Cloudflare confirms the token. Any failure to verify
// (no token, rejected token, network error) is false.
export async function turnstilePasses(env: Env, token: unknown, ip: string): Promise<boolean> {
  const keys = await turnstileKeys(env.DB);
  if (!keys) return true;
  if (typeof token !== 'string' || !token || token.length > 2048) return false;
  try {
    const form = new URLSearchParams({ secret: keys.secret, response: token });
    if (ip !== 'unknown') form.set('remoteip', ip);
    const res = await fetch(VERIFY_URL, { method: 'POST', body: form });
    const out = (await res.json()) as { success?: boolean };
    return out.success === true;
  } catch (err) {
    console.error('turnstile verify failed', err);
    return false;
  }
}
