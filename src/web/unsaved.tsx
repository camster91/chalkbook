// Asks before typed changes are thrown away: browser back, a link in the app, a refresh or a
// closed tab, and closing a form's dialog. Nothing is asked when nothing changed.
import { useCallback, useContext, useEffect } from 'react';
import { UNSAFE_DataRouterContext, useBlocker } from 'react-router';

export const DISCARD_MESSAGE = 'Discard your changes? What you typed will be lost.';

// Once the person has agreed to discard (closing a form's dialog), a navigation that the close
// itself starts goes ahead without asking a second time.
let agreedAt = 0;
const justAgreed = () => Date.now() - agreedAt < 1000;

function useBeforeUnload(when: boolean) {
  useEffect(() => {
    if (!when) return;
    const onUnload = (e: BeforeUnloadEvent) => {
      e.preventDefault();
      // Older browsers need returnValue set to show their own "Leave site?" prompt.
      e.returnValue = '';
    };
    window.addEventListener('beforeunload', onUnload);
    return () => window.removeEventListener('beforeunload', onUnload);
  }, [when]);
}

function BlockNavigation({ when }: { when: boolean }) {
  const blocker = useBlocker(when);
  useEffect(() => {
    if (blocker.state !== 'blocked') return;
    if (justAgreed() || window.confirm(DISCARD_MESSAGE)) blocker.proceed();
    else blocker.reset();
  }, [blocker]);
  return null;
}

/** Put inside a form; `when` is true while it holds unsaved changes. */
export function UnsavedGuard({ when }: { when: boolean }) {
  useBeforeUnload(when);
  // In-app navigation can only be held back under a data router (the app's; some tests use a
  // plain MemoryRouter, where only the refresh guard applies).
  const dataRouter = useContext(UNSAFE_DataRouterContext);
  return dataRouter ? <BlockNavigation when={when} /> : null;
}

/** A close handler for a form's dialog (Cancel, ×, Escape, backdrop) that asks first when dirty. */
export function useGuardedClose(dirty: boolean, onClose: () => void): () => void {
  return useCallback(() => {
    if (dirty) {
      if (!window.confirm(DISCARD_MESSAGE)) return;
      agreedAt = Date.now();
    }
    onClose();
  }, [dirty, onClose]);
}
