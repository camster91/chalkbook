import { createContext, useContext, useEffect, useId, useMemo, useRef, useState, type ReactNode } from 'react';
import { UnsavedGuard, useGuardedClose } from '../unsaved';
import { Icon } from './Icon';

// A form inside a Dialog reports whether it has unsaved changes (useFormChanges); the dialog then
// asks before Escape, ×, the backdrop or the form's Cancel (useDialogClose) throw them away, and
// holds back navigation and refresh while they last.
const DirtyContext = createContext<{ report: (dirty: boolean) => void; close: () => void } | null>(null);

/** True when `values` differ from how they were when the form opened (and it is not saving). */
export function useFormChanges(values: unknown, saving = false): boolean {
  const snapshot = JSON.stringify(values);
  const [initial] = useState(snapshot);
  const dirty = !saving && snapshot !== initial;
  const ctx = useContext(DirtyContext);
  useEffect(() => ctx?.report(dirty), [dirty, ctx]);
  useEffect(() => () => ctx?.report(false), [ctx]);
  return dirty;
}

/** The dialog's own close, which asks first when its form has unsaved changes. */
export function useDialogClose(fallback: () => void): () => void {
  return useContext(DirtyContext)?.close ?? fallback;
}

// A modal sp-dialog on the native <dialog>. Escape (the dialog's cancel event), the Close
// button and a click on the backdrop all call onClose; focus goes back to whatever had it
// before the dialog opened. Mark the control that should take focus with data-autofocus.
export function Dialog({
  open,
  title,
  onClose,
  children,
  wide,
  full,
}: {
  open: boolean;
  title: string;
  onClose: () => void;
  children: ReactNode;
  wide?: boolean;
  /** A compose dialog: wide on desktop, the whole screen under 760 px. */
  full?: boolean;
}) {
  const ref = useRef<HTMLDialogElement>(null);
  const titleId = useId();
  const [dirty, setDirty] = useState(false);
  useEffect(() => {
    if (!open) setDirty(false);
  }, [open]);
  const close = useGuardedClose(dirty, onClose);
  const ctx = useMemo(() => ({ report: setDirty, close }), [close]);

  useEffect(() => {
    const el = ref.current;
    if (!el || !open) return;
    const before = document.activeElement as HTMLElement | null;
    if (typeof el.showModal === 'function') {
      if (!el.open) el.showModal();
    } else el.setAttribute('open', '');
    // showModal focuses the first control (the Close button); a field marked data-autofocus wins.
    el.querySelector<HTMLElement>('[data-autofocus]')?.focus();
    return () => {
      if (typeof el.close === 'function' && el.open) el.close();
      else el.removeAttribute('open');
      before?.focus?.();
    };
  }, [open]);

  if (!open) return null;
  return (
    <dialog
      ref={ref}
      className={`sp-dialog${full ? ' compose' : ''}`}
      aria-labelledby={titleId}
      style={wide && !full ? { width: 'min(620px,92vw)' } : undefined}
      // React passes cancel up the component tree, so a nested dialog's Escape would close its
      // parent dialogs too; stop it here so only the topmost dialog closes.
      onCancel={(e) => {
        e.preventDefault();
        e.stopPropagation();
        close();
      }}
      onClick={(e) => {
        if (e.target === ref.current) {
          e.stopPropagation();
          close();
        }
      }}
    >
      <UnsavedGuard when={dirty} />
      <div className="dialog-head">
        <h2 id={titleId}>{title}</h2>
        <button type="button" className="sp-button sp-ghost sp-square sp-push" aria-label="Close" onClick={close}>
          <Icon name="x" />
        </button>
      </div>
      <DirtyContext.Provider value={ctx}>{children}</DirtyContext.Provider>
    </dialog>
  );
}
