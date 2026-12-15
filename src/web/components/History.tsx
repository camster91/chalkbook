import { useState } from 'react';
import { Dialog } from './Dialog';
import { Icon } from './Icon';
import { useLoad, Problem } from '../hooks';

interface HistoryRow {
  id: string;
  at: string;
  actor: 'user' | 'ai' | 'system';
  action: string;
  /** Payments and the quote an invoice came from, in plain words (see services/history.ts). */
  summary?: string;
}

const ACTIONS: Record<string, string> = {
  create: 'Created',
  update: 'Changed',
  send: 'Sent',
  void: 'Voided',
  delete: 'Removed',
  restore: 'Restored',
  confirm: 'Checked and OK’d',
  convert: 'Turned into an invoice',
  apply: 'Applied to an invoice',
};
const WHO = { user: 'by you', ai: 'by AI', system: `automatically` } as const;

// "History" on a record's detail view: its change log from /api/history, newest first.
export function HistoryButton({ entity, id }: { entity: string; id: string }) {
  const [open, setOpen] = useState(false);
  return (
    <>
      <button type="button" className="sp-button sp-ghost" onClick={() => setOpen(true)}>
        <Icon name="clock" />
        History
      </button>
      <Dialog open={open} title="History" onClose={() => setOpen(false)}>
        {open && <HistoryList entity={entity} id={id} />}
      </Dialog>
    </>
  );
}

function HistoryList({ entity, id }: { entity: string; id: string }) {
  const rows = useLoad<HistoryRow[]>(`/api/history?entity=${encodeURIComponent(entity)}&id=${encodeURIComponent(id)}`);
  if (rows.error) return <Problem text={rows.error} retry={rows.retry} />;
  if (!rows.data) return <div className="sp-skeleton" />;
  if (rows.data.length === 0) return <p className="sp-muted">No changes recorded yet.</p>;
  return (
    <ol className="history">
      {rows.data.map((r) => (
        <li key={r.id}>
          <b>{r.summary ?? ACTIONS[r.action] ?? r.action}</b> {WHO[r.actor] ?? ''}
          <small>{new Date(r.at).toLocaleString('en-CA', { dateStyle: 'medium', timeStyle: 'short' })}</small>
        </li>
      ))}
    </ol>
  );
}
