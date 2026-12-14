import type { Env } from './env';
import { audit } from './audit';
import { companyDb } from './tenant';

export const MAX_LOGO_BYTES = 1_048_576;

export type ImageType = 'image/jpeg' | 'image/png' | 'image/webp';

const startsWith = (b: Uint8Array, sig: number[], at = 0) => sig.every((v, i) => b[at + i] === v);

// The type comes from the file's first bytes, never from the header the client sent.
export function sniffImage(b: Uint8Array): ImageType | null {
  if (startsWith(b, [0xff, 0xd8, 0xff])) return 'image/jpeg';
  if (startsWith(b, [0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a])) return 'image/png';
  // WebP: "RIFF" <4 size bytes> "WEBP"
  if (b.length >= 12 && startsWith(b, [0x52, 0x49, 0x46, 0x46]) && startsWith(b, [0x57, 0x45, 0x42, 0x50], 8)) return 'image/webp';
  return null;
}

export const logoKey = (companyId: string) => `logos/${companyId}`;

// Reads at most `limit` bytes. Returns null if the body is larger.
export async function readCapped(req: Request, limit: number): Promise<Uint8Array | null> {
  const declared = Number(req.headers.get('content-length'));
  if (Number.isFinite(declared) && declared > limit) return null;
  if (!req.body) return new Uint8Array();
  const chunks: Uint8Array[] = [];
  let total = 0;
  const reader = req.body.getReader();
  for (;;) {
    const { done, value } = await reader.read();
    if (done) break;
    total += value.length;
    if (total > limit) {
      await reader.cancel();
      return null;
    }
    chunks.push(value);
  }
  const out = new Uint8Array(total);
  let at = 0;
  for (const c of chunks) {
    out.set(c, at);
    at += c.length;
  }
  return out;
}

export type LogoResult = 'ok' | 'too_large' | 'bad_type';

export async function saveLogo(env: Env, companyId: string, userId: string, req: Request): Promise<LogoResult> {
  const bytes = await readCapped(req, MAX_LOGO_BYTES);
  if (!bytes) return 'too_large';
  const type = sniffImage(bytes);
  if (!type) return 'bad_type';
  const key = logoKey(companyId);
  await env.RECEIPTS.put(key, bytes, { httpMetadata: { contentType: type } });
  await env.DB.prepare(`UPDATE companies SET logo_key = ?2 WHERE id = ?1`).bind(companyId, key).run();
  await audit(companyDb(env.DB, companyId), {
    actor: 'user',
    userId,
    entity: 'company',
    entityId: companyId,
    action: 'update',
    after: { logo: type, bytes: bytes.length },
  });
  return 'ok';
}

export async function removeLogo(env: Env, companyId: string, userId: string): Promise<boolean> {
  const row = await env.DB.prepare(`SELECT logo_key FROM companies WHERE id = ?1`).bind(companyId).first<{ logo_key: string | null }>();
  if (!row?.logo_key) return false;
  await env.RECEIPTS.delete(row.logo_key);
  await env.DB.prepare(`UPDATE companies SET logo_key = NULL WHERE id = ?1`).bind(companyId).run();
  await audit(companyDb(env.DB, companyId), {
    actor: 'user',
    userId,
    entity: 'company',
    entityId: companyId,
    action: 'update',
    after: { logo: null },
  });
  return true;
}

// The company's logo for the PDF, when it is a PNG or JPEG (the PDF cannot embed WebP).
export async function loadLogo(
  env: Env,
  company: { logo_key: string | null },
): Promise<{ bytes: Uint8Array; type: 'image/png' | 'image/jpeg' } | null> {
  if (!company.logo_key) return null;
  const obj = await env.RECEIPTS.get(company.logo_key);
  if (!obj) return null;
  const bytes = new Uint8Array(await obj.arrayBuffer());
  const type = sniffImage(bytes);
  return type === 'image/png' || type === 'image/jpeg' ? { bytes, type } : null;
}
