import { useState, type CSSProperties } from 'react';
import { useNavigate, useParams, useSearchParams } from 'react-router';
import { APP_NAME } from '../../shared/brand';
import { api, errorMessage } from '../api';
import { todayFor, useCompany } from '../company';
import { AiBadge } from '../components/Badge';
import { EmptyState } from '../components/EmptyState';
import { Icon } from '../components/Icon';
import { Notice } from '../components/Notice';
import { Tile } from '../components/Tile';
import { useToast } from '../components/Toast';
import { longDate, monthLabel } from '../dates';
import { Problem, unconfirmed, useBusy, useLoad, useTitle } from '../hooks';
import { CATEGORY_LABELS } from '../labels';
import { formatCents } from '../money';
import { formatDecimal, type Expense, type Job, type Trip } from '../types';
import { ExpenseForm, FLAG_TEXT } from './ExpenseForm';
import { Tabs } from './Invoices';
import { TripForm } from './TripForm';

type Tab = 'expenses' | 'trips';
const TABS: [Tab, string][] = [
  ['expenses', 'Expenses'],
  ['trips', 'Trips'],
];

interface TripSummary {
  year: number;
  kmTenths: number;
  valueCents: number;
  rateYear: number;
  firstCents: number;
  afterCents: number;
}

/** "2026-02" -> "2026-02-28". Integer calendar arithmetic in UTC; no time zone involved. */
const lastDay = (ym: string) =>
  `${ym}-${String(new Date(Date.UTC(Number(ym.slice(0, 4)), Number(ym.slice(5, 7)), 0)).getUTCDate()).padStart(2, '0')}`;

// Receipts and trips. "Snap receipt" opens ExpenseForm; /expenses/:id opens one expense.
export function Expenses() {
  const [params, setParams] = useSearchParams();
  const tab: Tab = params.get('tab') === 'trips' ? 'trips' : 'expenses';
  useTitle(tab === 'trips' ? 'Trips' : 'Expenses', APP_NAME);
  return (
    <>
      <div className="intro">
        <div>
          <h1>Expenses</h1>
          <p className="muted">Receipts and work trips.</p>
        </div>
      </div>
      <Tabs tabs={TABS} value={tab} label="Show" onChange={(t) => setParams(t === 'expenses' ? {} : { tab: t }, { replace: true })} />
      <div id={`panel-${tab}`} role="tabpanel" aria-labelledby={`tab-${tab}`} className="panel">
        {tab === 'trips' ? <Trips /> : <ExpenseList />}
      </div>
    </>
  );
}

function ExpenseList() {
  const company = useCompany();
  const toast = useToast();
  const navigate = useNavigate();
  const { id } = useParams();
  const [month, setMonth] = useState(todayFor(company).slice(0, 7));
  const [category, setCategory] = useState('');
  // ?new=1 (from the Overview's Get started list) opens Snap receipt straight away.
  const [params, setParams] = useSearchParams();
  const [adding, setAdding] = useState(params.get('new') === '1');
  // Closing drops ?new=1, so a refresh or Back does not open Snap receipt again.
  const closeAdding = () => {
    setAdding(false);
    if (params.has('new')) {
      const next = new URLSearchParams(params);
      next.delete('new');
      setParams(next, { replace: true });
    }
  };
  const [removed, setRemoved] = useState<Expense | null>(null);
  const [problem, setProblem] = useState('');
  const valid = /^\d{4}-\d{2}$/.test(month);
  const list = useLoad<Expense[]>(
    valid ? `/api/expenses?from=${month}-01&to=${lastDay(month)}${category ? `&category=${category}` : ''}` : null,
  );
  const opened = useLoad<Expense>(id ? `/api/expenses/${encodeURIComponent(id)}` : null);
  const jobs = useLoad<Job[]>('/api/jobs');
  const jobName = (jid: string | null) => jobs.data?.find((j) => j.id === jid)?.name;

  const rows = list.data ?? [];
  // A display sum of the rows on screen; every amount is the server's integer cents.
  const totalCents = rows.reduce((s, e) => s + e.totalCents, 0);
  const taxCents = rows.reduce((s, e) => s + e.taxPaidCents, 0);

  const onSaved = () => {
    toast('Expense saved.');
    list.retry();
    opened.retry();
  };
  const onRemoved = (e: Expense) => {
    setRemoved(e);
    list.retry();
  };
  const [restoring, runRestore] = useBusy();
  const restore = (e: Expense) =>
    runRestore(async () => {
      setProblem('');
      try {
        await api(`/api/expenses/${e.id}/restore`, { method: 'POST', body: {} });
        setRemoved(null);
        toast('Expense restored.');
        list.retry();
      } catch (err) {
        setProblem(errorMessage(err));
      }
    });

  return (
    <div className="sp-stack" style={{ '--gap': '18px' } as CSSProperties}>
      <div className="filters filters-3">
        <div className="sp-field">
          <label htmlFor="exp-month">Month</label>
          <input id="exp-month" className="sp-input" type="month" value={month} onChange={(e) => setMonth(e.target.value)} />
        </div>
        <div className="sp-field">
          <label htmlFor="exp-cat">Category</label>
          <select id="exp-cat" className="sp-input" value={category} onChange={(e) => setCategory(e.target.value)}>
            <option value="">All categories</option>
            {Object.entries(CATEGORY_LABELS).map(([v, label]) => (
              <option key={v} value={v}>
                {label}
              </option>
            ))}
          </select>
        </div>
        <button type="button" className="sp-button" onClick={() => setAdding(true)}>
          <Icon name="receipt" />
          Snap receipt
        </button>
      </div>
      {problem && <Notice tone="negative">{problem}</Notice>}
      {removed && (
        <Notice tone="info">
          The {formatCents(removed.totalCents)} expense was removed.{' '}
          <button type="button" className="sp-button sp-secondary sp-sm" onClick={() => restore(removed)} disabled={restoring} aria-busy={restoring}>
            Restore it
          </button>
        </Notice>
      )}
      {list.error ? (
        <Problem text={list.error} retry={list.retry} />
      ) : !list.data ? (
        <div className="sp-skeleton" />
      ) : (
        <section className="card" aria-labelledby="exp-title">
          <div className="sum">
            <h2 id="exp-title" className="card-title">
              {valid ? monthLabel(month) : 'Expenses'}
              {category ? ` · ${CATEGORY_LABELS[category]}` : ''}
            </h2>
            <span>
              <b>{formatCents(totalCents)}</b> <span className="muted">total</span>
            </span>
            <span className="muted">{formatCents(taxCents)} GST/HST paid</span>
          </div>
          {rows.length === 0 ? (
            <EmptyState>No expenses this month. Snap a receipt to add one.</EmptyState>
          ) : (
            <div className="entries">
              {rows.map((e) => {
                const title = e.sellerName || CATEGORY_LABELS[e.category] || 'Expense';
                return (
                  <button
                    key={e.id}
                    type="button"
                    className="entry"
                    aria-label={`${title}, ${longDate(e.expenseDate)}, ${formatCents(e.totalCents)}${e.flags.length ? ', needs attention' : ''}${unconfirmed(e) ? ', added by AI' : ''}`}
                    onClick={() => navigate(`/expenses/${e.id}`)}
                  >
                    <div className="who">
                      <Tile name={title} />
                      <div>
                        {title}
                        <small>
                          {longDate(e.expenseDate)}
                          {jobName(e.jobId) ? ` · ${jobName(e.jobId)}` : ''}
                        </small>
                        {unconfirmed(e) && <AiBadge />}
                        {e.flags.length > 0 && (
                          <span className="flags">
                            {e.flags.map((f) => (
                              <span key={f}>
                                <Icon name="triangle-alert" />
                                {FLAG_TEXT[f]}
                              </span>
                            ))}
                          </span>
                        )}
                      </div>
                    </div>
                    <div className="muted hide">{CATEGORY_LABELS[e.category] ?? e.category}</div>
                    <div className="muted hide">
                      {e.hasReceipt ? (
                        <>
                          <Icon name="paperclip" /> Receipt
                        </>
                      ) : (
                        'No photo'
                      )}
                    </div>
                    <div className="right">{formatCents(e.totalCents)}</div>
                  </button>
                );
              })}
            </div>
          )}
        </section>
      )}
      <ExpenseForm open={adding} onClose={closeAdding} onSaved={onSaved} />
      <ExpenseForm
        key={opened.data?.id}
        open={!!id && !!opened.data && opened.data.id === id}
        expense={opened.data ?? undefined}
        onClose={() => navigate('/expenses', { replace: true })}
        onSaved={onSaved}
        onRemoved={onRemoved}
      />
      {id && opened.error && <Problem text={opened.error} retry={opened.retry} />}
    </div>
  );
}

function Trips() {
  const company = useCompany();
  const toast = useToast();
  const thisYear = Number(todayFor(company).slice(0, 4));
  const [year, setYear] = useState(thisYear);
  const [open, setOpen] = useState<Trip | 'new' | null>(null);
  const [removed, setRemoved] = useState<Trip | null>(null);
  const [problem, setProblem] = useState('');
  const summary = useLoad<TripSummary>(`/api/trips/summary?year=${year}`);
  const trips = useLoad<Trip[]>(`/api/trips?from=${year}-01-01&to=${year}-12-31`);
  const jobs = useLoad<Job[]>('/api/jobs');
  const jobName = (jid: string | null) => jobs.data?.find((j) => j.id === jid)?.name;
  const reload = () => {
    summary.retry();
    trips.retry();
  };
  const [restoring, runRestore] = useBusy();
  const restore = (t: Trip) =>
    runRestore(async () => {
      setProblem('');
      try {
        await api(`/api/trips/${t.id}/restore`, { method: 'POST', body: {} });
        setRemoved(null);
        toast('Trip restored.');
        reload();
      } catch (err) {
        setProblem(errorMessage(err));
      }
    });
  const s = summary.data;

  return (
    <div className="sp-stack" style={{ '--gap': '18px' } as CSSProperties}>
      <div className="filters filters-3">
        <div className="sp-field">
          <label htmlFor="trip-year">Year</label>
          <select id="trip-year" className="sp-input" value={year} onChange={(e) => setYear(Number(e.target.value))}>
            {[thisYear, thisYear - 1, thisYear - 2].map((y) => (
              <option key={y} value={y}>
                {y}
              </option>
            ))}
          </select>
        </div>
        <span />
        <button type="button" className="sp-button" onClick={() => setOpen('new')}>
          <Icon name="plus" />
          Log trip
        </button>
      </div>
      {problem && <Notice tone="negative">{problem}</Notice>}
      {removed && (
        <Notice tone="info">
          The {formatDecimal(removed.kmTenths, 1)} km trip was removed.{' '}
          <button type="button" className="sp-button sp-secondary sp-sm" onClick={() => restore(removed)} disabled={restoring} aria-busy={restoring}>
            Restore it
          </button>
        </Notice>
      )}
      <section className="card" aria-labelledby="trips-title">
        <div className="sum">
          <h2 id="trips-title" className="card-title">
            Trips in {year}
          </h2>
          {s && (
            <>
              <span>
                <b>{formatDecimal(s.kmTenths, 1)} km</b>
              </span>
              <span>
                <b>{formatCents(s.valueCents)}</b> <span className="muted">at CRA per-km rates</span>
              </span>
            </>
          )}
        </div>
        {s && (
          <p className="muted small" style={{ marginTop: 6 }}>
            {s.firstCents}¢ a km for the first 5,000 km, then {s.afterCents}¢
            {s.rateYear !== s.year ? ` (the ${s.rateYear} rates; ${s.year} rates are not out yet)` : ''}.
          </p>
        )}
        {summary.error && <Problem text={summary.error} retry={summary.retry} />}
        {trips.error ? (
          <Problem text={trips.error} retry={trips.retry} />
        ) : !trips.data ? (
          <div className="sp-skeleton" style={{ marginTop: 16 }} />
        ) : trips.data.length === 0 ? (
          <EmptyState>No trips logged in {year}.</EmptyState>
        ) : (
          <div className="entries">
            {trips.data.map((t) => (
              <button
                key={t.id}
                type="button"
                className="entry"
                aria-label={`${t.note || jobName(t.jobId) || 'Trip'}, ${longDate(t.tripDate)}, ${formatDecimal(t.kmTenths, 1)} km${unconfirmed(t) ? ', added by AI' : ''}`}
                onClick={() => setOpen(t)}
              >
                <div className="who">
                  <div>
                    {t.note || jobName(t.jobId) || 'Trip'}
                    <small>
                      {longDate(t.tripDate)}
                      {t.note && jobName(t.jobId) ? ` · ${jobName(t.jobId)}` : ''}
                    </small>
                    {unconfirmed(t) && <AiBadge />}
                  </div>
                </div>
                <div className="muted hide" />
                <div className="muted hide" />
                <div className="right">{formatDecimal(t.kmTenths, 1)} km</div>
              </button>
            ))}
          </div>
        )}
      </section>
      <TripForm
        key={open === 'new' ? 'new' : open?.id}
        open={open !== null}
        trip={open && open !== 'new' ? open : undefined}
        onClose={() => setOpen(null)}
        onSaved={() => {
          toast('Trip saved.');
          reload();
        }}
        onRemoved={(t) => {
          setRemoved(t);
          reload();
        }}
      />
    </div>
  );
}
