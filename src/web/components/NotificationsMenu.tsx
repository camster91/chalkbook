import { useEffect, useState } from 'react';
import { Link } from 'react-router';
import { api, errorMessage } from '../api';
import { localDay, useCompany } from '../company';
import { longDate } from '../dates';
import { Dialog } from './Dialog';
import { EmptyState } from './EmptyState';
import { Notice } from './Notice';

export interface Notification {
  kind: string;
  title: string;
  body: string;
  link: string;
  at: string;
}

// The bell's list. Opening it marks everything as seen.
export function NotificationsMenu({ open, onClose, onSeen }: { open: boolean; onClose: () => void; onSeen: () => void }) {
  const company = useCompany();
  const [items, setItems] = useState<Notification[] | null>(null);
  const [problem, setProblem] = useState('');

  useEffect(() => {
    if (!open) return;
    setProblem('');
    api<{ items: Notification[]; unseen: boolean }>('/api/notifications')
      .then((r) => {
        setItems(r.items);
        if (r.unseen) return api('/api/notifications/seen', { method: 'POST', body: {} }).then(onSeen);
      })
      .catch((e) => setProblem(errorMessage(e)));
  }, [open, onSeen]);

  return (
    <Dialog open={open} title="Notifications" onClose={onClose}>
      {problem && <Notice tone="negative">{problem}</Notice>}
      {!problem && items === null && (
        <div className="skel" role="status" aria-label="Loading">
          <div className="sp-skeleton" />
          <div className="sp-skeleton" />
        </div>
      )}
      {items?.length === 0 && <EmptyState>Nothing needs your attention.</EmptyState>}
      <div className="menu-list">
        {items?.map((n, i) => (
          <Link key={i} to={n.link} className="entry" onClick={onClose}>
            <div>
              {n.title}
              <small>{n.body}</small>
              <small>{longDate(localDay(n.at, company))}</small>
            </div>
          </Link>
        ))}
      </div>
    </Dialog>
  );
}
