import { useCallback, useEffect, useState } from 'react';
import { api, ApiError, errorMessage } from './api';
import { Notice } from './components/Notice';

// Loads one thing; keeps its error so a failed card can offer to try again. A null path waits.
// Data always belongs to the current path: when the path changes (or closes and opens again)
// the old data is dropped at once, so a screen never shows one record or period under another's
// heading. retry() loads the same path again and keeps showing the data until the new copy comes.
export function useLoad<T>(path: string | null) {
  const [loaded, setLoaded] = useState<{ path: string; data: T } | null>(null);
  const [error, setError] = useState('');
  const [status, setStatus] = useState(0);
  const [tick, setTick] = useState(0);
  const [shown, setShown] = useState(path);
  if (shown !== path) {
    // Adjusting state while rendering: React re-renders before anything is shown.
    setShown(path);
    setLoaded(null);
    setError('');
    setStatus(0);
  }
  useEffect(() => {
    if (!path) return;
    let gone = false;
    setError('');
    setStatus(0);
    api<T>(path)
      .then((d) => !gone && setLoaded({ path, data: d }))
      .catch((e) => {
        if (gone) return;
        setError(errorMessage(e));
        setStatus(e instanceof ApiError ? e.status : 0);
      });
    return () => {
      gone = true;
    };
  }, [path, tick]);
  const retry = useCallback(() => setTick((t) => t + 1), []);
  const data = loaded && loaded.path === path ? loaded.data : null;
  // status: the HTTP status of the last failure (404 means the record does not exist).
  return { data, error, status, retry };
}

export function Problem({ text, retry }: { text: string; retry: () => void }) {
  return (
    <Notice tone="negative">
      {text}{' '}
      <button type="button" className="sp-button sp-secondary sp-sm" onClick={retry} style={{ marginTop: 8 }}>
        Try again
      </button>
    </Notice>
  );
}

/** Sets the browser tab title. */
export function useTitle(title: string, appName: string) {
  useEffect(() => {
    document.title = `${title} · ${appName}`;
  }, [title, appName]);
}

export const unconfirmed = (r: { confirmedAt: string | null }) => r.confirmedAt === null;
