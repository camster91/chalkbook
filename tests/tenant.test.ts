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

  it('rejects every known bypass with unscoped query', async () => {
    const a = companyDb(env.DB, 'co_a');
    const bad = [
      `UPDATE contacts SET company_id = ?1 WHERE id = ?2`,
      `UPDATE contacts SET name = ?2, company_id = ?3 WHERE company_id = ?1`,
      `SELECT * FROM contacts WHERE id = ?2 OR company_id = ?1`,
      `SELECT * FROM contacts WHERE id = ?2 -- company_id = ?1`,
      `SELECT * FROM contacts WHERE id = ?2 /* company_id = ?1 */`,
      `SELECT * FROM contacts WHERE name = 'company_id = ?1'`,
      `SELECT * FROM contacts WHERE parent_company_id = ?1`,
      `SELECT * FROM contacts WHERE company_id = ?10`,
      `INSERT INTO contacts (id, company_id, name, type, created_at) VALUES (?1, ?2, 'x', 'client', 'now')`,
      `INSERT INTO contacts (id, company_id, name, type, created_at) VALUES (?2, 'co_b', 'x', 'client', ?1)`,
      `INSERT INTO contacts (id, company_id, name, type, created_at) VALUES (?2, ?1, 'x', 'client', 'now'), (?3, 'co_b', 'y', 'client', 'now')`,
      `INSERT OR REPLACE INTO contacts (id, company_id, name, type, created_at) VALUES (?2, ?1, 'x', 'client', 'now')`,
      `REPLACE INTO contacts (id, company_id, name, type, created_at) VALUES (?2, ?1, 'x', 'client', 'now')`,
      `INSERT INTO contacts (id, company_id, name, type, created_at) VALUES (?2, ?1, 'x', 'client', 'now') ON CONFLICT (id) DO UPDATE SET name = 'z'`,
      `SELECT * FROM contacts WHERE company_id = ?1; DELETE FROM contacts`,
      `SELECT * FROM contacts WHERE company_id = ?1 AND id IN (SELECT id FROM jobs)`,
      // Quoted identifiers are refused outright.
      `UPDATE contacts SET "company_id" = ?2 WHERE company_id = ?1`,
      'UPDATE contacts SET `company_id` = ?2 WHERE company_id = ?1',
      `UPDATE contacts SET [company_id] = ?2 WHERE company_id = ?1`,
      `SELECT "name" FROM contacts WHERE company_id = ?1`,
      // A comma join counts one FROM but reads two tables.
      `SELECT * FROM contacts a, jobs b WHERE a.company_id = ?1`,
      `SELECT * FROM contacts, jobs WHERE contacts.company_id = ?1`,
      // A negated filter selects every other company.
      `SELECT * FROM contacts WHERE NOT company_id = ?1`,
      `SELECT * FROM contacts WHERE NOT (company_id = ?1)`,
      // The filter must be a condition of its own, after WHERE, AND or ON.
      `SELECT * FROM contacts WHERE id = ?2 IS (company_id = ?1)`,
      `SELECT CASE WHEN company_id = ?1 THEN name END FROM contacts`,
    ];
    for (const sql of bad) {
      await expect(a.run(sql, 'p2', 'p3'), sql).rejects.toThrow('unscoped query');
    }
  });

  it('accepts normal scoped statements', async () => {
    const a = companyDb(env.DB, 'co_ok');
    await a.run(
      `INSERT INTO contacts (id, company_id, name, type, created_at) VALUES (?2, ?1, 'Bo', 'client', 'now')`,
      'k1',
    );
    await a.run(`UPDATE contacts SET name = ?2 WHERE company_id = ?1 AND id = ?3`, 'Bob', 'k1');
    expect(await a.first<{ name: string }>(`SELECT name FROM contacts WHERE company_id = ?1 AND id = ?2`, 'k1')).toEqual({
      name: 'Bob',
    });
    expect((await a.all(`SELECT * FROM contacts WHERE company_id = ?1 ORDER BY created_at DESC`)).length).toBe(1);
    expect(
      (
        await a.all(
          `SELECT c.id FROM contacts c JOIN jobs j ON j.client_id = c.id AND j.company_id = ?1 WHERE c.company_id = ?1`,
        )
      ).length,
    ).toBe(0);
    await a.run(`DELETE FROM contacts WHERE company_id = ?1 AND id = ?2`, 'k1');
    expect(await a.first(`SELECT * FROM contacts WHERE company_id = ?1`)).toBeNull();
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

describe('companyDb.batch', () => {
  const ins = (id: string, type = 'client') => ({
    sql: `INSERT INTO contacts (id, company_id, name, type, created_at) VALUES (?2, ?1, 'N', ?3, 'now')`,
    params: [id, type],
  });
  const count = (co: string) =>
    companyDb(env.DB, co).first<{ n: number }>(`SELECT COUNT(*) AS n FROM contacts WHERE company_id = ?1`);

  it('writes every statement, binds ?1, and an empty batch is a no-op', async () => {
    const a = companyDb(env.DB, 'co_batch1');
    await a.batch([]);
    await a.batch([ins('b1'), ins('b2')]);
    expect((await count('co_batch1'))!.n).toBe(2);
  });

  it('one unscoped statement throws and nothing is written', async () => {
    const a = companyDb(env.DB, 'co_batch2');
    await expect(a.batch([ins('b3'), { sql: `DELETE FROM contacts` }])).rejects.toThrow('unscoped query');
    await expect(
      a.batch([ins('b4'), { sql: `INSERT INTO contacts (id, company_id, name, type, created_at) VALUES (?2, 'co_x', 'N', 'client', 'now')`, params: ['b5'] }]),
    ).rejects.toThrow('unscoped query');
    expect((await count('co_batch2'))!.n).toBe(0);
  });

  it('a database failure in the second statement leaves the first unwritten', async () => {
    const a = companyDb(env.DB, 'co_batch3');
    await expect(a.batch([ins('b6'), ins('b7', 'nope')])).rejects.toThrow();
    expect((await count('co_batch3'))!.n).toBe(0);
  });
});

