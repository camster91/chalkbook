import { env } from 'cloudflare:workers';
import { beforeEach, describe, expect, it } from 'vitest';
import { api, get, post, resetAuthState, signInByLink, signUp } from './helpers';

beforeEach(resetAuthState);

const setup = { name: 'Maple Plumbing', province: 'ON', gstRegistered: true, gstRegisteredFrom: '2021-04-01', gstNumber: '123456789RT0001', yearEndMonth: 12 };
type Json = Record<string, unknown>;
const j = async (r: Response) => (await r.json()) as Json;

async function createdCompany(body: Json = setup) {
  const cookie = await signInByLink('a@b.ca');
  const res = await api('/api/company', post(body, cookie));
  return { cookie, res };
}

describe('GST registration date', () => {
  it('registering without a date is 422 on create and on patch', async () => {
    const { res } = await createdCompany({ ...setup, gstRegisteredFrom: undefined });
    expect(res.status).toBe(422);
    expect(await j(res)).toMatchObject({ field: 'gstRegisteredFrom' });

    const { cookie } = await createdCompany({ ...setup, gstRegistered: false, gstRegisteredFrom: undefined });
    const patch = await api('/api/company', post({ gstRegistered: true }, cookie, 'PATCH'));
    expect(patch.status).toBe(422);
    expect(await j(patch)).toMatchObject({ field: 'gstRegisteredFrom' });
    const ok = await api('/api/company', post({ gstRegistered: true, gstRegisteredFrom: '2022-02-01', gstNumber: '123456789RT0001' }, cookie, 'PATCH'));
    expect(ok.status).toBe(200);
    expect(await j(ok)).toMatchObject({ gstRegistered: true, gstRegisteredFrom: '2022-02-01' });
  });

  it('the date must be a real YYYY-MM-DD date', async () => {
    for (const d of ['2021-13-01', '2021-02-30', '01/04/2021', '2021-4-1', 20210401, '']) {
      const { res } = await createdCompany({ ...setup, gstRegisteredFrom: d });
      expect(res.status, String(d)).toBe(422);
      await resetAuthState();
    }
  });

  it('an unregistered company has no date; turning registration off clears it', async () => {
    const { cookie, res } = await createdCompany({ ...setup, gstRegistered: false });
    expect(await j(res)).toMatchObject({ gstRegistered: false, gstRegisteredFrom: null });
    await api('/api/company', post({ gstRegistered: true, gstRegisteredFrom: '2022-02-01', gstNumber: '123456789RT0001' }, cookie, 'PATCH'));
    const off = await api('/api/company', post({ gstRegistered: false }, cookie, 'PATCH'));
    expect(await j(off)).toMatchObject({ gstRegistered: false, gstRegisteredFrom: null });
  });

  it('changing only the date keeps registration', async () => {
    const { cookie } = await createdCompany();
    const res = await api('/api/company', post({ gstRegisteredFrom: '2021-06-01' }, cookie, 'PATCH'));
    expect(await j(res)).toMatchObject({ gstRegistered: true, gstRegisteredFrom: '2021-06-01' });
  });
});

describe('time zone and books start', () => {
  const zones: Record<string, string> = {
    NL: 'America/St_Johns', NS: 'America/Halifax', NB: 'America/Halifax', PE: 'America/Halifax',
    ON: 'America/Toronto', MB: 'America/Winnipeg', SK: 'America/Regina', AB: 'America/Edmonton',
    NT: 'America/Edmonton', BC: 'America/Vancouver', YT: 'America/Vancouver', NU: 'America/Iqaluit',
  };
  it('defaults from the province', async () => {
    for (const [province, tz] of Object.entries(zones)) {
      await resetAuthState();
      const { res } = await createdCompany({ ...setup, province });
      expect(await j(res), province).toMatchObject({ timeZone: tz });
    }
  });

  it('can be set to another IANA zone; a made-up one is 422', async () => {
    const { cookie, res } = await createdCompany({ ...setup, timeZone: 'America/Regina' });
    expect(await j(res)).toMatchObject({ timeZone: 'America/Regina' });
    expect((await api('/api/company', post({ timeZone: 'Mars/Base' }, cookie, 'PATCH'))).status).toBe(422);
    expect((await api('/api/company', post({ timeZone: 5 }, cookie, 'PATCH'))).status).toBe(422);
  });

  it('follows a province change when it was the old province default; a chosen zone stays', async () => {
    const { cookie } = await createdCompany();
    const moved = await api('/api/company', post({ province: 'BC' }, cookie, 'PATCH'));
    expect(await j(moved)).toMatchObject({ province: 'BC', timeZone: 'America/Vancouver' });
    // A zone sent with the province wins.
    expect(await j(await api('/api/company', post({ province: 'AB', timeZone: 'America/Regina' }, cookie, 'PATCH')))).toMatchObject({ province: 'AB', timeZone: 'America/Regina' });
    // A zone that is not the old province default is the owner's choice and stays.
    expect(await j(await api('/api/company', post({ province: 'NS' }, cookie, 'PATCH')))).toMatchObject({ province: 'NS', timeZone: 'America/Regina' });
  });

  it('booksStart defaults to today in the company time zone and can be set', async () => {
    const { cookie, res } = await createdCompany();
    const today = new Intl.DateTimeFormat('en-CA', { timeZone: 'America/Toronto' }).format(new Date());
    expect(await j(res)).toMatchObject({ booksStart: today });
    const p = await api('/api/company', post({ booksStart: '2024-01-01' }, cookie, 'PATCH'));
    expect(await j(p)).toMatchObject({ booksStart: '2024-01-01' });
    expect((await api('/api/company', post({ booksStart: 'soon' }, cookie, 'PATCH'))).status).toBe(422);
  });
});

describe('contact details', () => {
  it('round-trip; blank becomes null; bad email is 422', async () => {
    const { cookie, res } = await createdCompany({
      ...setup,
      addressLine1: ' 1 Main St ',
      city: 'Ottawa',
      postalCode: 'K1A 0B1',
      phone: '613-555-0100',
      email: 'Office@Maple.CA',
      paymentNote: 'E-transfer to pay@maple.ca',
    });
    expect(res.status).toBe(201);
    expect(await j(res)).toMatchObject({
      addressLine1: '1 Main St',
      addressLine2: null,
      city: 'Ottawa',
      postalCode: 'K1A 0B1',
      phone: '613-555-0100',
      email: 'office@maple.ca',
      paymentNote: 'E-transfer to pay@maple.ca',
    });
    const p = await api('/api/company', post({ city: '  ', paymentNote: null }, cookie, 'PATCH'));
    expect(await j(p)).toMatchObject({ city: null, paymentNote: null, addressLine1: '1 Main St' });
    for (const bad of [{ email: 'nope' }, { phone: 5 }, { city: 'x'.repeat(201) }, { paymentNote: 'x'.repeat(1001) }]) {
      expect((await api('/api/company', post(bad, cookie, 'PATCH'))).status, JSON.stringify(bad)).toBe(422);
    }
  });
});

describe('document numbering', () => {
  const addDoc = (companyId: string, kind: string, number: string) =>
    env.DB.prepare(
      `INSERT INTO documents (id, company_id, client_id, kind, number, issue_date, tax_province, created_at)
       VALUES (?1, ?2, 'c', ?3, ?4, '2026-01-01', 'ON', '2026-01-01T00:00:00Z')`,
    )
      .bind(crypto.randomUUID(), companyId, kind, number)
      .run();

  it('starts at 1 and can be raised', async () => {
    const { cookie, res } = await createdCompany();
    expect(await j(res)).toMatchObject({ nextInvoiceNumber: 1, nextQuoteNumber: 1 });
    const p = await api('/api/company', post({ nextInvoiceNumber: 100, nextQuoteNumber: 20 }, cookie, 'PATCH'));
    expect(await j(p)).toMatchObject({ nextInvoiceNumber: 100, nextQuoteNumber: 20 });
  });

  it('lowering is 422', async () => {
    const { cookie } = await createdCompany();
    await api('/api/company', post({ nextInvoiceNumber: 100 }, cookie, 'PATCH'));
    const low = await api('/api/company', post({ nextInvoiceNumber: 50 }, cookie, 'PATCH'));
    expect(low.status).toBe(422);
    expect(await j(low)).toMatchObject({ field: 'nextInvoiceNumber' });
    expect((await api('/api/company', post({ nextInvoiceNumber: 100 }, cookie, 'PATCH'))).status).toBe(200);
  });

  it('must be above the highest number already used, per kind; non-integers are 422', async () => {
    const { cookie, res } = await createdCompany();
    const id = (await j(res)).id as string;
    await addDoc(id, 'invoice', 'INV-0007');
    await addDoc(id, 'invoice', 'INV-0003');
    await addDoc(id, 'quote', 'Q-0002');
    expect((await api('/api/company', post({ nextInvoiceNumber: 7 }, cookie, 'PATCH'))).status).toBe(422);
    expect((await api('/api/company', post({ nextInvoiceNumber: 8 }, cookie, 'PATCH'))).status).toBe(200);
    expect((await api('/api/company', post({ nextQuoteNumber: 3 }, cookie, 'PATCH'))).status).toBe(200);
    for (const bad of [0, -1, 1.5, '9', 1e9]) {
      expect((await api('/api/company', post({ nextInvoiceNumber: bad }, cookie, 'PATCH'))).status, String(bad)).toBe(422);
    }
  });
});

// Smallest valid files: signature bytes only is enough, the check is on the first bytes.
const PNG = new Uint8Array([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a, 0, 0, 0, 0]);
const JPEG = new Uint8Array([0xff, 0xd8, 0xff, 0xe0, 0, 0x10, 0x4a, 0x46]);
const WEBP = new Uint8Array([0x52, 0x49, 0x46, 0x46, 1, 0, 0, 0, 0x57, 0x45, 0x42, 0x50, 0x56, 0x50]);
const putLogo = (cookie: string, body: BodyInit, type = 'image/png') =>
  api('/api/company/logo', { method: 'PUT', headers: { cookie, 'content-type': type }, body });

describe('logo', () => {
  it('accepts PNG, JPEG and WebP; GET returns the bytes with the sniffed type; stored under logos/{companyId}', async () => {
    const { cookie, companyId } = await signUp();
    for (const [bytes, type] of [[PNG, 'image/png'], [JPEG, 'image/jpeg'], [WEBP, 'image/webp']] as const) {
      expect((await putLogo(cookie, bytes, 'application/octet-stream')).status, type).toBe(200);
      const got = await api('/api/company/logo', get(cookie));
      expect(got.status).toBe(200);
      expect(got.headers.get('content-type')).toBe(type);
      expect(got.headers.get('x-content-type-options')).toBe('nosniff');
      expect(new Uint8Array(await got.arrayBuffer())).toEqual(bytes);
    }
    expect(await env.RECEIPTS.head(`logos/${companyId}`)).not.toBeNull();
    expect(await j(await api('/api/company', get(cookie)))).toMatchObject({ hasLogo: true });
  });

  it('a PNG header with text content is 415', async () => {
    const { cookie } = await signUp();
    const res = await putLogo(cookie, 'this is not an image at all', 'image/png');
    expect(res.status).toBe(415);
    expect((await api('/api/company/logo', get(cookie))).status).toBe(404);
  });

  it('SVG, empty and unknown files are 415', async () => {
    const { cookie } = await signUp();
    for (const body of ['<svg xmlns="http://www.w3.org/2000/svg"></svg>', '', 'GIF89a....']) {
      expect((await putLogo(cookie, body, 'image/png')).status, body).toBe(415);
    }
  });

  it('over 1 MB is 413; exactly 1 MB is fine', async () => {
    const { cookie } = await signUp();
    const make = (n: number) => {
      const b = new Uint8Array(n);
      b.set(PNG);
      return b;
    };
    expect((await putLogo(cookie, make(1_048_577))).status).toBe(413);
    expect((await putLogo(cookie, make(1_048_576))).status).toBe(200);
  });

  it('DELETE removes it; GET is 404 after; DELETE with none is 404', async () => {
    const { cookie, companyId } = await signUp();
    await putLogo(cookie, PNG);
    expect((await api('/api/company/logo', { method: 'DELETE', headers: { cookie } })).status).toBe(200);
    expect((await api('/api/company/logo', get(cookie))).status).toBe(404);
    expect(await env.RECEIPTS.head(`logos/${companyId}`)).toBeNull();
    expect((await api('/api/company/logo', { method: 'DELETE', headers: { cookie } })).status).toBe(404);
  });

  it('a company only sees its own logo, and needs a session', async () => {
    const a = await signUp();
    const b = await signUp();
    await putLogo(a.cookie, PNG);
    expect((await api('/api/company/logo', get(b.cookie))).status).toBe(404);
    expect((await api('/api/company/logo', get())).status).toBe(401);
  });

  it('upload and delete write audit rows', async () => {
    const { cookie, companyId } = await signUp();
    await putLogo(cookie, PNG);
    await api('/api/company/logo', { method: 'DELETE', headers: { cookie } });
    const rows = await env.DB.prepare(`SELECT action, entity FROM audit_log WHERE company_id = ?1 ORDER BY at`).bind(companyId).all<{ action: string; entity: string }>();
    expect(rows.results.map((r) => r.action)).toEqual(['update', 'update']);
    expect(rows.results.every((r) => r.entity === 'company')).toBe(true);
  });
});
