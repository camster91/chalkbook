import { useState, type ReactNode } from 'react';
import { ApiError, checkDownload, errorMessage } from '../api';
import { Notice } from './Notice';

// A download button that checks the file first (a HEAD request), so an expired sign-in, a limit
// or a server error is said on screen instead of the browser quietly saving an error file.
// A signed-out person is sent to sign in. `onError` hands the message to the page instead of
// showing it under the button.
export function DownloadLink({
  href,
  className = 'sp-button sp-secondary',
  children,
  onError,
}: {
  href: string;
  className?: string;
  children: ReactNode;
  onError?: (message: string) => void;
}) {
  const [problem, setProblem] = useState('');
  const [busy, setBusy] = useState(false);
  const report = onError ?? setProblem;

  async function go(e: React.MouseEvent<HTMLAnchorElement>) {
    e.preventDefault();
    if (busy) return;
    setBusy(true);
    report('');
    try {
      await checkDownload(href);
      const a = document.createElement('a');
      a.href = href;
      a.download = '';
      document.body.appendChild(a);
      a.click();
      a.remove();
    } catch (err) {
      report(
        err instanceof ApiError && err.status !== 0 && err.status !== 429
          ? 'The file could not be downloaded. Try again in a moment.'
          : errorMessage(err),
      );
    } finally {
      setBusy(false);
    }
  }

  return (
    <>
      <a className={className} href={href} download onClick={go} aria-busy={busy}>
        {children}
      </a>
      {!onError && problem && (
        <Notice tone="negative" alert>
          {problem}
        </Notice>
      )}
    </>
  );
}
