// Cron schedules, matching wrangler.jsonc triggers. Kept out of index.ts (entry exports only default).
// The backup runs every hour on the 1st, 2nd and 3rd. Each run backs up a capped number of
// companies (backup.ts BACKUPS_PER_RUN) and skips those already done this month, so the runs
// together finish everyone.
export const CRON_BACKUP = '0 * 1-3 * *';
export const CRON_PURGE = '0 8 * * *';
