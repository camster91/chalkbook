import { useEffect, useId, useState } from 'react';
import { Link } from 'react-router';
import { api, errorMessage } from '../api';
import { formatCents } from '../money';
import { Dialog } from './Dialog';
import { Notice } from './Notice';
import { Tile } from './Tile';

interface Result {
  kind: 'client' | 'invoice' | 'quote' | 'expense' | 'job';
  id: string;
  title: string;
  subtitle: string;
  amountCents?: number;
}

const KIND: Record<Result['kind'], [label: string, path: string]> = {
  client: ['Client', '/clients/'],
  invoice: ['Invoice', '/invoices/'],
  quote: ['Quote', '/invoices/'],
  job: ['Job', '/jobs/'],
  expense: ['Expense', '/expenses/'],
};

const DEBOUNCE_MS = 200;
const MIN = 2;

// Search everything: clients, invoices and quotes by number, jobs, expenses by seller.
export function SearchDialog({ open, onClose }: { open: boolean; onClose: () => void }) {
  const [q, setQ] = useState('');
  const [results, setResults] = useState<Result[] | null>(null);
  const [problem, setProblem] = useState('');
  const inputId = useId();

  useEffect(() => {
    if (!open) {
      setQ('');
      setResults(null);
      setProblem('');
    }
  }, [open]);

  useEffect(() => {
    const text = q.trim();
    if (text.length < MIN) {
      setResults(null);
      return;
    }
    let stale = false;
    const t = setTimeout(() => {
      api<Result[]>(`/api/search?q=${encodeURIComponent(text.slice(0, 60))}`)
        .then((r) => {
          if (!stale) {
            setResults(r);
            setProblem('');
          }
        })
        .catch((e) => !stale && setProblem(errorMessage(e)));
    }, DEBOUNCE_MS);
    return () => {
      stale = true;
      clearTimeout(t);
    };
  }, [q]);

  return (
    <Dialog open={open} title="Search" onClose={onClose} wide>
      <div className="sp-field">
        <label htmlFor={inputId}>Client, invoice number, job or expense</label>
        <input
          id={inputId}
          className="sp-input"
          type="search"
          data-autofocus
          autoComplete="off"
          maxLength={60}
          value={q}
          onChange={(e) => setQ(e.target.value)}
          onKeyDown={(e) => {
            // A search field swallows the first Escape to clear itself; here one Escape closes.
            if (e.key === 'Escape') {
              e.preventDefault();
              onClose();
            }
          }}
        />
      </div>
      <div className="results" aria-live="polite">
        {problem && <Notice tone="negative">{problem}</Notice>}
        {!problem && q.trim().length > 0 && q.trim().length < MIN && <p className="sp-muted">Type at least two letters.</p>}
        {!problem && results?.length === 0 && <p className="sp-muted">No matches</p>}
        {!problem &&
          results?.map((r) => (
            <Link key={`${r.kind}-${r.id}`} to={KIND[r.kind][1] + r.id} className="entry" onClick={onClose}>
              <Tile name={r.title} />
              <div>
                {r.title}
                <small>
                  {KIND[r.kind][0]}
                  {r.subtitle ? ` · ${r.subtitle}` : ''}
                </small>
              </div>
              {r.amountCents !== undefined && <div className="right">{formatCents(r.amountCents)}</div>}
            </Link>
          ))}
      </div>
    </Dialog>
  );
}
