// After a deploy, an open tab may ask for a code file from the previous build, which is gone
// (404). The fix is a fresh page load. reloadOnce allows that at most once a minute per tab, so a
// file that is really broken shows the error screen instead of reloading forever.
const KEY = 'sprig-reloaded-at';
const WINDOW_MS = 60_000;

export function reloadOnce(storage: Storage, now: number = Date.now()): boolean {
  try {
    const last = Number(storage.getItem(KEY) ?? 0);
    if (last && now - last < WINDOW_MS) return false;
    storage.setItem(KEY, String(now));
    return true;
  } catch {
    return false;
  }
}

/** True for the errors browsers give when a lazily loaded code file cannot be fetched. */
export function isChunkLoadError(e: unknown): boolean {
  const msg = e instanceof Error ? e.message : '';
  return /dynamically imported module|Importing a module script failed|module script.*failed|Loading chunk/i.test(msg);
}

/** Reload the page for a missing code file, once (see reloadOnce). Returns whether it reloaded. */
export function recoverFromChunkError(): boolean {
  let storage: Storage;
  try {
    storage = window.sessionStorage;
  } catch {
    return false;
  }
  if (!reloadOnce(storage)) return false;
  window.location.reload();
  return true;
}
