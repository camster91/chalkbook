import { useEffect } from 'react';
import { useRouteError } from 'react-router';
import { APP_NAME } from '../shared/brand';
import { Notice } from './components/Notice';
import { isChunkLoadError, recoverFromChunkError } from './reload';

// Once this page has started reloading, every later render (the boundary can render more than
// once, each time with a fresh error) shows "Updating" rather than asking for a second reload.
let reloadStarted = false;
function reloadFor(error: unknown): boolean {
  if (!isChunkLoadError(error)) return false;
  if (!reloadStarted) reloadStarted = recoverFromChunkError();
  return reloadStarted;
}

// The router's last resort. A missing code file after a deploy reloads the page once by itself;
// anything else (or a second failure) shows a plain screen with a Reload button.
export function RootError() {
  const error = useRouteError();
  const reloading = reloadFor(error);
  useEffect(() => {
    document.title = `Something went wrong · ${APP_NAME}`;
  }, []);
  return (
    <main className="centred">
      <div className="card sp-stack" style={{ gap: 16 }}>
        <h1 className="sp-heading">{reloading ? `Updating ${APP_NAME}…` : 'Something went wrong'}</h1>
        {!reloading && (
          <>
            <Notice tone="info">
              {isChunkLoadError(error)
                ? `${APP_NAME} was updated while this page was open. Reload to get the new version.`
                : 'This page hit a problem. Reloading usually fixes it. Nothing you saved is lost.'}
            </Notice>
            <div>
              <button type="button" className="sp-button" onClick={() => window.location.reload()}>
                Reload
              </button>
            </div>
          </>
        )}
      </div>
    </main>
  );
}
