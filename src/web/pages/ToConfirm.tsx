import { useState, type CSSProperties } from 'react';
import { Link } from 'react-router';
import { APP_NAME } from '../../shared/brand';
import { api, ApiError, errorMessage } from '../api';
import { Confirm } from '../components/Confirm';
import { EmptyState } from '../components/EmptyState';
import { Icon } from '../components/Icon';
import { useToast } from '../components/Toast';
import { longDate } from '../dates';
import { Problem, useLoad, useTitle } from '../hooks';
import { formatCents } from '../money';

type Kind = 'document' | 'payment' | 'expense' | 'trip' | 'deposit';
interface Item {
  kind: Kind;
  id: string;
  date: string;
  title: string;
  amountCents: number | null;
}

const GROUPS: [Kind, string][] = [
  ['document', 'Invoices and quotes'],
  ['payment', 'Payments'],
  ['deposit', 'Deposits'],
  ['expense', 'Expenses'],
  ['trip', 'Trips'],
];

// Where each kind of entry can be opened. Payments have no page of their own and the list does
// not say which invoice they are on, so they have no link.
function linkFor(it: Item): string | null {
  switch (it.kind) {
    case 'document':
      return `/invoices/${it.id}`;
    case 'expense':
      return `/expenses/${it.id}`;
    case 'trip':
      return '/expenses?tab=trips';
    case 'deposit':
      return '/invoices?tab=deposits';
    default:
      return null;
  }
}

// Entries an AI app added that no person has OK'd yet. They already count in every total; OK
// only says a person has looked and they are right. Person only: never offered to the AI.
export function ToConfirm() {
  useTitle('AI entries to check', APP_NAME);
  const toast = useToast();
  const list = useLoad<Item[]>('/api/unconfirmed');
  const [asking, setAsking] = useState<Item[] | null>(null);
  const items = list.data ?? [];

  async function ok(these: Item[]) {
    await api('/api/confirm', { method: 'POST', body: { items: these.map(({ kind, id }) => ({ kind, id })) } });
    toast(these.length === 1 ? 'Marked as checked.' : `${these.length} entries marked as checked.`);
    list.retry();
  }

  return (
    <>
      <div className="intro">
        <div>
          <h1>AI entries to check</h1>
          <p className="muted">Added from Claude or ChatGPT. They already count in your totals. Open each one, and press OK when it is right.</p>
        </div>
        {items.length > 1 && (
          <div className="actions">
            <button type="button" className="sp-button" onClick={() => setAsking(items)}>
              <Icon name="check-check" />
              OK all
            </button>
          </div>
        )}
      </div>
      {list.error ? (
        <Problem text={list.error} retry={list.retry} />
      ) : !list.data ? (
        <div className="sp-skeleton" />
      ) : items.length === 0 ? (
        <section className="card">
          <EmptyState action={<Link to="/" className="sp-button sp-secondary">Back to Overview</Link>}>Nothing to check. Every entry has a person’s OK.</EmptyState>
        </section>
      ) : (
        <div className="sp-stack" style={{ '--gap': '20px' } as CSSProperties}>
          {GROUPS.map(([kind, label]) => {
            const rows = items.filter((i) => i.kind === kind);
            if (rows.length === 0) return null;
            return (
              <section key={kind} className="card" aria-labelledby={`group-${kind}`}>
                <h2 id={`group-${kind}`} className="card-title">
                  {label}
                </h2>
                <ul className="check-list">
                  {rows.map((it) => {
                    const to = linkFor(it);
                    return (
                      <li key={it.id}>
                        <div>
                          {to ? (
                            <Link to={to} className="row-link">
                              {it.title}
                            </Link>
                          ) : (
                            <b>{it.title}</b>
                          )}
                          <small>{longDate(it.date)}</small>
                        </div>
                        {it.amountCents !== null && <span className="sp-num">{formatCents(it.amountCents)}</span>}
                        <button type="button" className="sp-button sp-secondary sp-sm" aria-label={`OK ${it.title}`} onClick={() => setAsking([it])}>
                          <Icon name="check" />
                          OK
                        </button>
                      </li>
                    );
                  })}
                </ul>
              </section>
            );
          })}
        </div>
      )}
      <Confirm
        open={asking !== null}
        title={asking?.length === 1 ? 'Mark this entry as checked?' : `Mark ${asking?.length ?? 0} entries as checked?`}
        action={asking?.length === 1 ? 'OK it' : `OK all ${asking?.length ?? 0}`}
        onClose={() => setAsking(null)}
        onConfirm={() => ok(asking ?? [])}
        problem={(e) => {
          if (!(e instanceof ApiError && e.status === 422)) return errorMessage(e);
          list.retry();
          return 'Some of these entries changed or were removed since the list loaded. Close this and look at the list again.';
        }}
      >
        {asking?.length === 1
          ? `“${asking[0].title}” stays exactly as it is and loses its “Added by AI” badge. Only do this once you have opened it and it is right.`
          : 'They stay exactly as they are and lose their “Added by AI” badge. Only do this once you have opened them and they are right.'}
      </Confirm>
    </>
  );
}
