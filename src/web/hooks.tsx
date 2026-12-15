import { useCallback, useEffect, useState } from 'react';
import { api, errorMessage } from './api';
import { Notice } from './components/Notice';

// Loads one thing; keeps its error so a failed card can offer to try again. A null path waits.
export function useLoad<T>(path: string | null) {
  const [data, setData] = useState<T | null>(null);
  const [error, setError] = useState('');
  const [tick, setTick] = useState(0);
  useEffect(() => {
    if (!path) return;
    let gone = false;
    setError('');
    api<T>(path)
      .then((d) => !gone && setData(d))
      .catch((e) => !gone && setError(errorMessage(e)));
    return () => {
      gone = true;
    };
  }, [path, tick]);
  const retry = useCallback(() => setTick((t) => t + 1), []);
  return { data, error, retry };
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
