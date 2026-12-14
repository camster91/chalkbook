import { useCallback, useEffect, useState } from 'react';
import { Link } from 'react-router';
import { APP_NAME } from '../../shared/brand';
import { api, errorMessage } from '../api';
import { AiBadge, StatusBadge } from '../components/Badge';
import { BarChart, type MonthTotals } from '../components/BarChart';
import { EmptyState } from '../components/EmptyState';
import { Icon } from '../components/Icon';
import { Notice } from '../components/Notice';
import { Sparkline } from '../components/Sparkline';
import { Tile } from '../components/Tile';
import { longDate, shortDate } from '../dates';
import { CATEGORY_LABELS, METHOD_LABELS } from '../labels';
import { formatCents } from '../money';

// ---- API shapes (see src/worker/services/overview.ts, documents.ts, payments.ts, expenses.ts) ----

interface OverviewData {
  owedToYouCents: number;
  overdueCents: number;
  depositsHeldCents: number;
  income: { cents: number; prevCents: number };
  expenses: { cents: number; prevCents: number };
  hstSetAsideCents: number;
  unconfirmedCount: number;
  smallSupplier?: {
    thisQuarterCents: number;
    lastFourQuartersCents: number;
    status: 'under' | 'near' | 'over_quarter' | 'over_four_quarters';
    chargeFrom: string | null;
    registerBy: string | null;
  };
}

interface Invoice {
  id: string;
  number: string;
  displayStatus: string;
  clientName: string;
  dueDate: string | null;
  balanceCents: number;
  enteredBy: 'user' | 'ai';
  confirmedAt: string | null;
}

interface Payment {
  id: string;
  documentId: string;
  documentNumber: string;
  clientName: string;
  amountCents: number;
  paidDate: string;
  method: string;
  enteredBy: 'user' | 'ai';
  confirmedAt: string | null;
}

interface Expense {
  id: string;
  expenseDate: string;
  category: string;
  totalCents: number;
  sellerName: string | null;
  enteredBy: 'user' | 'ai';
  confirmedAt: string | null;
}

type Activity =
  | { kind: 'payment'; date: string; item: Payment }
  | { kind: 'expense'; date: string; item: Expense };

const RANGES = [
  ['1', 'This month'],
  ['3', 'Last 3 months'],
  ['6', 'Last 6 months'],
] as const;

const unconfirmed = (r: { enteredBy: string; confirmedAt: string | null }) => r.enteredBy === 'ai' && !r.confirmedAt;

function greeting(): [string, 'sun' | 'moon'] {
  const h = new Date().getHours();
  if (h < 12) return ['Good morning', 'sun'];
  if (h < 18) return ['Good afternoon', 'sun'];
  return ['Good evening', 'moon'];
}

/** The day a year ago, as YYYY-MM-DD, for limiting the expense list to recent rows. */
function yearAgo(): string {
  const d = new Date();
  d.setFullYear(d.getFullYear() - 1);
  return `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}-${String(d.getDate()).padStart(2, '0')}`;
}

// Loads one thing; keeps its error so a failed card can offer to try again.
function useLoad<T>(path: string | null) {
  const [data, setData] = useState<T | null>(null);
  const [error, setError] = useState('');
  const [tick, setTick] = useState(0);
  useEffect(() => {
    if (!path) return;
    let gone = false;
    setError('');
    api<T>(path)
      .then((d) => !gone && setData(d))
      .catch((e) => !gone && setError(errorMessage(e)));
    return () => {
      gone = true;
    };
  }, [path, tick]);
  const retry = useCallback(() => setTick((t) => t + 1), []);
  return { data, error, retry };
}

function Problem({ text, retry }: { text: string; retry: () => void }) {
  return (
    <Notice tone="negative">
      {text}{' '}
      <button type="button" className="sp-button sp-secondary sp-sm" onClick={retry} style={{ marginTop: 8 }}>
        Try again
      </button>
    </Notice>
  );
}

function Trend({ cents, prevCents, range }: { cents: number; prevCents: number; range: string }) {
  const prior = range === '1' ? 'last month' : `the ${range} months before`;
  if (prevCents === 0) return <div className="trend">Nothing in {prior}</div>;
  if (cents === prevCents) return <div className="trend">Same as {prior}</div>;
  // A display ratio only; no money is computed from it.
  const pct = (Math.abs(cents - prevCents) / prevCents) * 100;
  const up = cents > prevCents;
  return (
    <div className="trend">
      <Icon name={up ? 'trending-up' : 'trending-down'} />
      <b>
        <span className="sp-sr">{up ? 'Up ' : 'Down '}</span>
        {pct >= 1000 ? 'over 999' : pct.toFixed(1)}%
      </b>{' '}
      vs {prior}
    </div>
  );
}

function StatCard({
  title,
  cents,
  prevCents,
  range,
  kind,
  to,
  spark,
}: {
  title: string;
  cents: number | undefined;
  prevCents: number | undefined;
  range: string;
  kind: 'income' | 'expense';
  to: string;
  spark: number[];
}) {
  return (
    <section className={`card ${kind}`} aria-label={title}>
      <div className="stat-top">
        {title}
        <Link to={to} className="round" aria-label={`View ${title.toLowerCase()}`}>
          <Icon name="arrow-up-right" />
        </Link>
      </div>
      {cents === undefined || prevCents === undefined ? (
        <div className="skel">
          <div className="sp-skeleton" style={{ height: 30, width: '70%' }} />
          <div className="sp-skeleton" style={{ width: '50%' }} />
        </div>
      ) : (
        <>
          <div className="amount">{formatCents(cents)}</div>
          <Trend cents={cents} prevCents={prevCents} range={range} />
        </>
      )}
      <Sparkline values={spark} color={kind === 'income' ? 'var(--sp-chart-in)' : 'var(--sp-chart-out)'} />
    </section>
  );
}

function SmallSupplierNotice({ s }: { s: NonNullable<OverviewData['smallSupplier']> }) {
  if (s.status === 'under') return null;
  if (s.chargeFrom && s.registerBy) {
    return (
      <Notice tone="warning">
        Your sales passed $30,000 ({formatCents(s.status === 'over_quarter' ? s.thisQuarterCents : s.lastFourQuartersCents)}{' '}
        {s.status === 'over_quarter' ? 'this quarter' : 'in the last four quarters'}). You must charge GST/HST from{' '}
        {longDate(s.chargeFrom)} and register by {longDate(s.registerBy)}. <Link to="/settings">Add your GST/HST registration</Link>
      </Notice>
    );
  }
  return (
    <Notice tone="warning">
      Your sales in the last four quarters are {formatCents(s.lastFourQuartersCents)}. Once they pass $30,000 you must register
      for GST/HST.
    </Notice>
  );
}

export function Overview({ companyName }: { companyName: string }) {
  const [range, setRange] = useState('1');
  const [months, setMonths] = useState('6');
  const overview = useLoad<OverviewData>(`/api/overview?range=${range}`);
  const cashflow = useLoad<MonthTotals[]>('/api/cashflow?months=12');
  const overdue = useLoad<Invoice[]>('/api/documents?kind=invoice&displayStatus=Overdue&sort=due&dir=asc');
  const pending = useLoad<Invoice[]>('/api/documents?kind=invoice&displayStatus=Pending&sort=due&dir=asc');
  const payments = useLoad<Payment[]>('/api/payments?limit=5');
  const expenses = useLoad<Expense[]>(`/api/expenses?from=${yearAgo()}`);

  useEffect(() => {
    document.title = `Overview · ${APP_NAME}`;
  }, []);

  const [hello, glyph] = greeting();
  const o = overview.data;
  const flow = cashflow.data ?? [];
  const sparkIn = flow.slice(-6).map((m) => m.inCents);
  const sparkOut = flow.slice(-6).map((m) => m.outCents);
  const urgent = overdue.data && pending.data ? [...overdue.data, ...pending.data].slice(0, 3) : null;
  const activity: Activity[] | null =
    payments.data && expenses.data
      ? [
          ...payments.data.map((p): Activity => ({ kind: 'payment', date: p.paidDate, item: p })),
          ...expenses.data.slice(0, 5).map((e): Activity => ({ kind: 'expense', date: e.expenseDate, item: e })),
        ]
          .sort((a, b) => (a.date < b.date ? 1 : a.date > b.date ? -1 : 0))
          .slice(0, 5)
      : null;
  const unconfirmedN = o?.unconfirmedCount ?? 0;

  return (
    <>
      <div className="intro">
        <div>
          <h1>
            {hello} <Icon name={glyph} />
          </h1>
          <p className="muted">Here’s how {companyName || 'your business'} is doing today.</p>
        </div>
        <div className="actions">
          <label className="muted" htmlFor="overview-range">
            Period
          </label>
          <select id="overview-range" className="sp-input" value={range} onChange={(e) => setRange(e.target.value)}>
            {RANGES.map(([v, label]) => (
              <option key={v} value={v}>
                {label}
              </option>
            ))}
          </select>
          <Link to="/invoices/new" className="sp-button">
            <Icon name="plus" />
            New invoice
          </Link>
        </div>
      </div>

      {overview.error && (
        <div className="notices">
          <Problem text={overview.error} retry={overview.retry} />
        </div>
      )}
      {o && (unconfirmedN > 0 || (o.smallSupplier && o.smallSupplier.status !== 'under')) && (
        <div className="notices">
          {unconfirmedN > 0 && (
            <Notice tone="info">
              {unconfirmedN === 1 ? '1 entry added by AI needs your OK.' : `${unconfirmedN} entries added by AI need your OK.`}{' '}
              <Link to="/to-confirm">Check {unconfirmedN === 1 ? 'it' : 'them'} now</Link>
            </Notice>
          )}
          {o.smallSupplier && <SmallSupplierNotice s={o.smallSupplier} />}
        </div>
      )}

      <div className="stats">
        <section className="card hero sp-art" aria-label="Owed to you">
          <div className="label">
            Owed to you <span> · CAD</span>
          </div>
          {o ? (
            <>
              <div className="amount">{formatCents(o.owedToYouCents)}</div>
              {o.overdueCents > 0 && <p className="overdue">{formatCents(o.overdueCents)} of it is overdue</p>}
            </>
          ) : (
            <div className="amount" aria-label="Loading">
              …
            </div>
          )}
          <Link to="/invoices" className="sp-button pill">
            View invoices <Icon name="arrow-right" />
          </Link>
        </section>
        <StatCard title="Income" cents={o?.income.cents} prevCents={o?.income.prevCents} range={range} kind="income" to="/reports" spark={sparkIn} />
        <StatCard title="Expenses" cents={o?.expenses.cents} prevCents={o?.expenses.prevCents} range={range} kind="expense" to="/expenses" spark={sparkOut} />
      </div>
      {o && o.hstSetAsideCents > 0 && (
        <p className="setaside">
          <Icon name="info" />
          Set aside {formatCents(o.hstSetAsideCents)} for GST/HST this filing period.
        </p>
      )}

      <div className="grid">
        <section className="card" aria-labelledby="cashflow-title">
          <div className="card-head">
            <h2 id="cashflow-title">Cash flow</h2>
            <label className="muted sp-push" htmlFor="cashflow-months">
              Show
            </label>
            <select id="cashflow-months" className="sp-input" style={{ width: 'auto', fontSize: 13 }} value={months} onChange={(e) => setMonths(e.target.value)}>
              {['3', '6', '12'].map((n) => (
                <option key={n} value={n}>
                  Last {n} months
                </option>
              ))}
            </select>
          </div>
          {cashflow.error ? (
            <Problem text={cashflow.error} retry={cashflow.retry} />
          ) : cashflow.data ? (
            <BarChart key={months} months={flow.slice(-Number(months))} />
          ) : (
            <div className="sp-skeleton" style={{ height: 191, marginTop: 30 }} />
          )}
        </section>

        <section className="card" aria-labelledby="invoices-title">
          <div className="card-head">
            <h2 id="invoices-title">Invoices</h2>
            <Link to="/invoices" className="link">
              View all <Icon name="arrow-right" />
            </Link>
          </div>
          <div className="total">
            {o ? formatCents(o.owedToYouCents) : '…'} <span className="muted">outstanding</span>
          </div>
          {overdue.error || pending.error ? (
            <Problem
              text={overdue.error || pending.error}
              retry={() => {
                overdue.retry();
                pending.retry();
              }}
            />
          ) : urgent === null ? (
            <div className="skel">
              <div className="sp-skeleton" />
              <div className="sp-skeleton" />
            </div>
          ) : urgent.length === 0 ? (
            <EmptyState action={<Link to="/invoices/new" className="sp-button sp-secondary">New invoice</Link>}>
              No unpaid invoices.
            </EmptyState>
          ) : (
            urgent.map((inv) => (
              <Link key={inv.id} to={`/invoices/${inv.id}`} className="entry">
                <Tile name={inv.clientName} />
                <div>
                  {inv.clientName}
                  <small>
                    {inv.number}
                    {inv.dueDate ? ` · Due ${shortDate(inv.dueDate)}` : ''}
                  </small>
                  {unconfirmed(inv) && <AiBadge />}
                </div>
                <div className="right">
                  {formatCents(inv.balanceCents)}
                  <small>
                    <StatusBadge status={inv.displayStatus} />
                  </small>
                </div>
              </Link>
            ))
          )}
        </section>
      </div>

      <section className="card" aria-labelledby="activity-title">
        <div className="card-head">
          <h2 id="activity-title">Recent activity</h2>
          <Link to="/expenses" className="link">
            View expenses <Icon name="arrow-right" />
          </Link>
        </div>
        {payments.error || expenses.error ? (
          <Problem
            text={payments.error || expenses.error}
            retry={() => {
              payments.retry();
              expenses.retry();
            }}
          />
        ) : activity === null ? (
          <div className="skel">
            <div className="sp-skeleton" />
            <div className="sp-skeleton" />
          </div>
        ) : activity.length === 0 ? (
          <EmptyState>Payments you record and expenses you add show up here.</EmptyState>
        ) : (
          <div className="entries">
            {activity.map((a) =>
              a.kind === 'payment' ? (
                <Link key={`p-${a.item.id}`} to={`/invoices/${a.item.documentId}`} className="entry">
                  <div className="who">
                    <Tile name={a.item.clientName} />
                    <div>
                      {a.item.clientName}
                      <small>
                        {longDate(a.item.paidDate)} · {a.item.documentNumber}
                      </small>
                      {unconfirmed(a.item) && <AiBadge />}
                    </div>
                  </div>
                  <div className="muted hide">Payment</div>
                  <div className="muted hide">{METHOD_LABELS[a.item.method] ?? a.item.method}</div>
                  <div className="right in">+{formatCents(a.item.amountCents)}</div>
                </Link>
              ) : (
                <Link key={`e-${a.item.id}`} to={`/expenses/${a.item.id}`} className="entry">
                  <div className="who">
                    <Tile name={a.item.sellerName || CATEGORY_LABELS[a.item.category] || 'Expense'} />
                    <div>
                      {a.item.sellerName || CATEGORY_LABELS[a.item.category] || 'Expense'}
                      <small>{longDate(a.item.expenseDate)}</small>
                      {unconfirmed(a.item) && <AiBadge />}
                    </div>
                  </div>
                  <div className="muted hide">{CATEGORY_LABELS[a.item.category] ?? a.item.category}</div>
                  <div className="muted hide">Expense</div>
                  <div className="right">{formatCents(-a.item.totalCents)}</div>
                </Link>
              ),
            )}
          </div>
        )}
      </section>
    </>
  );
}
