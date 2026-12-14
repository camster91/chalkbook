# Chalkbook Phase 1 (Tracker) Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** Ship the Chalkbook tracker: a free, multi-company web app where a Canadian service business (trades first) signs up and tracks clients, jobs, quotes, invoices, payments, receipts and trips, sees HST owed, downloads an accountant pack, and can run all of it from Claude or ChatGPT through an MCP server.

**Architecture:** One Cloudflare Worker serves a JSON API (Hono), a remote MCP server, and a React single-page app as static assets. D1 holds all records, every row carries `company_id`, and all queries go through a company-scoped wrapper. R2 holds receipt photos. All tax logic is pure, tested TypeScript in `src/worker/tax/`. All business logic lives in `src/worker/services/`; the API routes and the MCP tools are two thin doors onto the same service functions, so an AI can never write past the rules.

**Tech Stack:** TypeScript, Cloudflare Workers, Hono, D1, R2, Cloudflare Agents SDK MCP server + `@cloudflare/workers-oauth-provider`, Vitest with `@cloudflare/vitest-pool-workers`, React + Vite + react-router, Tailwind CSS v4, `pdf-lib` (PDF), `fflate` (zip).

**Spec:** https://claude.ai/artifact/KPaX1WdbSGSK26vpfCJhKV ("Trades job book: one-page spec"). This plan covers build-order steps 1 to 7 only. Phase 2 (AI help) and Phase 3 (real books) get their own plans.

## Global Constraints

- Canada only. Money is CAD only. Store all money as integer cents. Never use floats for money.
- Store tax rates as integer basis points (13% = 1300).
- Every table except `settings` has `company_id`. Every query runs through `companyDb()` (Task 1). No route may touch `env.DB` directly except auth, admin and the public document link.
- The user never types a tax rate. Rates come from `rateFor()` (Task 4).
- Provinces BC, SK, MB, QC: the app charges and tracks GST (5%) only and shows this exact notice on sign-up, on each invoice editor, and on the HST summary: "Chalkbook does not handle PST or QST yet. Only GST is calculated."
- The HST summary and accountant pack show this exact notice: "Check these numbers before you file. Chalkbook is a tool, not a licensed accountant."
- Expense categories, fixed, in this order: `materials`, `tools`, `fuel`, `vehicle`, `subcontractors`, `insurance`, `office`, `software`, `advertising`, `rent`, `professional_fees`, `meals`, `other`.
- Services: each resource's logic lives in `src/worker/services/<resource>.ts` as functions shaped `(cdb: CompanyDb, company: CompanyRow, input, actor: Actor)`, where `type Actor = 'user' | 'ai'`. Route files and MCP tools only parse input and call a service. No validation or math in a route or a tool.
- AI entries: documents, payments, expenses and trips carry `entered_by` ('user' or 'ai') and `confirmed_at`. Rows created with actor `'ai'` have `confirmed_at = NULL` until a person confirms them in the app. Unconfirmed rows count in every number, show an "Added by AI" badge, and every report states how many are unconfirmed.
- Person-only actions, never exposed as MCP tools: confirm entries, void an invoice, delete any record, delete the account, admin settings.
- A job is optional. An invoice or quote always has a client and may have a job.
- Payment methods, fixed: `etransfer`, `cash`, `cheque`, `card`.
- An invoice can be edited only while it is `draft`. Once sent it is locked: the only change is void (and void needs zero payments). A quote can be edited until it is `accepted` or `declined`.
- Every create, update, send, void, confirm and delete of a company record writes one `audit_log` row through `audit()` (Task 1). No service changes data without it.
- Wording everywhere (UI, emails, tool descriptions, docs): "bookkeeper" and "bookkeeping" only. Never "accountant" for the app itself, and never "CPA", "chartered", "licensed", "audit" or "review".
- Quebec companies cannot sign up (`province: 'QC'` at company setup is 422 `quebec_unsupported`). Jobs and clients located in Quebec are still allowed and get GST only.
- A client outside Canada cannot be invoiced yet: creating a document for a contact whose `country` is not `'CA'` is 422 `foreign_client_unsupported`.
- Never store a social insurance number. Contacts have `business_number` only.
- **Plan-review additions (binding).** Migration numbering after Task 2: `0003_company_details.sql` (Task 3), `0004_due_date.sql` (Task 6), `0005_notifications_seen.sql` (Task 8).
- **GST registration date.** `companies.gst_registered_from` (date). A document is taxed only when the company is registered AND `issue_date >= gst_registered_from`. Tax paid on an expense counts as claimable only when `expense_date >= gst_registered_from`. Turning registration on requires the date.
- **Books start date.** `companies.books_start` (date, default the sign-up date). Any report whose period begins before it returns `beforeBooksStart: true` and the UI shows: "This period starts before your books began in Sprig, so totals may be incomplete." (use `APP_NAME`).
- **Remove, never erase.** Payments, expenses, trips and deposits have `removed_at`. Their DELETE routes set it and audit it; every list and total excludes removed rows; `POST /api/<resource>/:id/restore` clears it. A removed expense's receipt stays in R2 until a daily cron erases receipts removed more than 30 days ago. Rows are erased only by account deletion.
- **Contact details.** Companies have `address_line1`, `address_line2`, `city`, `postal_code`, `phone`, `email`, `payment_note`; contacts have the four address fields. The public document page and PDF show the company's details and payment note and the client's address.
- **Time zone.** `companies.time_zone` (IANA name), defaulted from the province (NL America/St_Johns; NS, NB, PE America/Halifax; ON, QC America/Toronto; MB America/Winnipeg; SK America/Regina; AB, NT America/Edmonton; BC, YT America/Vancouver; NU America/Iqaluit). "Today" for overdue status, defaults and periods is computed in it.
- **Request safety.** Every non-GET `/api/*` request must carry an `Origin` equal to the request's own origin, else 403 `bad_origin` (the MCP endpoint and its OAuth token routes are exempt and rely on bearer tokens). Every HTML response sends `Content-Security-Policy: default-src 'self'; img-src 'self' data: blob:; style-src 'self' 'unsafe-inline'; frame-ancestors 'none'`, `X-Content-Type-Options: nosniff` and `Referrer-Policy: no-referrer`. Every server-rendered page escapes all user text.
- **Abuse limits.** Per company: 300 write requests per hour (429 `slow_down`) and 1 GB of receipt storage (413 `storage_full`). The sign-in form uses Cloudflare Turnstile when `turnstile_site_key` and `turnstile_secret` are set on the admin page, and skips it when they are not.
- **Not in phase 1 (decided):** clients outside Canada, US-dollar invoices, a second login per company, repeat invoices. The bookkeeper pack is plain CSV with a README of its columns; it is not a QuickBooks or Xero import file.
- Create the D1 database and the R2 bucket with the eastern North America location hint (`enam`). Never state or imply that data is hosted in Canada.
- **Rulebook:** https://claude.ai/artifact/Jwrf8gBjFdE4Hgv8udGaXM ("Chalkbook Canada rulebook"). Its "Phase 1 must-haves" list is binding on this plan.
- API keys and settings (Google client ID and secret, email "from" address) are entered on the in-app admin page and stored in the `settings` table. Never as Cloudflare secrets.
- Keep it simple: no settings screens beyond Company and Admin, no feature flags, no roles. One login per company.
- **Brand.** The product name is "Sprig" (working name; a trademark and domain decision is pending). It appears in code only as `APP_NAME` exported from `src/shared/brand.ts`. Every fixed notice string in this plan that says "Chalkbook" uses `APP_NAME` instead. Repo, folder and file names stay `chalkbook`.
- **Design source of truth.** `docs/design/Sprig.html` (the app mock) and `docs/design/Sprig-Design-System.html` (tokens, `sp-` components, usage rules). The web app must look like the mock and use only design-system tokens and `sp-` components. Where this plan's earlier wording about screens conflicts with the design files, the design files win.
- **Layout (from the mock).** Fixed left sidebar 222 px wide (190 px under 1150 px); under 980 px the sidebar becomes a drawer opened from a menu button; content column max 1420 px. Every screen must work at 375 px wide. Touch targets 44 px or larger.
- **Menu.** Sidebar group WORKSPACE: Overview, Invoices, Expenses, Jobs. Group MANAGE: Clients, Reports. Bottom of sidebar: Settings, Help. Top bar: menu button (drawer), Search with Ctrl/Cmd+K, notifications bell, user avatar and name. There are no Accounts or Transactions pages in phase 1 (no bank data until phase 3).
- **Themes.** Light and dark, from the design system's `modes` values. Default follows `prefers-color-scheme`; a toggle in Settings stores the choice in `localStorage` inside try/catch.
- **Accessibility rules from the design system.** A visible label for every input; status always has a text label, never colour alone; `aria-current` on the current nav link; errors connected with `aria-describedby`; focus ring visible; Escape closes dialogs and restores focus; honour `prefers-reduced-motion`.
- **Invoice display status.** `Draft` (draft), `Pending` (sent or partial, not past due), `Overdue` (sent or partial and `due_date` earlier than today in the company's local date), `Paid`, `Void`. Quotes show `Draft`, `Sent`, `Accepted`, `Declined`. The API returns this as `displayStatus`; the stored `status` values do not change.
- Company rows carry `country` ('CA'), `currency` ('CAD') and `distance_unit` ('km') so the US can be added later. Nothing reads them yet.
- Dates are `YYYY-MM-DD` strings in the company's local date. Timestamps are ISO 8601 UTC.

## Review Focus

0. An AI sends a wrong amount shape (cents as a number, a tax-inclusive total, a made-up tax figure): tools take dollar strings only, reject tax and total fields, and the app computes the rest. Tests in Task 10. (This one is covered by a task; it is listed because it is the most likely way bad numbers get in.)
1. A job in a different province than the company (Ottawa company, job in Halifax): the invoice must use the job's province rate. Test in Task 6.
2. A provincial rate change (Nova Scotia 15% to 14% on 2025-04-01): an invoice issued before the change keeps 15% forever. Tests in Tasks 4 and 6.
3. Odd-cent rounding: tax on $0.50 at 13% is 6.5 cents and must round to 7; tax must be computed once on the subtotal, not per line. Test in Task 4.
4. A company not registered for GST/HST: invoices show no tax, tax claimed back is zero, HST summary is all zeros. Tests in Tasks 6, 7, 8.
5. Payments that do not match the invoice: a partial payment sets status `partial`; a payment larger than the balance is rejected with 422; a voided invoice drops out of the HST summary. Tests in Tasks 6 and 8.

---

## File Structure

```
wrangler.jsonc               Worker config: D1 (DB), R2 (RECEIPTS), assets, email binding
migrations/0001_init.sql     All tables
src/worker/index.ts          Hono app, mounts routes, serves SPA
src/worker/env.ts            Env type
src/worker/tenant.ts         companyDb(): company-scoped query wrapper
src/worker/auth/session.ts   Session cookie create/read/destroy, requireUser middleware
src/worker/auth/magic.ts     Emailed sign-in link
src/worker/auth/google.ts    Google sign-in
src/worker/settings.ts       getSetting/setSetting
src/worker/tax/rates.ts      Province rates with start dates
src/worker/tax/calc.ts       Line, subtotal, tax, total math
src/worker/tax/itc.ts        Tax claimed back per expense, receipt flags
src/worker/tax/summary.ts    HST summary for a period
src/worker/tax/mileage.ts    CRA per-km rates and value
src/worker/tax/t5018.ts      Yearly totals per subcontractor
src/worker/routes/*.ts       One file per resource (see tasks)
src/worker/pdf.ts            Quote/invoice PDF
src/worker/export/pack.ts    Accountant pack and full data zip
src/web/                     React app: main.tsx, api.ts, pages/*, components/*
tests/helpers.ts             signUp() test helper
tests/**/*.test.ts           One test file per task
docs/tax-rules.md            Each tax rule, its value, its CRA source URL, date checked
```

---

### Task 1: Project scaffold, schema, company-scoped data access

**Files:**
- Create: `package.json`, `wrangler.jsonc`, `vitest.config.ts`, `tsconfig.json`, `migrations/0001_init.sql`, `src/worker/index.ts`, `src/worker/env.ts`, `src/worker/tenant.ts`
- Test: `tests/tenant.test.ts`

**Interfaces:**
- Produces:
  - `interface Env { DB: D1Database; RECEIPTS: R2Bucket; ASSETS: Fetcher; EMAIL: SendEmail }`
  - `companyDb(db: D1Database, companyId: string): CompanyDb`
  - `interface CompanyDb { companyId: string; all<T>(sql: string, ...params: unknown[]): Promise<T[]>; first<T>(sql: string, ...params: unknown[]): Promise<T | null>; run(sql: string, ...params: unknown[]): Promise<void> }`
  - Rule: `sql` must contain the literal `company_id = ?1`; the wrapper binds `companyId` as `?1` and caller params from `?2`. If the literal is missing it throws `Error('unscoped query')`.
  - `newId(): string` (crypto.randomUUID) exported from `tenant.ts`.
  - `audit(cdb: CompanyDb, e: { actor: 'user'|'ai'|'system'; userId?: string; entity: string; entityId: string; action: 'create'|'update'|'send'|'void'|'confirm'|'delete'|'apply'; before?: unknown; after?: unknown }): Promise<void>` in `src/worker/audit.ts`. Add to Task 1 tests: `audit()` writes a row readable only by the same company, with `before_json` and `after_json` as JSON strings.

**Schema (`0001_init.sql`), all ids `TEXT PRIMARY KEY`, all money `INTEGER` cents:**

| Table | Columns |
| --- | --- |
| `companies` | id, name, province, gst_number (nullable), gst_registered INTEGER (0/1), hst_filing ('monthly','quarterly','annual') DEFAULT 'annual', uses_quick_method INTEGER DEFAULT 0, all_sales_taxable INTEGER DEFAULT 1, logo_key (nullable), year_end_month INTEGER, country DEFAULT 'CA', currency DEFAULT 'CAD', distance_unit DEFAULT 'km', created_at |
| `users` | id, company_id (nullable until onboarding), email UNIQUE, is_admin INTEGER DEFAULT 0, created_at |
| `sessions` | id (hashed token), user_id, expires_at |
| `login_tokens` | token_hash PRIMARY KEY, email, expires_at, used_at (nullable) |
| `settings` | key PRIMARY KEY, value |
| `contacts` | id, company_id, name, phone, email, province (nullable), country DEFAULT 'CA', business_number (nullable), type ('client' or 'sub'), created_at |
| `jobs` | id, company_id, name, client_id, address, province, status ('quoted','active','done'), created_at |
| `documents` | id, company_id, client_id, job_id (nullable), kind ('quote','invoice'), number, status, issue_date, tax_province, tax_label, tax_bp, subtotal_cents, tax_cents, total_cents, public_token UNIQUE, notes, entered_by, confirmed_at (nullable), created_at |
| `document_lines` | id, company_id, document_id, position, description, qty_hundredths, unit_cents, line_cents |
| `payments` | id, company_id, document_id, amount_cents, paid_date, method, entered_by, confirmed_at (nullable) |
| `expenses` | id, company_id, job_id (nullable), paid_to_contact_id (nullable), expense_date, category, total_cents, tax_paid_cents, seller_name, seller_gst_number (nullable), paid_personally INTEGER, receipt_key (nullable), entered_by, confirmed_at (nullable), created_at |
| `trips` | id, company_id, job_id (nullable), trip_date, km_tenths, note, entered_by, confirmed_at (nullable) |
| `upload_links` | token_hash PRIMARY KEY, company_id, expense_id, expires_at, used_at (nullable) |
| `deposits` | id, company_id, client_id, job_id (nullable), amount_cents, received_date, method, applied_document_id (nullable), applied_payment_id (nullable), entered_by, confirmed_at (nullable) |
| `audit_log` | id, company_id, at, actor ('user','ai','system'), user_id (nullable), entity, entity_id, action, before_json (nullable), after_json (nullable) |
| `backup_log` | id, company_id, sent_at, bytes, ok INTEGER |

`entered_by` is `TEXT NOT NULL DEFAULT 'user'`. Rows created by actor `'user'` get `confirmed_at` set to the creation time.

Document status values: quote `draft`, `sent`, `accepted`, `declined`; invoice `draft`, `sent`, `partial`, `paid`, `void`. Add `UNIQUE(company_id, kind, number)` on `documents` and an index on `company_id` for every company table.

- [ ] **Step 1: Scaffold.** `npm create cloudflare@latest` (Worker + static assets, TypeScript), add Hono, Vitest pool for Workers, Vite + React in `src/web`. Bind `DB`, `RECEIPTS`, `ASSETS`, `EMAIL` in `wrangler.jsonc`. Use the `cloudflare:workers-best-practices` skill for current config shape.
- [ ] **Step 2: Write the migration** exactly as the table above.
- [ ] **Step 3: Write the failing test**

```ts
// tests/tenant.test.ts
it('one company cannot read another company rows', async () => {
  const a = companyDb(env.DB, 'co_a'); const b = companyDb(env.DB, 'co_b');
  await a.run(`INSERT INTO contacts (id, company_id, name, type, created_at) VALUES (?2, ?1, 'Ann', 'client', ?3)`, 'c1', 'now');
  expect(await b.all(`SELECT * FROM contacts WHERE company_id = ?1`)).toEqual([]);
  expect((await a.all(`SELECT * FROM contacts WHERE company_id = ?1`)).length).toBe(1);
});
it('rejects a query without the company filter', async () => {
  await expect(companyDb(env.DB, 'co_a').all(`SELECT * FROM contacts`)).rejects.toThrow('unscoped query');
});
```

The scope check: the statement contains `company_id = ?1`, or it is an `INSERT` whose column list contains `company_id` and whose VALUES contain `?1`. Anything else throws.

- [ ] **Step 4: Run** `npx vitest run tests/tenant.test.ts`. Expected: FAIL, `companyDb` not defined.
- [ ] **Step 5: Implement `companyDb` and `newId` in `src/worker/tenant.ts`.**
- [ ] **Step 6: Run the test.** Expected: PASS.
- [ ] **Step 7: Commit** `git commit -m "scaffold, schema, company-scoped db"`.

---

### Task 2: Sign-in by emailed link, sessions, company setup

**Rulebook additions:** `POST /api/company` also takes `hstFiling` ('monthly'|'quarterly'|'annual'), `usesQuickMethod` (boolean) and `allSalesTaxable` (boolean). Province `'QC'` is 422 `quebec_unsupported`. `POST /api/auth/link` is limited to 5 requests per email and 20 per IP per hour (429 after). Add tests: QC is rejected; the sixth link request for one email in an hour is 429; the three new fields round-trip through `GET /api/company`.


**Files:**
- Create: `src/worker/auth/session.ts`, `src/worker/auth/magic.ts`, `src/worker/settings.ts`, `src/worker/routes/auth.ts`, `src/worker/routes/company.ts`, `tests/helpers.ts`
- Test: `tests/auth.test.ts`

**Interfaces:**
- Consumes: `Env`, `companyDb`, `newId`.
- Produces:
  - `getSetting(db: D1Database, key: string): Promise<string | null>`, `setSetting(db, key, value): Promise<void>`
  - `createSession(db: D1Database, userId: string): Promise<string>` returns the raw cookie value; cookie name `cb_session`, `HttpOnly; Secure; SameSite=Lax; Path=/`, 30 days. Store only the SHA-256 hash.
  - `requireUser`: Hono middleware. Sets `c.var.user: { id: string; email: string; companyId: string | null; isAdmin: boolean }` and `c.var.cdb: CompanyDb` (only when `companyId` is set). No session: 401. Session but no company on any `/api/*` route except `/api/company`: 409 `{ error: 'needs_company' }`.
  - Routes: `POST /api/auth/link { email }` always returns 200 `{ ok: true }`; `GET /api/auth/verify?token=` sets cookie, redirects to `/`; `POST /api/auth/logout`; `GET /api/me`; `POST /api/company { name, province, gstRegistered, gstNumber?, yearEndMonth }`; `GET /api/company`; `PATCH /api/company`.
  - Login token: 32 random bytes, hex; store SHA-256 hash; expires in 15 minutes; single use.
  - The first user ever created gets `is_admin = 1`.
  - `tests/helpers.ts`: `signUp(opts?: { email?: string; province?: Province; gstRegistered?: boolean }): Promise<{ cookie: string; companyId: string; userId: string }>` inserts user, company and session directly. Defaults: province `'ON'`, `gstRegistered: true`.
- Email: send through the `EMAIL` binding. Use the `cloudflare:cloudflare-email-service` skill for the binding's current API. The "from" address is `getSetting(db, 'email_from')`. In tests, mock the binding and capture the message.

- [ ] **Step 1: Write the failing tests** in `tests/auth.test.ts`:

```ts
it('link then verify signs in and a reused token fails', async () => {
  await SELF.fetch('https://x/api/auth/link', post({ email: 'a@b.ca' }));
  const token = lastEmailToken();
  const r1 = await SELF.fetch(`https://x/api/auth/verify?token=${token}`, { redirect: 'manual' });
  expect(r1.status).toBe(302); expect(r1.headers.get('set-cookie')).toContain('cb_session=');
  const r2 = await SELF.fetch(`https://x/api/auth/verify?token=${token}`, { redirect: 'manual' });
  expect(r2.status).toBe(400);
});
it('an expired token fails', async () => { /* set expires_at in the past, expect 400 */ });
it('unknown email still returns 200 so emails cannot be probed', async () => { /* expect 200 */ });
it('api routes need a company', async () => { /* signed in, no company: GET /api/jobs -> 409 needs_company */ });
it('company setup rejects a bad province', async () => { /* province 'XX' -> 422 */ });
it('first user is admin, second is not', async () => { /* check /api/me isAdmin */ });
```

- [ ] **Step 2: Run.** Expected: FAIL (routes not found).
- [ ] **Step 3: Implement** session, magic link, settings, the routes, and `tests/helpers.ts`.
- [ ] **Step 4: Run.** Expected: PASS.
- [ ] **Step 5: Commit** `git commit -m "email link sign-in, sessions, company setup"`.

---

### Task 3: Admin page settings and Google sign-in

**Plan-review additions:**
- `migrations/0003_company_details.sql`: add to `companies` `gst_registered_from`, `books_start`, `time_zone`, `address_line1`, `address_line2`, `city`, `postal_code`, `phone`, `email`, `payment_note`, `next_invoice_number INTEGER DEFAULT 1`, `next_quote_number INTEGER DEFAULT 1`; add to `contacts` the four address fields; add `removed_at` to `payments`, `expenses`, `trips`, `deposits`. Backfill `books_start` and `time_zone` for existing rows.
- `POST`/`PATCH /api/company` accept the new fields. `gstRegistered: true` without `gstRegisteredFrom` is 422. `time_zone` defaults from the province map in Global Constraints. `nextInvoiceNumber` can only be raised, never lowered below the highest used number plus one (422).
- Logo: `PUT /api/company/logo` (JPEG, PNG or WebP, 1 MB or less, checked by magic bytes not only the header), `GET /api/company/logo`, `DELETE /api/company/logo`.
- Middleware in `src/worker/security.ts`: the Origin check and the HTML security headers from Global Constraints, mounted for all routes.
- Admin settings also accept `turnstile_site_key`, `turnstile_secret`, `support_email`, `privacy_contact_email`. `POST /api/auth/link` verifies the Turnstile token when both keys are set (mock the verify call in tests).
- `GET /api/admin/usage` (admin only): company count, and per company its name, created date, record counts and receipt bytes.
- Tests: POST without Origin or with a foreign Origin is 403 `bad_origin`; same-origin passes; an HTML response carries the three headers; registering without a date is 422; lowering the next invoice number is 422; a logo with a PNG header but text content is 415; link request without a Turnstile token is 403 when keys are set and passes when they are not.


**Files:**
- Create: `src/worker/routes/admin.ts`, `src/worker/auth/google.ts`
- Test: `tests/admin.test.ts`

**Interfaces:**
- Consumes: `requireUser`, `getSetting`, `setSetting`, `createSession`.
- Produces: `GET /api/admin/settings` and `PUT /api/admin/settings { email_from?, google_client_id?, google_client_secret? }`, admin only (403 otherwise). GET never returns the secret; it returns `google_client_secret_set: boolean`. `GET /api/auth/google/start` and `GET /api/auth/google/callback` (OAuth code flow, `state` cookie checked, verified email required). If Google settings are empty, `/api/auth/google/start` returns 404 and `GET /api/auth/options` returns `{ google: false }`.

- [ ] **Step 1: Write the failing tests:** non-admin PUT is 403; admin PUT then GET shows `google_client_secret_set: true` and no secret value; `/api/auth/options` flips `google` to true after settings saved; callback with a wrong `state` is 400; callback with a mocked Google token response for an unverified email is 403.
- [ ] **Step 2: Run.** Expected: FAIL.
- [ ] **Step 3: Implement.** Mock `fetch` to Google in tests.
- [ ] **Step 4: Run.** Expected: PASS.
- [ ] **Step 5: Commit** `git commit -m "admin settings page api, google sign-in"`.

---

### Task 4: Tax rules core

**Files:**
- Create: `src/worker/tax/rates.ts`, `src/worker/tax/calc.ts`, `src/worker/tax/itc.ts`, `src/worker/tax/mileage.ts`, `docs/tax-rules.md`
- Test: `tests/tax/rates.test.ts`, `tests/tax/calc.test.ts`, `tests/tax/itc.test.ts`, `tests/tax/mileage.test.ts`

**Interfaces (produces):**

```ts
export type Province = 'AB'|'BC'|'MB'|'NB'|'NL'|'NS'|'NT'|'NU'|'ON'|'PE'|'QC'|'SK'|'YT';
export const PROVINCES: Province[];
export const GST_ONLY_NOTICE_PROVINCES: Province[]; // ['BC','MB','QC','SK']
export interface TaxRate { label: 'HST' | 'GST'; bp: number }
export function rateFor(province: Province, onDate: string): TaxRate;
export function taxOn(subtotalCents: number, bp: number): number;            // round half up to the cent
export function lineCents(qtyHundredths: number, unitCents: number): number; // round half up
export function documentTotals(lines: { qtyHundredths: number; unitCents: number }[], bp: number):
  { subtotalCents: number; taxCents: number; totalCents: number };
export type ExpenseCategory = 'materials'|'tools'|'fuel'|'vehicle'|'subcontractors'|'insurance'|'office'|'meals'|'other';
export function itcCents(e: { taxPaidCents: number; category: ExpenseCategory }, gstRegistered: boolean): number;
export function receiptFlags(e: { totalCents: number; taxPaidCents: number; sellerGstNumber: string | null }): 'needs_gst_number'[];
export function kmRate(year: number, province: Province): { firstCents: number; afterCents: number; rateYear: number };
export function mileageValueCents(kmTenthsInYear: number, year: number, province: Province): number;
```

**Pinned values:**

| Rule | Value |
| --- | --- |
| HST | ON 1300 from 2010-07-01. NB, NL, PE 1500 from 2016-10-01. NS 1500 from 2010-07-01 to 2025-03-31, 1400 from 2025-04-01. |
| GST | 500 for AB, BC, MB, QC, SK, NT, NU, YT. |
| Dates before a province's first row | Throw `RangeError('no rate for date')`. |
| Meals | `itcCents` returns half of tax paid, rounded half up. All other categories return the full tax paid. Not registered: 0. |
| Receipt flag | `needs_gst_number` when `totalCents >= 10000`, `taxPaidCents > 0`, and no seller number. |
| Mileage 2026 | 73 cents first 5,000 km, 67 cents after. Territories (NT, NU, YT) 77 and 71. |
| Mileage 2025 | 72 and 66. Territories 76 and 70. |
| Mileage other years | Use the latest year in the table and return it as `rateYear` so the UI can say which year's rate is shown. |

- [ ] **Step 1: Write the failing tests**

```ts
// rates
expect(rateFor('ON', '2026-12-14')).toEqual({ label: 'HST', bp: 1300 });
expect(rateFor('NS', '2025-03-31').bp).toBe(1500);
expect(rateFor('NS', '2025-04-01').bp).toBe(1400);
expect(rateFor('AB', '2026-01-01')).toEqual({ label: 'GST', bp: 500 });
expect(rateFor('BC', '2026-01-01')).toEqual({ label: 'GST', bp: 500 });
expect(() => rateFor('ON', '2009-01-01')).toThrow('no rate for date');
// calc
expect(taxOn(50, 1300)).toBe(7);          // 6.5 rounds up
expect(taxOn(3333, 1300)).toBe(433);      // 433.29
expect(lineCents(150, 4567)).toBe(6851);  // 1.5 x 45.67 = 68.505
expect(documentTotals([{ qtyHundredths: 100, unitCents: 3333 }, { qtyHundredths: 100, unitCents: 3333 }, { qtyHundredths: 100, unitCents: 3334 }], 1300))
  .toEqual({ subtotalCents: 10000, taxCents: 1300, totalCents: 11300 }); // taxed once on subtotal
expect(documentTotals([], 1300)).toEqual({ subtotalCents: 0, taxCents: 0, totalCents: 0 });
// itc
expect(itcCents({ taxPaidCents: 1301, category: 'meals' }, true)).toBe(651);
expect(itcCents({ taxPaidCents: 1300, category: 'materials' }, true)).toBe(1300);
expect(itcCents({ taxPaidCents: 1300, category: 'materials' }, false)).toBe(0);
expect(receiptFlags({ totalCents: 10000, taxPaidCents: 1150, sellerGstNumber: null })).toEqual(['needs_gst_number']);
expect(receiptFlags({ totalCents: 9999, taxPaidCents: 1150, sellerGstNumber: null })).toEqual([]);
expect(receiptFlags({ totalCents: 50000, taxPaidCents: 0, sellerGstNumber: null })).toEqual([]);
// mileage
expect(mileageValueCents(50000, 2026, 'ON')).toBe(365000);          // 5,000 km x 73c
expect(mileageValueCents(60000, 2026, 'ON')).toBe(365000 + 67000);  // + 1,000 km x 67c
expect(mileageValueCents(10000, 2026, 'YT')).toBe(77000);
expect(kmRate(2030, 'ON').rateYear).toBe(2026);
```

- [ ] **Step 2: Run** `npx vitest run tests/tax`. Expected: FAIL.
- [ ] **Step 3: Implement** the four files. Rates are a typed array of `{ province, from, to?, label, bp }`.
- [ ] **Step 4: Run.** Expected: PASS.
- [ ] **Step 5: Write `docs/tax-rules.md`:** one row per pinned value with its source URL and "checked 2026-12-14". Sources: CRA GST/HST calculator and rates page; CRA "Calculate input tax credits – Methods"; Input Tax Credit Information (GST/HST) Regulations s.3; CRA T5018 slip page; Finance Canada 2026 automobile rates news release (2026-01-14).
- [ ] **Step 6: Commit** `git commit -m "tax rules core with tests and sources"`.

---

### Task 5: Contacts and jobs

**Plan-review additions:** Contacts accept and return the address fields. `POST /api/contacts/import` takes CSV text (header row with any of `name,email,phone,address_line1,address_line2,city,province,postal_code,type`; up to 500 rows; `name` required) and returns `{ created, skipped: [{ row, reason }] }`; a row whose name already exists (case-insensitive) is skipped; cells starting with `=`, `+`, `-` or `@` are stored as text unchanged. Tests: 3-row file with one duplicate and one missing name gives created 1, skipped 2 with reasons; row 501 is rejected with 422 for the whole file.


**Rulebook additions:** Contact body also takes `country` (ISO 3166 alpha-2, default `'CA'`) and `businessNumber`. Any field named or shaped like a social insurance number is not accepted: a `businessNumber` that is exactly 9 digits with no program suffix is stored, but a body containing `sin` is 422 `sin_not_accepted`. All writes call `audit()`. Add tests: `sin` in the body is 422; update writes an audit row whose `before_json` holds the old name.


**Files:**
- Create: `src/worker/routes/contacts.ts`, `src/worker/routes/jobs.ts`
- Test: `tests/contacts-jobs.test.ts`

**Interfaces:**
- Consumes: `requireUser`, `c.var.cdb`, `Province`.
- Produces: REST under `/api/contacts` and `/api/jobs`: `GET` list, `POST` create, `GET /:id`, `PATCH /:id`, `DELETE /:id`.
  - Contact body: `{ name, phone?, email?, province?, type: 'client' | 'sub' }`.
  - Job body: `{ name, clientId, address?, province?, status? }`. `province` defaults to the company's. `clientId` must be a contact of type `client` in the same company (else 422).
  - `GET /api/jobs` rows include `profitCents` = paid invoice payments minus expenses for the job (0 until Tasks 6 and 7 add data; compute with LEFT JOINs now).
  - Deleting a contact or job that other records point to returns 409 `{ error: 'in_use' }`.

- [ ] **Step 1: Write the failing tests:** create, list, update, delete for both; company B gets 404 for company A's contact id; job with another company's `clientId` is 422; job with a `sub` contact as client is 422; delete an in-use client is 409; empty `name` is 422.
- [ ] **Step 2: Run.** Expected: FAIL.
- [ ] **Step 3: Implement.**
- [ ] **Step 4: Run.** Expected: PASS.
- [ ] **Step 5: Commit** `git commit -m "contacts and jobs api"`.

---

### Task 6: Quotes, invoices, payments, client link, PDF

**Plan-review additions:**
- Tax needs the registration date: a document dated before `gst_registered_from` has `tax_bp = 0` even for a registered company (test both sides of the date).
- Numbers come from `next_invoice_number` / `next_quote_number`, incremented in the same statement that reads them; on a UNIQUE clash retry up to 5 times (test: two creates fired together get different numbers).
- The public page and PDF show the company's address, phone, email, payment note and logo, and the client's address. Test the public page with a client name, line description and notes of `<script>alert(1)</script>` and `"><img src=x onerror=alert(1)>`: the response must contain the escaped text and no executable tag.
- Payments and deposits are removed with `removed_at` and can be restored; a removed payment no longer counts toward the invoice's paid total and the status is recomputed (test).


**Design additions:** New migration `migrations/0002_due_date.sql` adds `documents.due_date TEXT` (nullable). Document body takes `dueDate?`; for an invoice it defaults to `issueDate` plus 30 days; it must not be earlier than `issueDate` (422). Every document response includes `dueDate` and `displayStatus` per Global Constraints. `GET /api/documents` accepts `displayStatus=`, `q=` (matches number, client name, notes) and `sort=client|amount|due|number` with `dir=asc|desc`. The public page and PDF show the due date. Tests: default due date; `displayStatus` is `Overdue` the day after `dueDate` and `Pending` on it; `Paid` overrides overdue; filter and sort return the expected order.


**Rulebook additions:**
- Locking replaces the earlier "has payments" rule: `PATCH` on an invoice that is not `draft` is 409 `locked`. `POST /:id/void` on an invoice with payments is 409 `has_payments`. Replace the test "an invoice with a payment cannot be edited, only voided" with: a sent invoice PATCH is 409 `locked`; a sent invoice with no payments can be voided; one with a payment cannot until the payment is deleted.
- A document for a client with `country != 'CA'` is 422 `foreign_client_unsupported` (test).
- Deposits: `POST /api/deposits { clientId, jobId?, amountCents, receivedDate, method }`, `GET /api/deposits`, `DELETE /api/deposits/:id` (only while unapplied), `POST /api/deposits/:id/apply { documentId }`. Apply needs a `sent` or `partial` invoice for the same client, creates a payment of the deposit amount dated the later of `receivedDate` and the invoice `issue_date`, and stores both ids on the deposit. A deposit carries no tax and appears in no tax total until applied. Tests: an unapplied deposit changes no HST figure; apply moves the invoice to `partial` or `paid`; applying more than the balance is 422 `over_balance`; applying twice is 409; a deposit for another client is 422.
- Every create, update, send, convert, void, payment and deposit action calls `audit()` (test one of each).


**Files:**
- Create: `src/worker/routes/documents.ts`, `src/worker/routes/payments.ts`, `src/worker/routes/public.ts`, `src/worker/pdf.ts`
- Test: `tests/documents.test.ts`, `tests/payments.test.ts`

**Interfaces:**
- Consumes: `rateFor`, `documentTotals`, `lineCents`, `cdb`, `signUp`.
- Produces:
  - `POST /api/documents { clientId, jobId?, kind, issueDate, notes?, lines: [{ description, qtyHundredths, unitCents }] }` returns the document with totals. If `jobId` is given, its client must equal `clientId` (else 422).
  - Tax province, stored as `tax_province`: the job's province when there is a job; else the client's province when set; else the company's province. `GET /api/documents?jobId=&kind=`, `GET /api/documents/:id`, `PATCH /api/documents/:id` (same body; recalculates), `POST /api/documents/:id/send` (draft to sent), `POST /api/documents/:id/convert` (quote to a new draft invoice with the same lines, quote becomes `accepted`), `POST /api/documents/:id/void` (invoice only).
  - Tax on create and on every PATCH: if the company is not GST registered, `tax_bp = 0` and `tax_label = ''`; else `rateFor(taxProvince, issueDate)`. The stored `tax_bp` is what later reads use; nothing recomputes a stored document from the rates table.
  - Numbering: per company and kind, next integer, formatted `Q-0001` and `INV-0001`.
  - `public_token`: 24 random bytes, base64url, set at create.
  - `POST /api/documents/:id/payments { amountCents, paidDate, method }`; `DELETE /api/payments/:id`. After each change set invoice status: total paid = 0 is `sent`, between is `partial`, equal to total is `paid`.
  - `GET /d/:token` returns an HTML page (no login): company name, logo, GST/HST number, client name, date, number, lines, tax label and rate, tax amount, total, status. `GET /d/:token/pdf` returns the same as PDF.
  - `renderDocumentPdf(doc: DocumentView): Promise<Uint8Array>` in `pdf.ts`; `DocumentView` holds the same fields as the page.

- [ ] **Step 1: Write the failing tests** (`tests/documents.test.ts`):

```ts
it('uses the job province, not the company province', async () => {
  // company ON, job province NS, issueDate 2026-06-01, one line 100.00
  expect(doc.taxBp).toBe(1400); expect(doc.taxCents).toBe(1400); expect(doc.totalCents).toBe(11400);
});
it('with no job, uses the client province, then the company province', async () => {
  // company ON, client province NB, no job -> taxBp 1500; client with no province -> 1300
});
it('rejects a job that belongs to a different client', async () => { /* 422 */ });
it('keeps the old rate for an invoice dated before a rate change', async () => {
  // job NS, issueDate 2025-03-31 -> taxBp 1500; GET it again -> still 1500
});
it('charges no tax when the company is not registered', async () => {
  // signUp({ gstRegistered: false }) -> taxBp 0, taxCents 0, taxLabel ''
});
it('numbers quotes and invoices separately per company', async () => {
  // first quote Q-0001, first invoice INV-0001, second invoice INV-0002; other company starts at INV-0001
});
it('convert copies lines into a draft invoice and accepts the quote', async () => {});
it('an invoice with a payment cannot be edited, only voided', async () => {
  // PATCH -> 409 { error: 'has_payments' }; void -> 200 status 'void'
});
it('public link works without login and shows the GST/HST number', async () => {
  // GET /d/:token -> 200, body contains company gst_number and 'INV-0001'; unknown token -> 404
});
it('pdf endpoint returns a PDF', async () => { /* content-type application/pdf, body starts with %PDF */ });
it('rejects a document with no lines', async () => { /* 422 */ });
```

(`tests/payments.test.ts`):

```ts
it('partial then full payment moves status sent -> partial -> paid', async () => {});
it('rejects a payment larger than the balance', async () => { /* 422 { error: 'over_balance' } */ });
it('rejects a payment on a quote, a draft, or a void invoice', async () => { /* 422 */ });
it('deleting a payment moves status back', async () => {});
it('rejects zero and negative amounts', async () => { /* 422 */ });
```

- [ ] **Step 2: Run.** Expected: FAIL.
- [ ] **Step 3: Implement** routes and `pdf.ts` (pdf-lib, one page, same fields as the HTML page).
- [ ] **Step 4: Run.** Expected: PASS.
- [ ] **Step 5: Commit** `git commit -m "quotes, invoices, payments, client link, pdf"`.

---

### Task 7: Receipts and trips

**Plan-review additions:** Expenses and trips use `removed_at` with restore. Tax paid on an expense dated before `gst_registered_from` gives `itcCents: 0` (test). Receipt uploads count toward the 1 GB company limit (413 `storage_full`; test with a lowered limit injected). Check image type by magic bytes.


**Rulebook additions:** A new expense whose `seller_name` (case-insensitive, trimmed), `expense_date` and `total_cents` all match an existing expense of the same company gets `flags` including `'possible_duplicate'`. Services take `confirmDuplicate?: boolean`; with actor `'ai'` and no `confirmDuplicate`, the create is refused with error `possible_duplicate` naming the existing expense id. With actor `'user'` it is created and flagged. Tests for both actors. All writes call `audit()`.


**Files:**
- Create: `src/worker/routes/expenses.ts`, `src/worker/routes/trips.ts`
- Test: `tests/expenses.test.ts`, `tests/trips.test.ts`

**Interfaces:**
- Consumes: `itcCents`, `receiptFlags`, `ExpenseCategory`, `mileageValueCents`, `kmRate`, `env.RECEIPTS`.
- Produces:
  - `POST /api/expenses { expenseDate, category, totalCents, taxPaidCents, sellerName?, sellerGstNumber?, jobId?, paidToContactId?, paidPersonally }`; list (`?jobId=&from=&to=`), get, patch, delete. Each returned expense includes `itcCents` and `flags`.
  - `PUT /api/expenses/:id/receipt` body is the image. Accept `image/jpeg`, `image/png`, `image/webp` up to 2 MB (else 415 or 413). R2 key `receipts/{companyId}/{expenseId}`. `GET /api/expenses/:id/receipt` streams it back, only for the owning company.
  - `taxPaidCents` must be between 0 and `totalCents` (else 422). `paidToContactId` must be a `sub` contact of the same company.
  - `POST /api/trips { tripDate, kmTenths, jobId?, note? }`; list, patch, delete. `GET /api/trips/summary?year=` returns `{ kmTenths, valueCents, rateYear, firstCents, afterCents }` using the company province.

- [ ] **Step 1: Write the failing tests:** create an expense and read back `itcCents` (meals 1301 gives 651; not-registered company gives 0); a $100.00 expense with tax and no seller number has `flags: ['needs_gst_number']`; `taxPaidCents > totalCents` is 422; unknown category is 422; receipt upload of `text/plain` is 415; a 3 MB image is 413; company B gets 404 on company A's receipt; deleting an expense deletes its R2 object; trips summary for 6,000 km in 2026 in ON returns `valueCents: 432000` and `rateYear: 2026`; `kmTenths` of 0 or negative is 422.
- [ ] **Step 2: Run.** Expected: FAIL.
- [ ] **Step 3: Implement.**
- [ ] **Step 4: Run.** Expected: PASS.
- [ ] **Step 5: Commit** `git commit -m "expenses with receipts, trips with mileage value"`.

---

### Task 8: Home numbers, HST summary, subcontractor totals

**Plan-review additions:** `GET /api/reports/hst/periods` returns the company's filing periods (from `hst_filing` and `year_end_month`) from `books_start` to today, newest first, each `{ from, to, dueDate }` with `dueDate` one month after `to` for monthly and quarterly filers and three months after for annual. `hstSummary` gains `beforeBooksStart: boolean`. All "today" values use the company time zone (test: a company in America/Vancouver at 01:00 UTC still sees yesterday's date). Removed rows are excluded from every figure (test).


**Design additions (the mock's Overview, search and bell):**
- `GET /api/overview?range=1|3|6` (months, default 1; the current calendar month counts as month 1) returns `{ owedToYouCents, overdueCents, depositsHeldCents, income: { cents, prevCents }, expenses: { cents, prevCents }, hstSetAsideCents, unconfirmedCount, smallSupplier? }`. Income is payments by `paid_date`; expenses are expenses by `expense_date`; `prevCents` is the same-length period immediately before. This replaces `GET /api/home` (do not build both).
- `GET /api/cashflow?months=3|6|12` returns `[{ month: 'YYYY-MM', inCents, outCents }]`, oldest first, always exactly that many rows with zeros for empty months.
- `GET /api/search?q=` (2 to 60 characters, else 422) returns up to 20 results `{ kind: 'client'|'invoice'|'quote'|'expense'|'job', id, title, subtitle, amountCents? }` matching client name, document number, job name and expense seller, case-insensitive. Escape `%` and `_` in the query. Run one scoped query per kind (the company-scope check rejects `OR`).
- `GET /api/notifications` returns a computed list, newest first: one item per overdue invoice, one for AI entries waiting for an OK (when `unconfirmedCount > 0`), one when `smallSupplier.status` is `near`, `over_quarter` or `over_four_quarters`, one per expense flagged `needs_gst_number`. Each item is `{ kind, title, body, link }`. `POST /api/notifications/seen` stores `users.notifications_seen_at` (add the column in `migrations/0003_notifications_seen.sql`); the list response includes `unseen: boolean`.
- Tests: overview income counts a payment in range and excludes one the day before the range; `prevCents` matches the prior period; cashflow returns exactly 6 rows with zeros; search finds an invoice by number and a client by partial name, does not return another company's rows, and treats `%` literally; notifications list an overdue invoice and flip `unseen` to false after seen.


**Rulebook additions:**
- `hstSummary` gains `supported: boolean` and `reason: 'quick_method' | 'exempt_sales' | null`. When the company has `uses_quick_method = 1` or `all_sales_taxable = 0`, it returns `supported: false`, the reason, and zeros. The UI then shows "Chalkbook does not support the Quick Method yet." or "Chalkbook does not support sales with no GST/HST yet." Tests for both.
- New file `src/worker/tax/threshold.ts`:

```ts
export function smallSupplierCheck(sales: { date: string; cents: number }[], asOf: string): {
  thisQuarterCents: number; lastFourQuartersCents: number;
  status: 'under' | 'near' | 'over_quarter' | 'over_four_quarters';
  chargeFrom: string | null;   // first date GST/HST must be charged
  registerBy: string | null;   // chargeFrom + 29 days
};
```

  Sales are invoice subtotals (sent, partial, paid) by issue date. Calendar quarters. Rules: `over_quarter` when sales inside one calendar quarter pass 3,000,000 cents; `chargeFrom` is the date of the sale that crossed. Otherwise `over_four_quarters` when the total of any four consecutive calendar quarters ending at or before the current one passes 3,000,000; `chargeFrom` is the day after the end of the month that follows that quarter. `near` at 2,500,000 or more in the last four quarters. Tests:

```ts
// one quarter: 20,000 on 2026-01-15 and 15,000 on 2026-02-10
expect(r.status).toBe('over_quarter'); expect(r.chargeFrom).toBe('2026-02-10'); expect(r.registerBy).toBe('2026-03-11');
// four quarters: 9,000 in each of Q1..Q4 2026 (last sale 2026-11-20), asOf 2026-12-31
expect(r.status).toBe('over_four_quarters'); expect(r.chargeFrom).toBe('2027-02-01');
// 26,000 over four quarters -> 'near', chargeFrom null;  10,000 -> 'under'
```

- `GET /api/home` for a company with `gst_registered = 0` also returns `smallSupplier` (the object above). Creating or sending an invoice dated on or after `chargeFrom` for an unregistered company is 422 `must_register_gst` with the `chargeFrom` and `registerBy` dates in the message.


**Files:**
- Create: `src/worker/tax/summary.ts`, `src/worker/tax/t5018.ts`, `src/worker/routes/home.ts`, `src/worker/routes/reports.ts`
- Test: `tests/reports.test.ts`

**Interfaces (produces):**

```ts
export function hstSummary(cdb: CompanyDb, gstRegistered: boolean, from: string, to: string):
  Promise<{ salesCents: number; taxCollectedCents: number; itcCents: number; netCents: number; unconfirmedCount: number }>;
export function subTotals(cdb: CompanyDb, year: number):
  Promise<{ contactId: string; name: string; totalExTaxCents: number; needsSlip: boolean }[]>;
```

- `hstSummary` rules: sales and tax collected come from invoices with status `sent`, `partial` or `paid` whose `issue_date` is in the period (owed by invoice date, paid or not). Draft and void are excluded. `itcCents` sums `itcCents()` over expenses with `expense_date` in the period. `netCents = taxCollectedCents - itcCents`. Not registered: all four are 0.
- `subTotals` rules: expenses with `paid_to_contact_id` set, grouped by contact, calendar year, `totalExTaxCents = total_cents - tax_paid_cents`. `needsSlip` is true when `totalExTaxCents > 50000`.
- `GET /api/home` returns `{ owedToYouCents, monthIncomeCents, monthExpensesCents, hstSetAsideCents }`: `owedToYouCents` = unpaid balance on `sent` and `partial` invoices; month income = payments this calendar month; month expenses = expenses this month; `hstSetAsideCents` = `netCents` for the current calendar quarter (never below 0).
- `GET /api/reports/hst?from=&to=` and `GET /api/reports/subs?year=`.
- `unconfirmedCount` is the number of invoices and expenses in the period with `confirmed_at IS NULL`. `GET /api/home` also returns `unconfirmedCount` across all time.
- `GET /api/unconfirmed` lists unconfirmed documents, payments, expenses and trips. `POST /api/confirm { items: [{ kind: 'document'|'payment'|'expense'|'trip', id }] }` sets `confirmed_at`. Session cookie only; these routes are not MCP tools.

- [ ] **Step 1: Write the failing tests:** an AI-entered expense counts in `itcCents` and raises `unconfirmedCount` to 1, and after `POST /api/confirm` the count is 0 and the numbers are unchanged; an unpaid `sent` invoice counts in tax collected; a `draft` and a `void` invoice do not; an invoice dated one day outside the period does not; ITC uses the meals half rule; not-registered company returns all zeros; `needsSlip` is false at exactly 50000 and true at 50001; `/api/home` returns the four numbers for a seeded company; empty company returns all zeros, not nulls.
- [ ] **Step 2: Run.** Expected: FAIL.
- [ ] **Step 3: Implement.**
- [ ] **Step 4: Run.** Expected: PASS.
- [ ] **Step 5: Commit** `git commit -m "home numbers, hst summary, sub totals"`.

---

### Task 9: Accountant pack, full download, delete account

**Plan-review additions:** `README.txt` in the pack lists every file and column in plain words. A second cron (`0 8 * * *`) erases R2 receipts of expenses removed more than 30 days ago and logs the count. The per-company write limit (300 per hour, 429 `slow_down`) is enforced in one middleware using the `rate_limits` table (test with a lowered limit injected).


**Rulebook additions:**
- `GET /api/history?entity=&id=` returns the audit rows for one record, newest first. The full download includes `audit_log.csv` and `deposits.csv`; the accountant pack includes `deposits.csv`.
- Monthly backup. A cron trigger (`0 13 1 * *`) runs `sendMonthlyBackups(env)` in `src/worker/backup.ts`: for each company, build the full download; if it is 5 MB or less attach it to an email to the company's user, otherwise email a download link that needs sign-in. The email body is exactly: "Here is this month's copy of your Chalkbook records. CRA requires business records to be kept in Canada, so save this file on a computer or drive you keep in Canada." Write a `backup_log` row either way. One company's failure must not stop the others. Tests: two companies get one email each with only their own data; a mocked send failure for the first still sends the second and logs `ok = 0`; the body text matches exactly.


**Files:**
- Create: `src/worker/export/pack.ts`, `src/worker/routes/export.ts`, `src/worker/routes/account.ts`
- Test: `tests/export.test.ts`

**Interfaces:**
- Consumes: `hstSummary`, `subTotals`, `cdb`, `env.RECEIPTS`.
- Produces:
  - `buildPack(cdb: CompanyDb, env: Env, company: CompanyRow, from: string, to: string): Promise<Uint8Array>` (zip via fflate).
  - `GET /api/export/pack?from=&to=` returns `chalkbook-pack-{from}-to-{to}.zip` with: `invoices.csv`, `payments.csv`, `expenses.csv`, `trips.csv`, `subcontractors.csv`, `hst-summary.csv`, `README.txt` (holds the "Check these numbers" notice), and `receipts/{expenseId}.{ext}`.
  - `GET /api/export/all` returns every company table as CSV plus all receipts.
  - CSV rules: header row, money as dollars with two decimals (`113.00`), fields quoted when they contain a comma, quote or newline, and any field starting with `=`, `+`, `-` or `@` is prefixed with `'` so a spreadsheet does not run it as a formula.
  - `DELETE /api/account { confirmName }`: `confirmName` must equal the company name exactly (else 422). Deletes all company rows, the user, sessions and R2 objects.

- [ ] **Step 1: Write the failing tests:** unzip the pack and check the seven fixed file names exist; `invoices.csv` has the header `number,issue_date,client,job,status,subtotal,tax_label,tax_rate,tax,total` and the seeded row with `113.00`; a seller named `=HYPERLINK("x")` is written starting with `'=`; a description with a comma is quoted; a receipt uploaded in Task 7 appears under `receipts/`; an expense outside the range is absent; `DELETE /api/account` with the wrong name is 422; with the right name every table has zero rows for that company, R2 is empty for it, another company's rows are untouched, and the old cookie gets 401.
- [ ] **Step 2: Run.** Expected: FAIL.
- [ ] **Step 3: Implement.**
- [ ] **Step 4: Run.** Expected: PASS.
- [ ] **Step 5: Commit** `git commit -m "accountant pack, full download, delete account"`.

---

### Task 10: MCP server for Claude and ChatGPT

**Plan-review additions:** The server declares `instructions` (one string in `src/worker/mcp/instructions.ts`, using `APP_NAME`) that tell a connected AI, in plain sentences: money goes in and out as dollar strings; never calculate or supply tax, totals or rates — the app does; ask the user for the seller's GST/HST number on receipts of $100 or more; check `possible_duplicate` before confirming one; entries you add stay marked until the user confirms them in the app; you cannot void, remove, confirm or delete — tell the user to do that in the app; clients outside Canada, the Quick Method and sales with no GST/HST are not supported yet; never ask for or store a social insurance number; for personal tax questions (such as salary or dividends) explain the trade-offs and tell the user to ask an accountant. Every tool has a title and `readOnlyHint` (true for list/get/search tools). Add tools `import_contacts` and `get_hst_periods`. Tests: the instructions string contains each of the rules above by a key phrase; every list/get/search tool is marked read-only and no write tool is.


**Design additions:** Add tools `get_overview`, `get_cashflow` and `search` (same shapes as the API, money as dollar strings). Replace `get_home` with `get_overview`.


**Rulebook additions:** Add tools `list_deposits`, `create_deposit`, `apply_deposit`, `get_history`. `create_expense` takes `confirmDuplicate`. `create_contact` rejects any `sin` field. The consent page shows, above the approve button: "Connecting an AI app sends your business records to that AI company under your own account with them." Add `GET /api/connections` and `DELETE /api/connections/:id` (session only) to list and revoke issued tokens; a revoked token gets 401 on the next tool call (test).


**Files:**
- Create: `src/worker/mcp/server.ts`, `src/worker/mcp/tools.ts`, `src/worker/mcp/dollars.ts`, `src/worker/mcp/oauth.ts`, `src/worker/routes/upload.ts`
- Modify: `src/worker/index.ts`, `wrangler.jsonc`
- Test: `tests/mcp/dollars.test.ts`, `tests/mcp/tools.test.ts`, `tests/upload-link.test.ts`

**Interfaces:**
- Consumes: every service function from Tasks 5 to 9, `requireUser`, `companyDb`.
- Produces:
  - Remote MCP endpoint at `/mcp` (Streamable HTTP). OAuth with `@cloudflare/workers-oauth-provider`: the consent page is served by the app and needs a signed-in session; the issued token carries `{ userId, companyId }`. Use the `cloudflare:agents-sdk` and `mcp-server-dev:build-mcp-server` skills for the current SDK shape.
  - Every tool builds `companyDb(env.DB, token.companyId)` and calls a service with actor `'ai'`. A tool has no other way to reach the database.
  - `parseDollarString(s: string): number` in `dollars.ts`: accepts `"113"`, `"113.5"`, `"113.50"`, `"1,234.50"`; returns cents; throws `Error('bad_amount')` for anything else, including numbers passed as JSON numbers, negatives, more than two decimals, and currency symbols. All tool money inputs are dollar strings and all tool money outputs are dollar strings with two decimals. Cents never cross the MCP boundary.
  - Tools (exact names): `get_company`, `list_contacts`, `create_contact`, `list_jobs`, `create_job`, `update_job`, `list_documents`, `get_document`, `create_document`, `update_document`, `send_document`, `convert_quote`, `record_payment`, `list_expenses`, `create_expense`, `update_expense`, `get_receipt_upload_link`, `list_trips`, `create_trip`, `get_home`, `get_hst_summary`, `get_sub_totals`, `get_mileage_summary`.
  - `create_document` and `update_document` take lines as `{ description, quantity: string, unitPrice: string }`. They never accept a tax amount, tax rate or total; the response returns the app's computed tax and total.
  - Every tool result that reports money ends with the line: `Calculated by Chalkbook. Entries added by AI stay marked until confirmed in the app.`
  - A service validation error becomes a tool error result with the same `error` code and a plain sentence the AI can act on (for example `over_balance: payment is more than the $56.50 still owed`).
  - `get_receipt_upload_link { expenseId }` returns `https://<host>/u/<token>`: 24 random bytes, stored hashed in `upload_links`, 15 minutes, single use. `GET /u/:token` is a no-login page with one file picker; `POST /u/:token` stores the image under the same rules as Task 7 (type, 2 MB) and marks the link used.

- [ ] **Step 1: Write the failing tests**

```ts
// dollars
expect(parseDollarString('113')).toBe(11300);
expect(parseDollarString('113.5')).toBe(11350);
expect(parseDollarString('1,234.50')).toBe(123450);
for (const bad of ['113.505', '-5', '$5', 'abc', '', '1e3']) expect(() => parseDollarString(bad)).toThrow('bad_amount');
// tools (call the tool handlers directly with a token for company A)
it('create_expense stores the row as entered_by ai and unconfirmed', async () => {});
it('create_document rejects any tax, taxRate or total field in the input', async () => { /* error unknown_field */ });
it('create_document returns the app tax for the client province', async () => { /* NB client, "100.00" -> tax "15.00", total "115.00" */ });
it('a tool cannot see another company', async () => { /* get_document with company B id -> not_found */ });
it('record_payment over the balance returns over_balance', async () => {});
it('there is no tool named void_document, delete_*, confirm_* or delete_account', async () => { /* assert on the tool list */ });
it('money in tool results is a two-decimal dollar string', async () => { /* /^\d+\.\d{2}$/ */ });
// upload link
it('link works once, then 410', async () => {});
it('expired link is 410', async () => {});
it('link for company A expense cannot attach to company B', async () => {});
it('rejects text/plain with 415 and a 3 MB image with 413', async () => {});
```

- [ ] **Step 2: Run** `npx vitest run tests/mcp tests/upload-link.test.ts`. Expected: FAIL.
- [ ] **Step 3: Implement** `dollars.ts`, the tool table in `tools.ts` (one entry per tool: name, description, input schema, service call), the server and OAuth wiring, and the upload routes.
- [ ] **Step 4: Run.** Expected: PASS.
- [ ] **Step 5: Connect a real client.** Add the deployed or `wrangler dev` tunnel URL as a custom connector in Claude, approve on the consent page, and run: "Add a $56.50 Home Depot receipt for materials dated today, then show my HST summary for this quarter." Expected: the expense appears in the app with the "Added by AI" badge and the summary shows 1 unconfirmed.
- [ ] **Step 6: Commit** `git commit -m "mcp server, oauth, receipt upload links"`.

---

### Task 11: Sprig design system, app shell, sign-in, setup, Overview

**Files:**
- Create: `src/shared/brand.ts`, `src/web/styles/tokens.css`, `src/web/styles/sprig.css`, `src/web/fonts/*` (DM Sans 400 and 700 plus `OFL.txt`), `src/web/main.tsx`, `src/web/api.ts`, `src/web/money.ts`, `src/web/theme.ts`, `src/web/components/{Sidebar,Topbar,SearchDialog,NotificationsMenu,Dialog,Toast,Badge,Icon,BarChart,Sparkline,Notice,EmptyState}.tsx`, `src/web/pages/{SignIn,Setup,Overview}.tsx`
- Test: `src/web/money.test.ts`, `src/web/pages/Setup.test.tsx`, `src/web/components/Sidebar.test.tsx`, `src/web/components/BarChart.test.tsx`

**Interfaces:**
- Consumes: `/api/me`, `/api/auth/*`, `/api/company`, `/api/overview`, `/api/cashflow`, `/api/search`, `/api/notifications`, `/api/documents?displayStatus=`.
- Produces:
  - `APP_NAME = 'Sprig'` in `src/shared/brand.ts`.
  - `tokens.css`: every `core` value and both `modes` (light, dark) from `docs/design/Sprig-Design-System.html` as CSS custom properties named `--sp-<token>`, copied exactly. Dark applies under `[data-theme="dark"]` and under `prefers-color-scheme: dark` when no `data-theme` is set.
  - `sprig.css`: the design system's `sp-` component rules (`sp-button`, `sp-card`, `sp-field`, `sp-input`, `sp-badge`, `sp-chip`, `sp-table`, `sp-dialog`, `sp-toast`, `sp-notice`, `sp-tabs`, `sp-segment`, `sp-nav`, `sp-skeleton`, `sp-art` and the rest) ported verbatim, plus the app-shell layout rules from `docs/design/Sprig.html` (sidebar, top bar, `stats`, `grid`, `card`, `hero`, `entry`).
  - Fonts: extract DM Sans regular and bold from the base64 data in the design files into `src/web/fonts/` as files; do not inline base64 in CSS. Keep the OFL licence text from the end of `Sprig.html`.
  - `api<T>(path, init?)` throwing `ApiError { status, error }`; 401 routes to `/signin`; 409 `needs_company` routes to `/setup`.
  - `formatCents(cents): string` gives `$1,234.50` (en-CA). `parseDollars(input): number | null` (`"12.5"` is 1250, `"1,234"` is 123400, `"abc"` is null, more than two decimals is null).
  - `<BarChart months={[{month,inCents,outCents}]} />` renders paired bars as buttons with an accessible label per month and a "Show as table" control that swaps to an `sp-table` of the same numbers.
  - Routes: `/signin`, `/setup`, `/` (Overview), `/invoices`, `/expenses`, `/jobs`, `/clients`, `/reports`, `/settings`.
- Overview, matching the mock's structure: greeting line with the period select (This month, Last 3 months, Last 6 months) and a primary "New invoice" button; three stat cards (hero card with the landscape art showing **Owed to you** and a "View invoices" button, an Income card and an Expenses card each with amount, trend vs the prior period and a sparkline); a Cash flow card (3, 6, 12 months); an Invoices card (outstanding total and the three most urgent invoices); a Recent activity card (latest payments and expenses). No "Total balance", no bank accounts.
- When `hstSetAsideCents > 0` the Overview shows it as a line under the stat cards. When `unconfirmedCount > 0` it shows an `sp-notice`: "N entries added by AI need your OK" linking to the review list. For an unregistered company with `smallSupplier.status` not `under`, an `sp-notice` states the amount and dates.
- Setup shows the GST-only notice from Global Constraints when the chosen province is BC, SK or MB, has no Quebec option, hides the GST/HST number field when "Registered for GST/HST" is off, and asks the three rulebook questions (filing frequency, Quick Method, everything taxable) under a "More about your business" disclosure with defaults annual, no, yes.
- Search dialog opens with Ctrl/Cmd+K and from the top bar, debounces 200 ms, lists results from `/api/search`, and shows "No matches" when empty.

- [ ] **Step 1: Write the failing tests:** `parseDollars` and `formatCents` cases above; Setup shows the notice for BC and not for ON, lists no Quebec option, hides the number field when not registered; Sidebar marks the current route with `aria-current="page"` and lists exactly Overview, Invoices, Expenses, Jobs, Clients, Reports; BarChart renders one labelled button per month and the table view shows the same dollar values.
- [ ] **Step 2: Run** `npx vitest run --project web`. Expected: FAIL.
- [ ] **Step 3: Implement** tokens, component styles, shell, and the three pages.
- [ ] **Step 4: Run.** Expected: PASS. Then `npm run dev`, open the app beside `docs/design/Sprig.html` at 1440, 980, 760 and 375 px wide in light and dark, and fix visible differences in spacing, colour, radius and type.
- [ ] **Step 5: Commit** `git commit -m "sprig design system, app shell, sign-in, setup, overview"`.

---

### Task 12: Web app working screens

**Files:**
- Create: `src/web/pages/{Invoices,DocumentEditor,DocumentView,Expenses,ExpenseForm,TripForm,Jobs,JobDetail,Clients,ClientDetail,Reports,Settings,ReviewAi,Admin}.tsx`, `src/web/shrinkImage.ts`
- Test: `src/web/pages/DocumentEditor.test.tsx`, `src/web/pages/Invoices.test.tsx`, `src/web/shrinkImage.test.ts`

**Interfaces:**
- Consumes: `api`, `formatCents`, `parseDollars`, the Task 11 components, all `/api` routes from Tasks 5 to 10.
- Produces: `shrinkImage(file: File): Promise<Blob>` returns a JPEG, longest side at most 1600 px, quality 0.7.
- Invoices: the design system's "Invoice register" pattern. Tabs for Invoices and Quotes; search box; status filter chips (independent, reversible); sortable by client, amount and due date; rows show client, number, due or paid date, amount and a status badge with text. Deposits held are listed under a "Deposits" tab with an "Apply to invoice" action.
- DocumentEditor: the design system's "New invoice" compose pattern in a dialog on desktop and full screen under 760 px. Fields: client (with "add new"), optional job, issue date, due date, line items, notes. It shows a live total preview for display only; saved numbers always come from the API response. A sent invoice opens read-only in DocumentView with "Mark paid", "Copy client link", "Download PDF" and "Void". For a company in BC, SK or MB the GST-only notice shows above the total.
- Expenses: list with category filter and month total; "Snap receipt" opens ExpenseForm (photo, amount, tax, seller, seller GST/HST number, category, job, paid personally). A Trips tab lists trips with the year's km and value. An expense with `flags` including `needs_gst_number` shows "Add the seller's GST/HST number to claim this tax back." One with `possible_duplicate` shows "This looks like a receipt you already entered."
- Jobs and JobDetail: jobs with status and profit; detail lists the job's quotes, invoices, payments, expenses and trips.
- Clients and ClientDetail: clients and subcontractors (segmented control), each with its documents or payments. No field for a social insurance number.
- Reports: Cash flow (BarChart with table view), HST summary for a chosen period (with the "Check these numbers" notice, the unconfirmed count, and the "not supported yet" messages), Mileage, Subcontractor totals, and "Bookkeeper pack" download.
- Settings: company details and the three rulebook questions; theme toggle; "Connect Claude or ChatGPT" (MCP address with copy button, three plain steps, the data notice, and the list of connections with Disconnect); "Review AI entries" (rows with OK and "OK all"); download all data; delete account; Admin (admins only).
- Rows with `confirmedAt: null` show an "Added by AI" badge everywhere they appear. Every record's detail view has a "History" link showing its audit rows.

- [ ] **Step 1: Write the failing tests:** DocumentEditor shows the server's `taxCents` and `totalCents` after save, not its own preview; DocumentView of a sent invoice has no editable fields and offers Void; Invoices filters by the Overdue chip and sorts by amount; `shrinkImage` of a 4000 x 3000 image returns a JPEG no larger than 1600 px on its long side.
- [ ] **Step 2: Run.** Expected: FAIL.
- [ ] **Step 3: Implement** the screens. If this task's diff passes about 2,500 lines, stop after Invoices, DocumentEditor, DocumentView and Expenses, commit, and report DONE_WITH_CONCERNS so the rest is dispatched as a second task.
- [ ] **Step 4: Run.** Expected: PASS. Then walk this path by hand at 1440 and 375 px wide: sign up, add client, quote, convert, send, open client link, mark paid, snap receipt, log trip, HST summary, download pack, connect page.
- [ ] **Step 5: Commit** `git commit -m "invoices, expenses, jobs, clients, reports, settings screens"`.

---

### Task 13: Install to home screen, legal pages, tax recheck, deploy

**Plan-review additions:** Turn on Workers observability (logs) in `wrangler.jsonc`. `sendEmail` failures are logged and stored in `settings.last_email_error` with a timestamp, shown on the admin page. The support address (`support_email`) appears on the sign-in page, Settings and the privacy page. Before deploy, confirm from Cloudflare's current docs that the email binding can send to any recipient from the app's domain and what it costs; if it cannot, stop and report rather than deploying a sign-in that cannot email.


**Rulebook additions:** The privacy page must also state: the privacy contact (from `getSetting('privacy_contact_email')`, set on the admin page), that records may be stored and processed in the United States by Cloudflare, that connected AI apps receive data under the user's own account with that AI company, and that Chalkbook never stores social insurance numbers. Create `docs/breach-plan.md` (who decides, the "real risk of significant harm" test, report to the Privacy Commissioner, notify affected people, record every breach) and an empty `docs/breach-log.md` with columns date, what happened, data involved, risk assessment, actions, reported (keep entries 24 months or longer). Terms and privacy wording are drafts marked "to be reviewed by a lawyer". Grep the built app and docs for the banned words in Global Constraints and fix any hit.


**Files:**
- Create: `src/web/public/manifest.webmanifest`, `src/web/public/icons/*`, `src/web/pages/{Privacy,Terms}.tsx`
- Modify: `docs/tax-rules.md`, `wrangler.jsonc`

- [ ] **Step 1: Add the web app manifest** (name "Chalkbook", `display: standalone`, 192 and 512 icons) and link it. No service worker and no offline mode.
- [ ] **Step 2: Add Privacy and Terms pages.** Privacy states what is stored, that each company's data is separate, that receipts sit in Cloudflare R2, and how to export and delete. Terms carry the "tool, not a licensed accountant" statement. Link both from sign-in and More.
- [ ] **Step 3: Recheck every row of `docs/tax-rules.md`** against its CRA source URL. Update "checked" dates. If a value changed, fix the table in `rates.ts` or `mileage.ts`, add a test, and note it in the commit.
- [ ] **Step 4: Run the full suite** `npx vitest run`. Expected: all PASS.
- [ ] **Step 5: Deploy.** Create the D1 database and R2 bucket, apply the migration, `npx wrangler deploy`. Attach `chalkbook.ca` once Cameron has bought it. Sign in as the first user (becomes admin) and set `email_from` on the admin page.
- [ ] **Step 6: Commit** `git commit -m "install manifest, privacy, terms, tax recheck, deploy"`.

---

## What Cameron does

- Buy `chalkbook.ca` and add it to Cloudflare.
- Create the GitHub repo (or give access to create it).
- Optional: create Google sign-in keys and paste them on the admin page. Email-link sign-in works without them.
