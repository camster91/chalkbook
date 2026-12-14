-- When the user last opened the notifications list (ISO 8601 UTC). NULL: never.
ALTER TABLE users ADD COLUMN notifications_seen_at TEXT;
