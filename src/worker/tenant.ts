export interface CompanyDb {
  companyId: string;
  all<T>(sql: string, ...params: unknown[]): Promise<T[]>;
  first<T>(sql: string, ...params: unknown[]): Promise<T | null>;
  run(sql: string, ...params: unknown[]): Promise<void>;
}

export function newId(): string {
  return crypto.randomUUID();
}

const FILTER = /company_id\s*=\s*\?1(?!\d)/i;
const INSERT = /^\s*INSERT\s+(?:OR\s+\w+\s+)?INTO\s+\w+\s*\(([^)]*)\)\s*VALUES\b([\s\S]*)$/i;

// A statement is company-scoped if it filters on `company_id = ?1`, or it is an
// INSERT whose column list has company_id and whose VALUES use ?1.
function assertScoped(sql: string): void {
  if (FILTER.test(sql)) return;
  const m = INSERT.exec(sql);
  if (m && /\bcompany_id\b/i.test(m[1]) && /\?1(?!\d)/.test(m[2])) return;
  throw new Error('unscoped query');
}

// The only door to company data. ?1 is always the company id; caller params start at ?2.
export function companyDb(db: D1Database, companyId: string): CompanyDb {
  const prepare = (sql: string, params: unknown[]) => {
    assertScoped(sql);
    return db.prepare(sql).bind(companyId, ...params);
  };
  return {
    companyId,
    async all<T>(sql: string, ...params: unknown[]) {
      const res = await prepare(sql, params).all<T>();
      return res.results;
    },
    async first<T>(sql: string, ...params: unknown[]) {
      return prepare(sql, params).first<T>();
    },
    async run(sql: string, ...params: unknown[]) {
      await prepare(sql, params).run();
    },
  };
}
