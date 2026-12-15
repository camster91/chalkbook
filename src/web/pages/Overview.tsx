import { useEffect, useState } from 'react';
import { Link } from 'react-router';
import { APP_NAME } from '../../shared/brand';
import { AiBadge, StatusBadge } from '../components/Badge';
import { BarChart, type MonthTotals } from '../components/BarChart';
import { EmptyState } from '../components/EmptyState';
import { Icon } from '../components/Icon';
import { Notice } from '../components/Notice';
import { Sparkline } from '../components/Sparkline';
import { Tile } from '../components/Tile';
import { fullDate, longDate, shortDate } from '../dates';
import { CATEGORY_LABELS, METHOD_LABELS } from '../labels';
import { formatCents } from '../money';
import { Problem, unconfirmed, useLoad } from '../hooks';

// ---- API shapes (see src/worker/services/overview.ts, documents.ts, payments.ts, expenses.ts) ----

interface OverviewData {
  owedToYouCents: number;
  overdueCents: number;
  depositsHeldCents: number;
  income: { cents: number; prevCents: number };
  expenses: { cents: number; prevCents: number };
  hstSetAsideCents: number;
  unconfirmedCount: number;
  started?: { client: boolean; invoice: boolean; expense: boolean };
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


function greeting(): [string, 'sun' | 'moon'] {
  const h = new Date().getHours();
  if (h < 12) return ['Good morning', 'sun'];
  if (h < 18) return ['Good afternoon', 'sun'];
  return ['Good evening', 'moon'];
}

// The tiles cover this month; the trend compares with last month.
function Trend({ cents, prevCents }: { cents: number; prevCents: number }) {
  const prior = 'last month';
  if (prevCents === 0) return <div className="trend">Last month: $0.00</div>;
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
  kind,
  to,
  spark,
}: {
  title: string;
  cents: number | undefined;
  prevCents: number | undefined;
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
          <Trend cents={cents} prevCents={prevCents} />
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
        {fullDate(s.chargeFrom)} and register with the CRA by {fullDate(s.registerBy)}. You can still save drafts.{' '}
        <Link to="/settings#gst">Turn on GST/HST in Settings</Link>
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

// The four first steps. Each ticks off once done; the list goes away when all are done.
function GetStarted({ started, connected }: { started: NonNullable<OverviewData['started']>; connected: boolean }) {
  const steps: [boolean, string, string][] = [
    [started.client, 'Add a client', '/clients?new=1'],
    [started.invoice, 'Make your first invoice', '/invoices/new'],
    [started.expense, 'Add an expense', '/expenses?new=1'],
    [connected, 'Connect Claude or ChatGPT', '/settings#ai'],
  ];
  if (steps.every(([done]) => done)) return null;
  return (
    <section className="card" aria-labelledby="start-title" style={{ marginBottom: 20 }}>
      <h2 id="start-title" className="card-title">
        Get started
      </h2>
      <ul className="checklist" aria-label="Get started">
        {steps.map(([done, text, to]) => (
          <li key={text} className={done ? 'done' : undefined}>
            <Icon name={done ? 'check' : 'arrow-right'} />
            {done ? (
              <span>
                <span className="sp-sr">Done: </span>
                {text}
              </span>
            ) : (
              <Link to={to}>{text}</Link>
            )}
          </li>
        ))}
      </ul>
    </section>
  );
}

export function Overview({ companyName }: { companyName: string }) {
  const [months, setMonths] = useState('6');
  const overview = useLoad<OverviewData>('/api/overview');
  const connections = useLoad<unknown[]>('/api/connections');
  const cashflow = useLoad<MonthTotals[]>('/api/cashflow?months=12');
  const overdue = useLoad<Invoice[]>('/api/documents?kind=invoice&displayStatus=Overdue&sort=due&dir=asc&limit=3');
  const pending = useLoad<Invoice[]>('/api/documents?kind=invoice&displayStatus=Pending&sort=due&dir=asc&limit=3');
  const partPaid = useLoad<Invoice[]>('/api/documents?kind=invoice&displayStatus=Part%20paid&sort=due&dir=asc&limit=3');
  const payments = useLoad<Payment[]>('/api/payments?limit=5');
  const expenses = useLoad<Expense[]>('/api/expenses?limit=5');

  useEffect(() => {
    document.title = `Overview · ${APP_NAME}`;
  }, []);

  const [hello, glyph] = greeting();
  const o = overview.data;
  const flow = cashflow.data ?? [];
  const sparkIn = flow.slice(-6).map((m) => m.inCents);
  const sparkOut = flow.slice(-6).map((m) => m.outCents);
  // Overdue first, then the rest still to be paid, soonest due first.
  const open = pending.data && partPaid.data ? [...partPaid.data, ...pending.data].sort((a, b) => (a.dueDate ?? '').localeCompare(b.dueDate ?? '')) : null;
  const urgent = overdue.data && open ? [...overdue.data, ...open].slice(0, 3) : null;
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

      {o?.started && (connections.data || connections.error) && (
        <GetStarted started={o.started} connected={(connections.data?.length ?? 0) > 0} />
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
            <div className="amount" role="status" aria-label="Loading">
              …
            </div>
          )}
          <Link to="/invoices" className="sp-button pill">
            View invoices <Icon name="arrow-right" />
          </Link>
        </section>
        <StatCard title="Income before tax" cents={o?.income.cents} prevCents={o?.income.prevCents} kind="income" to="/reports?tab=year" spark={sparkIn} />
        <StatCard title="Expenses before tax" cents={o?.expenses.cents} prevCents={o?.expenses.prevCents} kind="expense" to="/expenses" spark={sparkOut} />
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
          <p className="muted small" style={{ margin: '0 0 8px' }}>Money in and out, GST/HST included.</p>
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
          {overdue.error || pending.error || partPaid.error ? (
            <Problem
              text={overdue.error || pending.error || partPaid.error}
              retry={() => {
                if (overdue.error) overdue.retry();
                if (pending.error) pending.retry();
                if (partPaid.error) partPaid.retry();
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
