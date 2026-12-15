import { useEffect, useId, useState } from 'react';
import { Link, useNavigate } from 'react-router';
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
  // The highlighted result: Enter opens it, the arrow keys move it. New results start at the top.
  const [active, setActive] = useState(0);
  const inputId = useId();
  const navigate = useNavigate();
  useEffect(() => setActive(0), [results]);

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
              return;
            }
            const count = problem ? 0 : (results?.length ?? 0);
            if (count === 0) return;
            if (e.key === 'ArrowDown' || e.key === 'ArrowUp') {
              e.preventDefault();
              setActive((i) => (i + (e.key === 'ArrowDown' ? 1 : count - 1)) % count);
            } else if (e.key === 'Enter') {
              e.preventDefault();
              const r = results![Math.min(active, count - 1)];
              onClose();
              navigate(KIND[r.kind][1] + r.id);
            }
          }}
          aria-activedescendant={results?.length && !problem ? `${inputId}-r${active}` : undefined}
        />
      </div>
      <div className="results" aria-live="polite">
        {problem && <Notice tone="negative">{problem}</Notice>}
        {!problem && q.trim().length > 0 && q.trim().length < MIN && <p className="sp-muted">Type at least two letters.</p>}
        {!problem && results?.length === 0 && <p className="sp-muted">No matches</p>}
        {!problem &&
          results?.map((r, i) => (
            <Link
              key={`${r.kind}-${r.id}`}
              id={`${inputId}-r${i}`}
              to={KIND[r.kind][1] + r.id}
              className={i === active ? 'entry active' : 'entry'}
              aria-current={i === active ? 'true' : undefined}
              onClick={onClose}
              onMouseEnter={() => setActive(i)}
            >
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
