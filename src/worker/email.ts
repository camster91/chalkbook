import type { Env } from './env';
import { getSetting } from './settings';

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

// The one place that talks to the EMAIL binding. Tests replace the binding to capture messages.
// The "from" address is an admin setting (`email_from`), never a Cloudflare secret.
export async function sendEmail(env: Env, msg: OutgoingEmail): Promise<void> {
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
}
