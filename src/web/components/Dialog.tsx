import { useEffect, useId, useRef, type ReactNode } from 'react';
import { Icon } from './Icon';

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
        onClose();
      }}
      onClick={(e) => {
        if (e.target === ref.current) {
          e.stopPropagation();
          onClose();
        }
      }}
    >
      <div className="dialog-head">
        <h2 id={titleId}>{title}</h2>
        <button type="button" className="sp-button sp-ghost sp-square sp-push" aria-label="Close" onClick={onClose}>
          <Icon name="x" />
        </button>
      </div>
      {children}
    </dialog>
  );
}
