import { useState, type CSSProperties, type ReactNode } from 'react';
import { errorMessage } from '../api';
import { Dialog } from './Dialog';
import { Notice } from './Notice';

// Person-only actions (void, remove, restore, confirm, delete) ask first. The dialog names what
// will happen; the action button says it again. A failure stays in the dialog.
export function Confirm({
  open,
  title,
  action,
  danger,
  onConfirm,
  onClose,
  children,
  problem,
}: {
  open: boolean;
  title: string;
  action: string;
  danger?: boolean;
  onConfirm: () => Promise<void>;
  onClose: () => void;
  children: ReactNode;
  /** Plain words for a failure; defaults to errorMessage. */
  problem?: (e: unknown) => string;
}) {
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState('');
  async function go() {
    if (busy) return;
    setBusy(true);
    setError('');
    try {
      await onConfirm();
      onClose();
    } catch (e) {
      setError((problem ?? errorMessage)(e));
    } finally {
      setBusy(false);
    }
  }
  return (
    <Dialog open={open} title={title} onClose={onClose}>
      <div className="sp-stack" style={{ '--gap': '16px' } as CSSProperties}>
        <div style={{ lineHeight: 1.6 }}>{children}</div>
        {error && (
          <Notice tone="negative" alert>
            {error}
          </Notice>
        )}
        <div className="sp-row">
          <button type="button" className="sp-button sp-secondary" onClick={onClose}>
            Cancel
          </button>
          <button type="button" className={`sp-button sp-push${danger ? ' sp-danger' : ''}`} aria-busy={busy} disabled={busy} onClick={go} data-autofocus>
            {action}
          </button>
        </div>
      </div>
    </Dialog>
  );
}
