// Cron schedules, matching wrangler.jsonc triggers. Kept out of index.ts (entry exports only default).
// The backup runs on the 1st, 2nd and 3rd: companies already backed up this month are skipped, so
// the later runs only finish what a cut-short run on the 1st did not reach.
export const CRON_BACKUP = '0 13 1-3 * *';
export const CRON_PURGE = '0 8 * * *';
