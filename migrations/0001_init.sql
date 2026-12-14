-- Chalkbook initial schema. Money is integer cents. Tax rates are integer basis points.
-- Dates are YYYY-MM-DD strings; timestamps are ISO 8601 UTC strings.

CREATE TABLE companies (
  id TEXT PRIMARY KEY,
  name TEXT NOT NULL,
  province TEXT NOT NULL,
  gst_number TEXT,
  gst_registered INTEGER NOT NULL DEFAULT 0,
  hst_filing TEXT NOT NULL DEFAULT 'annual' CHECK (hst_filing IN ('monthly','quarterly','annual')),
  uses_quick_method INTEGER NOT NULL DEFAULT 0,
  all_sales_taxable INTEGER NOT NULL DEFAULT 1,
  logo_key TEXT,
  year_end_month INTEGER,
  country TEXT NOT NULL DEFAULT 'CA',
  currency TEXT NOT NULL DEFAULT 'CAD',
  distance_unit TEXT NOT NULL DEFAULT 'km',
  created_at TEXT NOT NULL
);

CREATE TABLE users (
  id TEXT PRIMARY KEY,
  company_id TEXT,
  email TEXT NOT NULL UNIQUE,
  is_admin INTEGER NOT NULL DEFAULT 0,
  created_at TEXT NOT NULL
);
CREATE INDEX idx_users_company_id ON users (company_id);

CREATE TABLE sessions (
  id TEXT PRIMARY KEY,
  user_id TEXT NOT NULL,
  expires_at TEXT NOT NULL
);

CREATE TABLE login_tokens (
  token_hash TEXT PRIMARY KEY,
  email TEXT NOT NULL,
  expires_at TEXT NOT NULL,
  used_at TEXT
);

CREATE TABLE settings (
  key TEXT PRIMARY KEY,
  value TEXT
);

CREATE TABLE contacts (
  id TEXT PRIMARY KEY,
  company_id TEXT NOT NULL,
  name TEXT NOT NULL,
  phone TEXT,
  email TEXT,
  province TEXT,
  country TEXT NOT NULL DEFAULT 'CA',
  business_number TEXT,
  type TEXT NOT NULL CHECK (type IN ('client','sub')),
  created_at TEXT NOT NULL
);
CREATE INDEX idx_contacts_company_id ON contacts (company_id);

CREATE TABLE jobs (
  id TEXT PRIMARY KEY,
  company_id TEXT NOT NULL,
  name TEXT NOT NULL,
  client_id TEXT,
  address TEXT,
  province TEXT NOT NULL,
  status TEXT NOT NULL DEFAULT 'quoted' CHECK (status IN ('quoted','active','done')),
  created_at TEXT NOT NULL
);
CREATE INDEX idx_jobs_company_id ON jobs (company_id);

CREATE TABLE documents (
  id TEXT PRIMARY KEY,
  company_id TEXT NOT NULL,
  client_id TEXT NOT NULL,
  job_id TEXT,
  kind TEXT NOT NULL CHECK (kind IN ('quote','invoice')),
  number TEXT NOT NULL,
  status TEXT NOT NULL DEFAULT 'draft'
    CHECK (status IN ('draft','sent','accepted','declined','partial','paid','void')),
  issue_date TEXT NOT NULL,
  tax_province TEXT NOT NULL,
  tax_label TEXT NOT NULL DEFAULT '',
  tax_bp INTEGER NOT NULL DEFAULT 0,
  subtotal_cents INTEGER NOT NULL DEFAULT 0,
  tax_cents INTEGER NOT NULL DEFAULT 0,
  total_cents INTEGER NOT NULL DEFAULT 0,
  public_token TEXT UNIQUE,
  notes TEXT,
  entered_by TEXT NOT NULL DEFAULT 'user',
  confirmed_at TEXT,
  created_at TEXT NOT NULL,
  UNIQUE (company_id, kind, number)
);
CREATE INDEX idx_documents_company_id ON documents (company_id);

CREATE TABLE document_lines (
  id TEXT PRIMARY KEY,
  company_id TEXT NOT NULL,
  document_id TEXT NOT NULL,
  position INTEGER NOT NULL,
  description TEXT NOT NULL,
  qty_hundredths INTEGER NOT NULL,
  unit_cents INTEGER NOT NULL,
  line_cents INTEGER NOT NULL
);
CREATE INDEX idx_document_lines_company_id ON document_lines (company_id);

CREATE TABLE payments (
  id TEXT PRIMARY KEY,
  company_id TEXT NOT NULL,
  document_id TEXT NOT NULL,
  amount_cents INTEGER NOT NULL,
  paid_date TEXT NOT NULL,
  method TEXT NOT NULL CHECK (method IN ('etransfer','cash','cheque','card')),
  entered_by TEXT NOT NULL DEFAULT 'user',
  confirmed_at TEXT
);
CREATE INDEX idx_payments_company_id ON payments (company_id);

CREATE TABLE expenses (
  id TEXT PRIMARY KEY,
  company_id TEXT NOT NULL,
  job_id TEXT,
  paid_to_contact_id TEXT,
  expense_date TEXT NOT NULL,
  category TEXT NOT NULL,
  total_cents INTEGER NOT NULL,
  tax_paid_cents INTEGER NOT NULL DEFAULT 0,
  seller_name TEXT,
  seller_gst_number TEXT,
  paid_personally INTEGER NOT NULL DEFAULT 0,
  receipt_key TEXT,
  entered_by TEXT NOT NULL DEFAULT 'user',
  confirmed_at TEXT,
  created_at TEXT NOT NULL
);
CREATE INDEX idx_expenses_company_id ON expenses (company_id);

CREATE TABLE trips (
  id TEXT PRIMARY KEY,
  company_id TEXT NOT NULL,
  job_id TEXT,
  trip_date TEXT NOT NULL,
  km_tenths INTEGER NOT NULL,
  note TEXT,
  entered_by TEXT NOT NULL DEFAULT 'user',
  confirmed_at TEXT
);
CREATE INDEX idx_trips_company_id ON trips (company_id);

CREATE TABLE upload_links (
  token_hash TEXT PRIMARY KEY,
  company_id TEXT NOT NULL,
  expense_id TEXT NOT NULL,
  expires_at TEXT NOT NULL,
  used_at TEXT
);
CREATE INDEX idx_upload_links_company_id ON upload_links (company_id);

CREATE TABLE deposits (
  id TEXT PRIMARY KEY,
  company_id TEXT NOT NULL,
  client_id TEXT NOT NULL,
  job_id TEXT,
  amount_cents INTEGER NOT NULL,
  received_date TEXT NOT NULL,
  method TEXT NOT NULL CHECK (method IN ('etransfer','cash','cheque','card')),
  applied_document_id TEXT,
  applied_payment_id TEXT,
  entered_by TEXT NOT NULL DEFAULT 'user',
  confirmed_at TEXT
);
CREATE INDEX idx_deposits_company_id ON deposits (company_id);

CREATE TABLE audit_log (
  id TEXT PRIMARY KEY,
  company_id TEXT NOT NULL,
  at TEXT NOT NULL,
  actor TEXT NOT NULL CHECK (actor IN ('user','ai','system')),
  user_id TEXT,
  entity TEXT NOT NULL,
  entity_id TEXT NOT NULL,
  action TEXT NOT NULL,
  before_json TEXT,
  after_json TEXT
);
CREATE INDEX idx_audit_log_company_id ON audit_log (company_id);

CREATE TABLE backup_log (
  id TEXT PRIMARY KEY,
  company_id TEXT NOT NULL,
  sent_at TEXT NOT NULL,
  bytes INTEGER NOT NULL,
  ok INTEGER NOT NULL
);
CREATE INDEX idx_backup_log_company_id ON backup_log (company_id);
