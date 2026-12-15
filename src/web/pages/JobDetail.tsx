import { useEffect, useState, type CSSProperties, type ReactNode } from 'react';
import { Link, useParams } from 'react-router';
import { APP_NAME } from '../../shared/brand';
import { api, errorMessage } from '../api';
import { AiBadge } from '../components/Badge';
import { EmptyState } from '../components/EmptyState';
import { HistoryButton } from '../components/History';
import { Icon } from '../components/Icon';
import { Notice } from '../components/Notice';
import { useToast } from '../components/Toast';
import { longDate } from '../dates';
import { Problem, unconfirmed, useBusy, useLoad, useTitle } from '../hooks';
import { METHOD_LABELS } from '../labels';
import { formatCents } from '../money';
import { PROVINCE_NAMES } from '../provinces';
import { formatDecimal, type Contact, type Doc, type Expense, type Job, type Payment, type Trip } from '../types';
import { DocRows, ExpenseRows } from './ClientDetail';
import { JobForm, JobStatusBadge } from './Jobs';

// One job: its quotes, invoices, payments, expenses and trips, and its profit so far.
export function JobDetail() {
  const { id = '' } = useParams();
  const toast = useToast();
  const job = useLoad<Job>(`/api/jobs/${encodeURIComponent(id)}`);
  const clients = useLoad<Contact[]>('/api/contacts?type=client');
  const [editing, setEditing] = useState(false);
  const j = job.data && job.data.id === id ? job.data : null;
  useTitle(j?.name ?? 'Job', APP_NAME);

  if (job.error) return <Problem text={job.error} retry={job.retry} />;
  if (!j) return <div className="sp-skeleton" />;
  const client = clients.data?.find((c) => c.id === j.clientId);

  return (
    <>
      <Link to="/jobs" className="link back">
        <Icon name="arrow-left" />
        Jobs
      </Link>
      <div className="intro">
        <div>
          <h1>{j.name}</h1>
          <JobStatusBadge status={j.status} />
        </div>
        <div className="actions wrap-actions">
          <HistoryButton entity="job" id={j.id} />
          <button type="button" className="sp-button sp-secondary" onClick={() => setEditing(true)}>
            <Icon name="pencil" />
            Edit
          </button>
        </div>
      </div>
      <section className="card" aria-label="Job details">
        <dl className="facts" style={{ margin: 0 }}>
          <div>
            <dt>Client</dt>
            <dd>{client ? <Link to={`/clients/${client.id}`}>{client.name}</Link> : '—'}</dd>
          </div>
          <div>
            <dt>Province of the work</dt>
            <dd>{PROVINCE_NAMES[j.province as keyof typeof PROVINCE_NAMES] ?? j.province}</dd>
          </div>
          {j.address && (
            <div>
              <dt>Address</dt>
              <dd>{j.address}</dd>
            </div>
          )}
          <div>
            <dt>Profit so far (before tax)</dt>
            <dd className="sp-num">{formatCents(j.profitCents)}</dd>
          </div>
          {(j.taxCollectedCents ?? 0) > 0 && (
            <div>
              <dt>GST/HST collected (not profit)</dt>
              <dd className="sp-num">{formatCents(j.taxCollectedCents!)}</dd>
            </div>
          )}
        </dl>
      </section>
      <JobRecords
        id={j.id}
        status={j.status}
        onDone={async () => {
          await api(`/api/jobs/${j.id}`, { method: 'PATCH', body: { status: 'done' } });
          toast('Job marked done.');
          job.retry();
        }}
      />
      <JobForm
        open={editing}
        job={j}
        onClose={() => setEditing(false)}
        onSaved={() => {
          toast('Job saved.');
          job.retry();
        }}
      />
    </>
  );
}

function JobRecords({ id, status, onDone }: { id: string; status: Job['status']; onDone: () => Promise<void> }) {
  const q = `jobId=${encodeURIComponent(id)}`;
  const docs = useLoad<Doc[]>(`/api/documents?${q}`);
  const expenses = useLoad<Expense[]>(`/api/expenses?${q}`);
  const trips = useLoad<Trip[]>(`/api/trips?${q}`);
  const [closing, runClose] = useBusy();
  const [doneProblem, setDoneProblem] = useState('');
  const markDone = () =>
    runClose(async () => {
      setDoneProblem('');
      try {
        await onDone();
      } catch (e) {
        setDoneProblem(errorMessage(e));
      }
    });
  const loads = [docs, expenses, trips];
  const failed = loads.find((l) => l.error);
  if (failed) return <Problem text={failed.error} retry={failed.retry} />;
  if (!docs.data || !expenses.data || !trips.data) return <div className="sp-skeleton panel" />;

  const quotes = docs.data.filter((d) => d.kind === 'quote');
  const invoices = docs.data.filter((d) => d.kind === 'invoice');
  // Only the kinds of record the job has are shown, so a new job is one short card.
  if (docs.data.length + expenses.data.length + trips.data.length === 0) {
    return (
      <section className="card panel">
        <EmptyState>Nothing on this job yet. Choose it when you make a quote or invoice, snap a receipt or log a trip.</EmptyState>
      </section>
    );
  }
  const section = (title: string, key: string, body: ReactNode) => (
    <section className="card" aria-labelledby={`job-${key}`}>
      <h2 id={`job-${key}`} className="card-title">
        {title}
      </h2>
      {body}
    </section>
  );
  // Every invoice paid (voided ones aside): suggest closing the job.
  const live = invoices.filter((d) => d.status !== 'void');
  const allPaid = status !== 'done' && live.length > 0 && live.every((d) => d.status === 'paid');
  return (
    <div className="sp-stack panel" style={{ '--gap': '20px' } as CSSProperties}>
      {allPaid && (
        <Notice tone="positive">
          Every invoice on this job is paid.{' '}
          <button type="button" className="sp-button sp-secondary sp-sm" onClick={markDone} disabled={closing} aria-busy={closing}>
            Mark the job done
          </button>
        </Notice>
      )}
      {doneProblem && (
        <Notice tone="negative" alert>
          {doneProblem}
        </Notice>
      )}
      {quotes.length > 0 && section('Quotes', 'quotes', <DocRows docs={quotes} />)}
      {invoices.length > 0 && section('Invoices', 'invoices', <DocRows docs={invoices} />)}
      {invoices.length > 0 && section('Payments', 'payments', <JobPayments invoices={invoices} />)}
      {expenses.data.length > 0 && section('Expenses', 'expenses', <ExpenseRows expenses={expenses.data} />)}
      {trips.data.length > 0 &&
        section(
          'Trips',
          'trips',
          <div className="entries">
            {trips.data.map((t) => (
              <Link key={t.id} to="/expenses?tab=trips" className="entry">
                <div className="who">
                  <div>
                    {t.note || 'Trip'}
                    <small>{longDate(t.tripDate)}</small>
                    {unconfirmed(t) && <AiBadge />}
                  </div>
                </div>
                <div className="muted hide" />
                <div className="muted hide" />
                <div className="right">{formatDecimal(t.kmTenths, 1)} km</div>
              </Link>
            ))}
          </div>,
        )}
    </div>
  );
}

// Payments live on each invoice, so they are read from the invoices that have any.
function JobPayments({ invoices }: { invoices: Doc[] }) {
  const ids = invoices.filter((d) => d.paidCents > 0).map((d) => d.id);
  const key = ids.join(',');
  const [rows, setRows] = useState<(Payment & { number: string })[] | null>(null);
  const [error, setError] = useState('');
  const [tick, setTick] = useState(0);
  useEffect(() => {
    let gone = false;
    setError('');
    Promise.all(key ? key.split(',').map((id) => api<Doc>(`/api/documents/${id}`)) : [])
      .then((docs) => {
        if (gone) return;
        const all = docs.flatMap((d) => (d.payments ?? []).map((p) => ({ ...p, number: d.number })));
        setRows(all.sort((a, b) => b.paidDate.localeCompare(a.paidDate)));
      })
      .catch((e) => !gone && setError(errorMessage(e)));
    return () => {
      gone = true;
    };
  }, [key, tick]);

  if (error) return <Problem text={error} retry={() => setTick((t) => t + 1)} />;
  if (!rows) return <div className="sp-skeleton" />;
  if (rows.length === 0) return <EmptyState>No payments on this job’s invoices yet.</EmptyState>;
  return (
    <div className="entries">
      {rows.map((p) => (
        <Link key={p.id} to={`/invoices/${p.documentId}`} className="entry">
          <div className="who">
            <div>
              {p.number}
              <small>
                {longDate(p.paidDate)} · {METHOD_LABELS[p.method] ?? p.method}
              </small>
              {unconfirmed(p) && <AiBadge />}
            </div>
          </div>
          <div className="muted hide">{p.fromDeposit ? 'From a deposit' : ''}</div>
          <div className="muted hide" />
          <div className="right in">{formatCents(p.amountCents)}</div>
        </Link>
      ))}
    </div>
  );
}
