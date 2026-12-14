-- Invoice due date (YYYY-MM-DD, company local date). Nullable: quotes have none, and SQLite
-- cannot add a NOT NULL column without a default. The app fills it for every new invoice.
ALTER TABLE documents ADD COLUMN due_date TEXT;

-- Rows that existed before this migration: invoices get the default of issue date + 30 days.
UPDATE documents SET due_date = date(issue_date, '+30 days') WHERE kind = 'invoice' AND due_date IS NULL;

-- Lookups by the public link token and by document for lines and payments.
CREATE INDEX idx_document_lines_document ON document_lines (company_id, document_id);
CREATE INDEX idx_payments_document ON payments (company_id, document_id);
