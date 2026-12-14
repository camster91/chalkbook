-- Company details, GST registration date, books start, time zone, numbering, contact addresses,
-- and soft removal. SQLite cannot add NOT NULL columns without a default, so these are nullable
-- (or defaulted) and the app fills them.

ALTER TABLE companies ADD COLUMN gst_registered_from TEXT;
ALTER TABLE companies ADD COLUMN books_start TEXT;
ALTER TABLE companies ADD COLUMN time_zone TEXT;
ALTER TABLE companies ADD COLUMN address_line1 TEXT;
ALTER TABLE companies ADD COLUMN address_line2 TEXT;
ALTER TABLE companies ADD COLUMN city TEXT;
ALTER TABLE companies ADD COLUMN postal_code TEXT;
ALTER TABLE companies ADD COLUMN phone TEXT;
ALTER TABLE companies ADD COLUMN email TEXT;
ALTER TABLE companies ADD COLUMN payment_note TEXT;
ALTER TABLE companies ADD COLUMN next_invoice_number INTEGER DEFAULT 1;
ALTER TABLE companies ADD COLUMN next_quote_number INTEGER DEFAULT 1;

ALTER TABLE contacts ADD COLUMN address_line1 TEXT;
ALTER TABLE contacts ADD COLUMN address_line2 TEXT;
ALTER TABLE contacts ADD COLUMN city TEXT;
ALTER TABLE contacts ADD COLUMN postal_code TEXT;

ALTER TABLE payments ADD COLUMN removed_at TEXT;
ALTER TABLE expenses ADD COLUMN removed_at TEXT;
ALTER TABLE trips ADD COLUMN removed_at TEXT;
ALTER TABLE deposits ADD COLUMN removed_at TEXT;

-- Bytes of the stored receipt photo, so storage use is a SUM and needs no bucket listing.
ALTER TABLE expenses ADD COLUMN receipt_bytes INTEGER NOT NULL DEFAULT 0;

-- Backfill rows that existed before this migration. The sign-up day in UTC is the best
-- available "created date"; the time zone follows the province map.
UPDATE companies SET books_start = substr(created_at, 1, 10) WHERE books_start IS NULL;
UPDATE companies SET gst_registered_from = substr(created_at, 1, 10)
  WHERE gst_registered = 1 AND gst_registered_from IS NULL;
UPDATE companies SET time_zone = CASE province
  WHEN 'NL' THEN 'America/St_Johns'
  WHEN 'NS' THEN 'America/Halifax'
  WHEN 'NB' THEN 'America/Halifax'
  WHEN 'PE' THEN 'America/Halifax'
  WHEN 'ON' THEN 'America/Toronto'
  WHEN 'QC' THEN 'America/Toronto'
  WHEN 'MB' THEN 'America/Winnipeg'
  WHEN 'SK' THEN 'America/Regina'
  WHEN 'AB' THEN 'America/Edmonton'
  WHEN 'NT' THEN 'America/Edmonton'
  WHEN 'BC' THEN 'America/Vancouver'
  WHEN 'YT' THEN 'America/Vancouver'
  WHEN 'NU' THEN 'America/Iqaluit'
  ELSE 'America/Toronto' END
  WHERE time_zone IS NULL;
