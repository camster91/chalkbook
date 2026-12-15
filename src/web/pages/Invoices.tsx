import { useEffect, useMemo, useState, type KeyboardEvent } from 'react';
import { Link, useNavigate, useSearchParams } from 'react-router';
import { APP_NAME } from '../../shared/brand';
import { AiBadge, StatusBadge } from '../components/Badge';
import { EmptyState } from '../components/EmptyState';
import { Icon } from '../components/Icon';
import { shortDate } from '../dates';
import { Problem, unconfirmed, useLoad, useTitle } from '../hooks';
import { formatCents } from '../money';
import type { Doc } from '../types';
import { Deposits } from './Deposits';
import { DocumentEditor } from './DocumentEditor';

type Tab = 'invoices' | 'quotes' | 'deposits';
const TABS: [Tab, string][] = [
  ['invoices', 'Invoices'],
  ['quotes', 'Quotes'],
  ['deposits', 'Deposits'],
];
const STATUSES: Record<'invoices' | 'quotes', string[]> = {
  invoices: ['Draft', 'Pending', 'Overdue', 'Paid', 'Void'],
  quotes: ['Draft', 'Sent', 'Accepted', 'Declined'],
};
type SortKey = 'client' | 'due' | 'amount';
type Sort = { key: SortKey; dir: 'asc' | 'desc' } | null;

/** The search box waits until typing pauses before asking the server. */
function useDebounced(value: string, ms = 250) {
  const [v, setV] = useState(value);
  useEffect(() => {
    const t = setTimeout(() => setV(value), ms);
    return () => clearTimeout(t);
  }, [value, ms]);
  return v;
}

// Tabs with arrow-key movement between them (the design system's sp-tabs).
export function Tabs<T extends string>({ tabs, value, onChange, label }: { tabs: [T, string][]; value: T; onChange: (t: T) => void; label: string }) {
  const move = (e: KeyboardEvent) => {
    const i = tabs.findIndex(([t]) => t === value);
    const next = e.key === 'ArrowRight' ? i + 1 : e.key === 'ArrowLeft' ? i - 1 : null;
    if (next === null) return;
    const [t] = tabs[(next + tabs.length) % tabs.length];
    onChange(t);
    requestAnimationFrame(() => document.getElementById(`tab-${t}`)?.focus());
  };
  return (
    <div className="sp-tabs" role="tablist" aria-label={label} onKeyDown={move}>
      {tabs.map(([t, text]) => (
        <button
          key={t}
          id={`tab-${t}`}
          type="button"
          role="tab"
          className="sp-tab"
          aria-selected={t === value}
          aria-controls={`panel-${t}`}
          tabIndex={t === value ? 0 : -1}
          onClick={() => onChange(t)}
        >
          {text}
        </button>
      ))}
    </div>
  );
}

// The invoice register: tabs, search, independent status chips and server-side sorting.
export function Invoices({ compose }: { compose?: boolean }) {
  const [params, setParams] = useSearchParams();
  const navigate = useNavigate();
  const tab: Tab = params.get('tab') === 'quotes' ? 'quotes' : params.get('tab') === 'deposits' ? 'deposits' : 'invoices';
  const [editor, setEditor] = useState<'invoice' | 'quote' | null>(compose ? (params.get('kind') === 'quote' ? 'quote' : 'invoice') : null);
  useTitle(TABS.find(([t]) => t === tab)![1], APP_NAME);

  const closeEditor = () => {
    setEditor(null);
    if (compose) navigate(editor === 'quote' ? '/invoices?tab=quotes' : '/invoices', { replace: true });
  };

  return (
    <>
      <div className="intro">
        <div>
          <h1>Invoices</h1>
          <p className="muted">Quotes, invoices and deposits from your clients.</p>
        </div>
        <div className="actions">
          <button type="button" className={`sp-button${tab === 'quotes' ? '' : ' sp-secondary'}`} onClick={() => setEditor('quote')}>
            <Icon name="plus" />
            New quote
          </button>
          <button type="button" className={`sp-button${tab === 'quotes' ? ' sp-secondary' : ''}`} onClick={() => setEditor('invoice')}>
            <Icon name="plus" />
            New invoice
          </button>
        </div>
      </div>
      <Tabs tabs={TABS} value={tab} label="Show" onChange={(t) => setParams(t === 'invoices' ? {} : { tab: t }, { replace: true })} />
      <div id={`panel-${tab}`} role="tabpanel" aria-labelledby={`tab-${tab}`} className="panel">
        {tab === 'deposits' ? <Deposits /> : <Register key={tab} tab={tab} onNew={() => setEditor(tab === 'quotes' ? 'quote' : 'invoice')} />}
      </div>
      <DocumentEditor open={editor !== null} kind={editor ?? 'invoice'} onClose={closeEditor} />
    </>
  );
}

function SortHead({ k, label, num, sort, onSort }: { k: SortKey; label: string; num?: boolean; sort: Sort; onSort: (k: SortKey) => void }) {
  const on = sort?.key === k;
  return (
    <th scope="col" aria-sort={on ? (sort.dir === 'asc' ? 'ascending' : 'descending') : undefined} className={num ? 'sp-num' : undefined}>
      <button type="button" onClick={() => onSort(k)}>
        {label}
        {!on && <Icon name="chevrons-up-down" size={14} />}
      </button>
    </th>
  );
}

function Register({ tab, onNew }: { tab: 'invoices' | 'quotes'; onNew: () => void }) {
  const [text, setText] = useState('');
  const q = useDebounced(text.trim());
  const [chips, setChips] = useState<Set<string>>(new Set());
  const [sort, setSort] = useState<Sort>(null);
  const kind = tab === 'quotes' ? 'quote' : 'invoice';
  const word = tab === 'quotes' ? 'quote' : 'invoice';

  const path = useMemo(() => {
    const p = new URLSearchParams({ kind });
    if (q) p.set('q', q.slice(0, 200));
    if (sort) {
      p.set('sort', sort.key);
      p.set('dir', sort.dir);
    }
    return `/api/documents?${p}`;
  }, [kind, q, sort]);
  const docs = useLoad<Doc[]>(path);

  // Status comes from the server (displayStatus); chips only choose which rows to show.
  const rows = (docs.data ?? []).filter((d) => chips.size === 0 || chips.has(d.displayStatus));
  const filtered = q !== '' || chips.size > 0;

  const toggle = (s: string) =>
    setChips((c) => {
      const next = new Set(c);
      if (next.has(s)) next.delete(s);
      else next.add(s);
      return next;
    });
  const sortBy = (key: SortKey) => setSort((s) => (s?.key === key ? { key, dir: s.dir === 'asc' ? 'desc' : 'asc' } : { key, dir: 'asc' }));
  const clear = () => {
    setText('');
    setChips(new Set());
  };

  return (
    <div className="sp-stack register">
      <div className="filters">
        <div className="sp-field">
          <label htmlFor={`search-${tab}`}>Search {tab}</label>
          <span className="sp-control">
            <Icon name="search" />
            <input id={`search-${tab}`} type="search" placeholder="Client, number or notes" maxLength={200} value={text} onChange={(e) => setText(e.target.value)} />
          </span>
        </div>
        <div role="group" aria-label="Status" className="sp-row chips">
          {STATUSES[tab].map((s) => (
            <button key={s} type="button" className="sp-chip" aria-pressed={chips.has(s)} onClick={() => toggle(s)}>
              {s}
            </button>
          ))}
        </div>
      </div>

      {docs.error ? (
        <Problem text={docs.error} retry={docs.retry} />
      ) : !docs.data ? (
        <div className="skel">
          <div className="sp-skeleton" />
          <div className="sp-skeleton" />
        </div>
      ) : docs.data.length === 0 && !q ? (
        <EmptyState action={<button type="button" className="sp-button" onClick={onNew}>New {word}</button>}>
          No {tab} yet.
        </EmptyState>
      ) : (
        <>
          <div className="sp-scroll" role="region" aria-label={tab === 'quotes' ? 'Quotes' : 'Invoices'} tabIndex={0}>
            <table className="sp-table">
              <thead>
                <tr>
                  <th scope="col">{tab === 'quotes' ? 'Quote' : 'Invoice'}</th>
                  <SortHead k="client" label="Client" sort={sort} onSort={sortBy} />
                  <SortHead k="due" label={tab === 'quotes' ? 'Valid until' : 'Due'} sort={sort} onSort={sortBy} />
                  <th scope="col">Status</th>
                  <SortHead k="amount" label="Amount" num sort={sort} onSort={sortBy} />
                </tr>
              </thead>
              <tbody>
                {rows.map((d) => (
                  <tr key={d.id}>
                    <td>
                      <Link to={`/invoices/${d.id}`} className="row-link">
                        {d.number}
                      </Link>
                    </td>
                    <td>
                      <b>{d.clientName}</b>
                      {unconfirmed(d) && (
                        <>
                          {' '}
                          <AiBadge />
                        </>
                      )}
                    </td>
                    <td>{d.dueDate ? shortDate(d.dueDate) + ', ' + d.dueDate.slice(0, 4) : '—'}</td>
                    <td>
                      <StatusBadge status={d.displayStatus} />
                    </td>
                    <td className="sp-num">{formatCents(d.totalCents)}</td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
          <div className="sp-row">
            <p className="sp-muted" role="status">
              {rows.length === 1 ? `1 ${word}` : `${rows.length} ${word}s`}
              {rows.length === 0 && filtered ? ' match. Clear the search and filters to see them all.' : ''}
            </p>
            {filtered && (
              <button type="button" className="sp-button sp-ghost sp-sm sp-push" onClick={clear}>
                Clear filters
              </button>
            )}
          </div>
        </>
      )}
    </div>
  );
}
