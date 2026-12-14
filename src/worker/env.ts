export interface Env {
  DB: D1Database;
  RECEIPTS: R2Bucket;
  ASSETS: Fetcher;
  EMAIL: SendEmail;
  // The OAuth provider's grants, tokens and clients (only hashes and encrypted props).
  OAUTH_KV: KVNamespace;
}
