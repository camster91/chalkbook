import type { Env } from './env';
import { getSetting, setSetting } from './settings';

export interface OutgoingAttachment {
  filename: string;
  type: string;
  content: Uint8Array;
}

export interface OutgoingEmail {
  to: string;
  subject: string;
  text: string;
  attachments?: OutgoingAttachment[];
}

// Keeps only the domain of any email address in an error message, so logs and the admin page
// never show who the email was for.
const hideAddresses = (s: string) => s.replace(/[^\s@<>"'(),;:]+@([^\s@<>"'(),;:]+)/g, '…@$1');

const domainOf = (to: string) => to.slice(to.lastIndexOf('@') + 1);

// A failed send is logged (recipient's domain and the error only, never the body or the
// address) and stored as `last_email_error` ({ at, message }) for the admin page, then rethrown.
async function recordFailure(env: Env, to: string, err: unknown): Promise<void> {
  // Email Service errors carry a code like E_RECIPIENT_PLAN_RESTRICTED; keep it in front.
  const code = typeof (err as { code?: unknown })?.code === 'string' ? `${(err as { code: string }).code}: ` : '';
  const message = hideAddresses(code + (err instanceof Error ? err.message : String(err))).slice(0, 300);
  console.error('email send failed', { toDomain: domainOf(to), error: message });
  try {
    await setSetting(env.DB, 'last_email_error', JSON.stringify({ at: new Date().toISOString(), message }));
  } catch (e) {
    console.error('could not store last_email_error', e instanceof Error ? e.message : 'error');
  }
}

// The one place that talks to the EMAIL binding. Tests replace the binding to capture messages.
// The "from" address is an admin setting (`email_from`), never a Cloudflare secret.
export async function sendEmail(env: Env, msg: OutgoingEmail): Promise<void> {
  try {
    const from = await getSetting(env.DB, 'email_from');
    if (!from) throw new Error('email_from setting is not set');
    await env.EMAIL.send({
      from,
      to: msg.to,
      subject: msg.subject,
      text: msg.text,
      ...(msg.attachments?.length
        ? { attachments: msg.attachments.map((a) => ({ disposition: 'attachment' as const, filename: a.filename, type: a.type, content: a.content })) }
        : {}),
    });
  } catch (err) {
    await recordFailure(env, msg.to, err);
    throw err;
  }
}
