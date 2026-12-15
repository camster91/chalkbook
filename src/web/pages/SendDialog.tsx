import { useState } from 'react';
import { Link } from 'react-router';
import { APP_NAME } from '../../shared/brand';
import { api, errorMessage } from '../api';
import { Dialog } from '../components/Dialog';
import { Icon } from '../components/Icon';
import { DownloadLink } from '../components/DownloadLink';
import { Notice } from '../components/Notice';
import { longDate } from '../dates';
import { formatCents } from '../money';
import type { Doc, Totals } from '../types';
import { SavedTotals } from './DocumentEditor';

// Refusals that the owner fixes in Settings (GST/HST number, registering after $30,000).
const SETTINGS_PROBLEMS = ['gst_number_required', 'must_register_gst'];

/** The totals a draft will be sent with (the server's preview), else the stored ones. */
export const sendTotals = (d: Doc): Totals => d.sendPreview?.totals ?? d;

/** "Tax changed since this draft was saved — new total $3,390.00", or null. */
export function taxChangedText(d: Doc): string | null {
  const t = d.sendPreview?.totals;
  return d.sendPreview?.changed && t ? `Tax changed since this draft was saved — new total ${formatCents(t.totalCents)}` : null;
}

export function ProblemNotice({ problem }: { problem: { error: string; message: string | null } }) {
  return (
    <Notice tone="warning">
      {problem.message ?? 'This cannot be sent as it is. Edit it and try again.'}{' '}
      {SETTINGS_PROBLEMS.includes(problem.error) && (
        <Link to="/settings#gst" className="link">
          Open Settings
        </Link>
      )}
    </Notice>
  );
}

// One "Send to client" step: shows the final totals, offers the client's held deposits, then locks
// the document and hands over the client link and the PDF. Nothing is emailed in phase 1.
export function SendDialog({ open, d, onClose, onSent }: { open: boolean; d: Doc; onClose: () => void; onSent: () => void }) {
  return (
    <Dialog open={open} title={`Send ${d.number} to ${d.clientName}`} onClose={onClose}>
      {open && <SendSteps d={d} onClose={onClose} onSent={onSent} />}
    </Dialog>
  );
}

function SendSteps({ d, onClose, onSent }: { d: Doc; onClose: () => void; onSent: () => void }) {
  const [picked, setPicked] = useState<string[]>([]);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState('');
  const [sent, setSent] = useState(false);
  const [copied, setCopied] = useState('');
  const totals = sendTotals(d);
  const isInvoice = d.kind === 'invoice';
  const deposits = isInvoice ? (d.heldDeposits ?? []) : [];
  const pickedCents = deposits.filter((x) => picked.includes(x.id)).reduce((n, x) => n + x.amountCents, 0);
  const problem = d.sendPreview?.problem ?? null;
  const changed = taxChangedText(d);
  const link = `${window.location.origin}/d/${d.publicToken}`;

  async function send() {
    if (busy) return;
    setBusy(true);
    setError('');
    try {
      await api(`/api/documents/${d.id}/send`, { method: 'POST', body: picked.length ? { depositIds: picked } : {} });
      setSent(true);
      onSent();
    } catch (e) {
      setError(errorMessage(e));
    } finally {
      setBusy(false);
    }
  }

  async function copy() {
    try {
      await navigator.clipboard.writeText(link);
      setCopied('Link copied.');
    } catch {
      setCopied(`Copy this link: ${link}`);
    }
  }

  if (sent) {
    return (
      <div className="sp-stack" style={{ gap: 16 }}>
        <Notice tone="positive">
          {d.number} is locked and ready. Copy the link or download the PDF and send it to your client.
        </Notice>
        {copied && <p className="muted small" role="status" style={{ overflowWrap: 'anywhere' }}>{copied}</p>}
        {error && (
          <Notice tone="negative" alert>
            {error}
          </Notice>
        )}
        <div className="sp-row wrap-actions">
          <button type="button" className="sp-button sp-secondary" onClick={copy} data-autofocus>
            <Icon name="link" />
            Copy link
          </button>
          <DownloadLink href={`/api/documents/${d.id}/pdf`} onError={setError}>
            <Icon name="download" />
            Download PDF
          </DownloadLink>
          <button type="button" className="sp-button sp-push" onClick={onClose}>
            Done
          </button>
        </div>
      </div>
    );
  }

  return (
    <div className="sp-stack" style={{ gap: 16 }}>
      {changed && <Notice tone="info">{changed}</Notice>}
      <SavedTotals d={totals} />
      {deposits.length > 0 && (
        <fieldset className="sp-stack" style={{ gap: 8, border: 0, padding: 0, margin: 0 }}>
          <legend className="small">Deposits {d.clientName} paid ahead</legend>
          {deposits.map((x) => {
            const on = picked.includes(x.id);
            const tooBig = !on && pickedCents + x.amountCents > totals.totalCents;
            return (
              <label key={x.id} className="sp-row" style={{ gap: 8 }}>
                <input
                  type="checkbox"
                  checked={on}
                  disabled={tooBig}
                  onChange={() => setPicked((p) => (on ? p.filter((id) => id !== x.id) : [...p, x.id]))}
                />
                <span>
                  Apply the {formatCents(x.amountCents)} deposit (received {longDate(x.receivedDate)})
                  {tooBig && <small className="muted"> · more than this invoice</small>}
                </span>
              </label>
            );
          })}
          {pickedCents > 0 && (
            <p className="small">
              Your client will owe <b>{formatCents(totals.totalCents - pickedCents)}</b> after the deposit.
            </p>
          )}
        </fieldset>
      )}
      {problem && <ProblemNotice problem={problem} />}
      <p style={{ lineHeight: 1.6 }}>
        {isInvoice
          ? 'Sending locks the invoice: after this it cannot be changed, only voided. '
          : 'You can still change a sent quote until it is turned into an invoice. '}
        {APP_NAME} does not email it for you. Next you can copy the link or download the PDF.
      </p>
      {error && (
        <Notice tone="negative" alert>
          {error}
        </Notice>
      )}
      <div className="sp-row">
        <button type="button" className="sp-button sp-secondary" onClick={onClose}>
          Cancel
        </button>
        <button type="button" className="sp-button sp-push" aria-busy={busy} disabled={busy || problem !== null} onClick={send} data-autofocus>
          Send to client
        </button>
      </div>
    </div>
  );
}
