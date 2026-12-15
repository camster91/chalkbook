// Asks before typed changes are thrown away: browser back, a link in the app, a refresh or a
// closed tab, and closing a form's dialog. Nothing is asked when nothing changed.
//
// Each open form with unsaved changes registers itself (UnsavedGuard). One UnsavedChangesRoot,
// mounted once in the app, holds the single router blocker and the single beforeunload listener
// for all of them, so how many forms are open, or the order they mount and unmount in, never
// drops the guard (react-router allows only one blocker at a time).
import { useCallback, useContext, useEffect, useSyncExternalStore } from 'react';
import { UNSAFE_DataRouterContext, useBlocker } from 'react-router';

export const DISCARD_MESSAGE = 'Discard your changes? What you typed will be lost.';

// Once the person has agreed to discard (closing a form's dialog), a navigation that the close
// itself starts goes ahead without asking a second time.
let agreedAt = 0;
const justAgreed = () => Date.now() - agreedAt < 1000;

// The forms that hold unsaved changes right now.
const dirtyForms = new Set<symbol>();
const listeners = new Set<() => void>();
const notify = () => listeners.forEach((l) => l());
const subscribe = (l: () => void) => {
  listeners.add(l);
  return () => listeners.delete(l);
};
const anyDirty = () => dirtyForms.size > 0;

/** Put inside a form; `when` is true while it holds unsaved changes. */
export function UnsavedGuard({ when }: { when: boolean }) {
  useEffect(() => {
    if (!when) return;
    const me = Symbol('form');
    dirtyForms.add(me);
    notify();
    return () => {
      dirtyForms.delete(me);
      notify();
    };
  }, [when]);
  return null;
}

function BlockNavigation() {
  const blocker = useBlocker(() => anyDirty() && !justAgreed());
  useEffect(() => {
    if (blocker.state !== 'blocked') return;
    if (window.confirm(DISCARD_MESSAGE)) blocker.proceed();
    else blocker.reset();
  }, [blocker]);
  return null;
}

/** Mount once, inside the router. */
export function UnsavedChangesRoot() {
  const dirty = useSyncExternalStore(subscribe, anyDirty, anyDirty);
  useEffect(() => {
    if (!dirty) return;
    const onUnload = (e: BeforeUnloadEvent) => {
      e.preventDefault();
      // Older browsers need returnValue set to show their own "Leave site?" prompt.
      e.returnValue = '';
    };
    window.addEventListener('beforeunload', onUnload);
    return () => window.removeEventListener('beforeunload', onUnload);
  }, [dirty]);
  // In-app navigation can only be held back under a data router (the app's; some tests use a
  // plain MemoryRouter, where only the refresh guard applies).
  const dataRouter = useContext(UNSAFE_DataRouterContext);
  return dataRouter ? <BlockNavigation /> : null;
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
