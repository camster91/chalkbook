export interface CompanyDb {
  companyId: string;
  all<T>(sql: string, ...params: unknown[]): Promise<T[]>;
  first<T>(sql: string, ...params: unknown[]): Promise<T | null>;
  run(sql: string, ...params: unknown[]): Promise<void>;
  // Every statement goes through the same scope check as run/all; if any fails the check
  // nothing is sent. D1 runs a batch as one transaction. Params start at ?2, as elsewhere.
  batch(statements: { sql: string; params?: unknown[] }[]): Promise<void>;
  // Takes this company's next quote or invoice number and advances the counter in the same
  // statement, so two callers never get the same number. Fixed SQL keyed by this wrapper's own
  // company id (the companies row has no company_id column, so it cannot pass the check above).
  nextNumber(kind: 'invoice' | 'quote'): Promise<number>;
  // Erases this company in one batch (one transaction): every row in every company table, then
  // its user's sessions and sign-in tokens, its write counter, the user and the companies row.
  // Fixed SQL keyed by this wrapper's own company id, like nextNumber. Account deletion only.
  eraseCompany(): Promise<void>;
}

// Every table with a company_id column (tests/export.test.ts checks this against the schema).
export const COMPANY_TABLES = [
  'contacts', 'jobs', 'documents', 'document_lines', 'payments', 'expenses', 'trips', 'upload_links', 'deposits',
  'audit_log', 'backup_log',
] as const;

// The rate_limits key of a company's write counter.
export const writesKey = (companyId: string) => `writes:${companyId}`;

export function newId(): string {
  return crypto.randomUUID();
}

// Blank out comments and quoted strings so keywords inside them cannot fool the checks.
// Double-quoted, backtick-quoted and bracket-quoted identifiers are refused outright.
function sanitize(sql: string): string {
  let out = '';
  for (let i = 0; i < sql.length; ) {
    const c = sql[i];
    if (c === '-' && sql[i + 1] === '-') {
      while (i < sql.length && sql[i] !== '\n') i++;
      out += ' ';
    } else if (c === '/' && sql[i + 1] === '*') {
      const end = sql.indexOf('*/', i + 2);
      i = end === -1 ? sql.length : end + 2;
      out += ' ';
    } else if (c === '"' || c === '`' || c === '[') {
      // Quoted identifiers hide names from the checks below (e.g. SET "company_id" = ...).
      throw new Error('unscoped query');
    } else if (c === "'") {
      i++;
      while (i < sql.length) {
        if (sql[i] === c) {
          if (sql[i + 1] === c) i += 2;
          else break;
        } else i++;
      }
      i++;
      out += "''";
    } else {
      out += c;
      i++;
    }
  }
  return out;
}

const FILTER = /(?<![\w])company_id\s*=\s*\?1(?!\d)/gi;
// A filter that is a condition of its own: right after WHERE, AND or ON (an alias may come first).
const PLACED_FILTER = /\b(?:WHERE|AND|ON)\s+(?:\w+\.)?company_id\s*=\s*\?1(?!\d)/gi;
const FROM_END = /^(WHERE|JOIN|ON|GROUP|ORDER|LIMIT|UNION|HAVING|WINDOW|LEFT|INNER|CROSS|EXCEPT|INTERSECT|RETURNING)\b/i;

// True when a FROM list has a top-level comma (a comma join: FROM a, b), which reads a second
// table with no FROM or JOIN of its own for the filter count to see.
function hasCommaJoin(s: string): boolean {
  const from = /\bFROM\b/gi;
  for (let m = from.exec(s); m; m = from.exec(s)) {
    let depth = 0;
    for (let i = m.index + 4; i < s.length; i++) {
      const c = s[i];
      if (c === '(') depth++;
      else if (c === ')') {
        if (--depth < 0) break;
      } else if (depth === 0) {
        if (c === ',') return true;
        if (/\s/.test(s[i - 1] ?? ' ') && FROM_END.test(s.slice(i))) break;
      }
    }
  }
  return false;
}
const PARAM1 = /\?1(?!\d)/;

// Split on commas that are not inside parentheses.
function splitTop(s: string): string[] {
  const parts: string[] = [];
  let depth = 0;
  let cur = '';
  for (const c of s) {
    if (c === '(') depth++;
    if (c === ')') depth--;
    if (c === ',' && depth === 0) {
      parts.push(cur);
      cur = '';
    } else cur += c;
  }
  parts.push(cur);
  return parts;
}

function assertInsert(s: string): void {
  if (/\bON\s+CONFLICT\b/i.test(s) || /^\s*INSERT\s+OR\b/i.test(s)) throw new Error('unscoped query');
  const m = /^\s*INSERT\s+INTO\s+\w+\s*\(([^)]*)\)\s*VALUES\s*\(([\s\S]*)\)\s*;?\s*$/i.exec(s);
  // The greedy match ends at the last ')': a second row ("), (") would sit inside it.
  if (!m || /\)\s*,\s*\(/.test(m[2])) throw new Error('unscoped query');
  const cols = m[1].split(',').map((x) => x.trim().toLowerCase());
  const vals = splitTop(m[2]).map((x) => x.trim());
  const at = cols.indexOf('company_id');
  if (at === -1 || cols.length !== vals.length || vals[at] !== '?1') throw new Error('unscoped query');
  if (vals.some((v, i) => i !== at && PARAM1.test(v))) throw new Error('unscoped query');
}

// Guarantees, for every statement run through companyDb:
// - SELECT/UPDATE/DELETE: has `company_id = ?1` (comments/strings ignored), no OR, no
//   assignment to company_id in SET, one such filter per FROM/JOIN/UPDATE table reference,
//   every filter right after WHERE, AND or ON (so never negated or buried in an expression),
//   no comma joins, and a single statement.
// - INSERT: single-row VALUES, ?1 bound to exactly the company_id column, no OR REPLACE,
//   REPLACE INTO or ON CONFLICT.
// Does NOT guarantee: that each filter sits on the right table (aliases, subqueries that
// share a count by accident), or anything beyond this text check. Callers must filter
// every table they reference by company_id = ?1.
function assertScoped(sql: string): void {
  const s = sanitize(sql);
  if (/;\s*\S/.test(s) || /^\s*REPLACE\b/i.test(s)) throw new Error('unscoped query');
  if (/^\s*INSERT\b/i.test(s)) return assertInsert(s);
  const filters = (s.match(FILTER) ?? []).length;
  const placed = (s.match(PLACED_FILTER) ?? []).length;
  const refs = (s.match(/\b(FROM|JOIN|UPDATE)\b/gi) ?? []).length;
  if (filters === 0 || filters < refs || placed !== filters) throw new Error('unscoped query');
  if (hasCommaJoin(s)) throw new Error('unscoped query');
  if (/\bOR\b/i.test(s)) throw new Error('unscoped query');
  const set = /\bSET\b([\s\S]*?)(?:\bWHERE\b|$)/i.exec(s);
  if (set && /\bcompany_id\b/i.test(set[1])) throw new Error('unscoped query');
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
    async batch(statements: { sql: string; params?: unknown[] }[]) {
      if (statements.length === 0) return;
      // prepare() checks each statement before anything reaches the database.
      const prepared = statements.map((st) => prepare(st.sql, st.params ?? []));
      await db.batch(prepared);
    },
    async nextNumber(kind: 'invoice' | 'quote') {
      const col = kind === 'invoice' ? 'next_invoice_number' : 'next_quote_number';
      const row = await db
        .prepare(`UPDATE companies SET ${col} = COALESCE(${col}, 1) + 1 WHERE id = ?1 RETURNING ${col} - 1 AS n`)
        .bind(companyId)
        .first<{ n: number }>();
      if (!row) throw new Error('company not found');
      return row.n;
    },
    async eraseCompany() {
      await db.batch([
        ...COMPANY_TABLES.map((t) => prepare(`DELETE FROM ${t} WHERE company_id = ?1`, [])),
        db.prepare(`DELETE FROM sessions WHERE user_id IN (SELECT id FROM users WHERE company_id = ?1)`).bind(companyId),
        db.prepare(`DELETE FROM login_tokens WHERE email IN (SELECT email FROM users WHERE company_id = ?1)`).bind(companyId),
        db.prepare(`DELETE FROM rate_limits WHERE key = ?1`).bind(writesKey(companyId)),
        db.prepare(`DELETE FROM users WHERE company_id = ?1`).bind(companyId),
        db.prepare(`DELETE FROM companies WHERE id = ?1`).bind(companyId),
      ]);
    },
  };
}
