import { env } from 'cloudflare:workers';
import { describe, expect, it } from 'vitest';
import { companyDb, newId } from '../src/worker/tenant';
import { audit } from '../src/worker/audit';

describe('companyDb', () => {
  it('one company cannot read another company rows', async () => {
    const a = companyDb(env.DB, 'co_a');
    const b = companyDb(env.DB, 'co_b');
    await a.run(
      `INSERT INTO contacts (id, company_id, name, type, created_at) VALUES (?2, ?1, 'Ann', 'client', ?3)`,
      'c1',
      'now',
    );
    expect(await b.all(`SELECT * FROM contacts WHERE company_id = ?1`)).toEqual([]);
    expect((await a.all(`SELECT * FROM contacts WHERE company_id = ?1`)).length).toBe(1);
  });

  it('rejects a query without the company filter', async () => {
    await expect(companyDb(env.DB, 'co_a').all(`SELECT * FROM contacts`)).rejects.toThrow('unscoped query');
  });

  it('rejects an insert that does not bind company_id as ?1', async () => {
    const a = companyDb(env.DB, 'co_a');
    await expect(
      a.run(`INSERT INTO contacts (id, company_id, name, type, created_at) VALUES (?2, 'co_b', 'x', 'client', 'now')`, 'c9'),
    ).rejects.toThrow('unscoped query');
  });

  it('first returns one row or null', async () => {
    const a = companyDb(env.DB, 'co_first');
    expect(await a.first(`SELECT * FROM contacts WHERE company_id = ?1`)).toBeNull();
  });

  it('newId returns unique uuids', () => {
    expect(newId()).not.toBe(newId());
    expect(newId()).toMatch(/^[0-9a-f-]{36}$/);
  });
});

describe('audit', () => {
  it('writes a row readable only by the same company, with JSON strings', async () => {
    const a = companyDb(env.DB, 'co_audit_a');
    const b = companyDb(env.DB, 'co_audit_b');
    await audit(a, {
      actor: 'ai',
      userId: 'u1',
      entity: 'contact',
      entityId: 'c1',
      action: 'update',
      before: { name: 'Ann' },
      after: { name: 'Anna' },
    });
    const rows = await a.all<Record<string, unknown>>(`SELECT * FROM audit_log WHERE company_id = ?1`);
    expect(rows.length).toBe(1);
    expect(rows[0]).toMatchObject({
      actor: 'ai',
      user_id: 'u1',
      entity: 'contact',
      entity_id: 'c1',
      action: 'update',
      before_json: '{"name":"Ann"}',
      after_json: '{"name":"Anna"}',
    });
    expect(typeof rows[0].at).toBe('string');
    expect(await b.all(`SELECT * FROM audit_log WHERE company_id = ?1`)).toEqual([]);
  });

  it('stores null json when before/after are omitted', async () => {
    const a = companyDb(env.DB, 'co_audit_c');
    await audit(a, { actor: 'system', entity: 'x', entityId: '1', action: 'create' });
    const [row] = await a.all<Record<string, unknown>>(`SELECT * FROM audit_log WHERE company_id = ?1`);
    expect(row.before_json).toBeNull();
    expect(row.after_json).toBeNull();
    expect(row.user_id).toBeNull();
  });
});
