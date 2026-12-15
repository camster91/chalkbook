import { useState, type CSSProperties } from 'react';
import { Link, useSearchParams } from 'react-router';
import { APP_NAME } from '../../shared/brand';
import { BOOKS_START_NOTICE, CHECK_NOTICE, GST_ONLY_NOTICE } from '../../shared/notices';
import { todayFor, useCompany } from '../company';
import { Badge } from '../components/Badge';
import { EmptyState } from '../components/EmptyState';
import { Field } from '../components/Field';
import { DownloadLink } from '../components/DownloadLink';
import { Icon } from '../components/Icon';
import { Notice } from '../components/Notice';
import { longDate } from '../dates';
import { Problem, useLoad, useTitle } from '../hooks';
import { formatCents } from '../money';
import { isGstOnly } from '../provinces';
import { formatDecimal } from '../types';
import { Tabs } from './Invoices';

type Tab = 'hst' | 'year';
const TABS: [Tab, string][] = [
  ['hst', 'GST/HST'],
  ['year', 'Year end'],
];

const DATE = /^\d{4}-\d{2}-\d{2}$/;

// Two reports: GST/HST for a filing period, and the year end. Each carries the bookkeeper pack
// for the same dates. Cash flow lives on the Overview.
export function Reports() {
  const [params, setParams] = useSearchParams();
  const tab: Tab = params.get('tab') === 'year' ? 'year' : 'hst';
  useTitle(TABS.find(([t]) => t === tab)![1], APP_NAME);
  return (
    <>
      <div className="intro">
        <div>
          <h1>Reports</h1>
          <p className="muted">Your numbers, worked out from what you have entered.</p>
        </div>
      </div>
      <Tabs tabs={TABS} value={tab} label="Report" onChange={(t) => setParams(t === 'hst' ? {} : { tab: t }, { replace: true })} />
      <div id={`panel-${tab}`} role="tabpanel" aria-labelledby={`tab-${tab}`} className="panel">
        {tab === 'hst' ? <HstSummary /> : <YearEnd />}
      </div>
    </>
  );
}

/** The bookkeeper pack for one date range. */
function PackLink({ from, to }: { from: string; to: string }) {
  return (
    <div className="sp-panel">
      <p className="small" style={{ lineHeight: 1.6, marginBottom: 10 }}>
        One zip for your bookkeeper: invoices, payments, deposits, expenses, trips, subcontractor totals and the GST/HST summary as plain
        CSV files, the receipt photos, and a README that explains every column.
      </p>
      <DownloadLink href={`/api/export/pack?from=${from}&to=${to}`}>
        <Icon name="download" />
        Download bookkeeper pack
      </DownloadLink>
    </div>
  );
}

function BooksStartNotice() {
  return (
    <Notice tone="warning">
      {BOOKS_START_NOTICE} <Link to="/settings">Change when your books start</Link>
    </Notice>
  );
}

interface Period {
  from: string;
  to: string;
  dueDate: string;
}
interface Hst {
  from: string;
  to: string;
  salesCents: number;
  taxCollectedCents: number;
  itcCents: number;
  netCents: number;
  unconfirmedCount: number;
  supported: boolean;
  reason: string | null;
  beforeBooksStart: boolean;
  message: string | null;
}

/** From/to date inputs, shared by the custom GST/HST period and the bookkeeper pack. */
function DateRange({ from, to, setFrom, setTo }: { from: string; to: string; setFrom: (v: string) => void; setTo: (v: string) => void }) {
  const bad = DATE.test(from) && DATE.test(to) && from > to;
  return (
    <div className="sp-grid" style={{ '--min': '170px', maxWidth: 460 } as CSSProperties}>
      <Field label="From">
        <input className="sp-input" type="date" value={from} onChange={(e) => setFrom(e.target.value)} />
      </Field>
      <Field label="To" error={bad ? 'The end date is before the start date.' : undefined}>
        <input className="sp-input" type="date" value={to} onChange={(e) => setTo(e.target.value)} />
      </Field>
    </div>
  );
}

const rangeLabel = (from: string, to: string) => `${longDate(from)} to ${longDate(to)}`;

interface SmallSupplier {
  lastFourQuartersCents: number;
  status: 'under' | 'near' | 'over_quarter' | 'over_four_quarters';
}

// Not registered: nothing to file; say how far sales are from $30,000.
function Unregistered() {
  const o = useLoad<{ smallSupplier?: SmallSupplier }>('/api/overview');
  const ss = o.data?.smallSupplier;
  const left = ss ? 3_000_000 - ss.lastFourQuartersCents : null;
  return (
    <Notice tone="info">
      You are not registered for GST/HST, so there is nothing to file.
      {ss && (
        <>
          {' '}
          Sales in the last four quarters: {formatCents(ss.lastFourQuartersCents)}.{' '}
          {left !== null && left > 0
            ? `${formatCents(left)} left before you must register.`
            : 'You have passed $30,000 and must register. '}
          {left !== null && left <= 0 && <Link to="/settings#gst">Turn on GST/HST in Settings</Link>}
        </>
      )}
    </Notice>
  );
}

function HstSummary() {
  const company = useCompany();
  const today = todayFor(company);
  const periods = useLoad<Period[]>('/api/reports/hst/periods');
  const [choice, setChoice] = useState<string>('');
  const [from, setFrom] = useState(`${today.slice(0, 4)}-01-01`);
  const [to, setTo] = useState(today);

  const list = periods.data ?? [];
  const picked = choice === '' ? (list[0] ? `${list[0].from}|${list[0].to}` : periods.data ? 'custom' : '') : choice;
  const period = list.find((p) => `${p.from}|${p.to}` === picked);
  const range = picked === 'custom' ? (DATE.test(from) && DATE.test(to) && from <= to ? { from, to } : null) : period ? { from: period.from, to: period.to } : null;
  const hst = useLoad<Hst>(range ? `/api/reports/hst?from=${range.from}&to=${range.to}` : null);
  const s = hst.data && range && hst.data.from === range.from && hst.data.to === range.to ? hst.data : null;

  return (
    <div className="sp-stack" style={{ '--gap': '18px' } as CSSProperties}>
      {company?.gstRegistered === false ? (
        <Unregistered />
      ) : (
        periods.data && list.length === 0 && <Notice tone="info">No filing period has started yet. You can look at any dates.</Notice>
      )}
      {periods.error && <Problem text={periods.error} retry={periods.retry} />}
      <div style={{ maxWidth: 460 }}>
        <Field label="Filing period">
          <select className="sp-input" value={picked} onChange={(e) => setChoice(e.target.value)}>
            {list.map((p, i) => (
              <option key={p.from} value={`${p.from}|${p.to}`}>
                {rangeLabel(p.from, p.to)}
                {i === 0 ? ' (current)' : ''}
              </option>
            ))}
            <option value="custom">Choose dates…</option>
          </select>
        </Field>
      </div>
      {picked === 'custom' && <DateRange from={from} to={to} setFrom={setFrom} setTo={setTo} />}

      <section className="card" aria-labelledby="hst-title">
        <h2 id="hst-title" className="card-title">
          GST/HST summary
        </h2>
        {range && (
          <p className="muted">
            {rangeLabel(range.from, range.to)}
            {period ? ` · Due ${longDate(period.dueDate)}` : ''}
          </p>
        )}
        <div className="sp-stack" style={{ '--gap': '12px', marginTop: 16 } as CSSProperties}>
          {hst.error ? (
            <Problem text={hst.error} retry={hst.retry} />
          ) : !range ? (
            <p className="muted">Choose a period to see the summary.</p>
          ) : !s ? (
            <div className="sp-skeleton" />
          ) : !s.supported ? (
            <Notice tone="warning">{s.message}</Notice>
          ) : (
            <dl className="totals">
              <div>
                <dt>Sales before tax</dt>
                <dd className="sp-num">{formatCents(s.salesCents)}</dd>
              </div>
              <div>
                <dt>Tax collected</dt>
                <dd className="sp-num">{formatCents(s.taxCollectedCents)}</dd>
              </div>
              <div>
                <dt>Tax claimed back</dt>
                <dd className="sp-num">{formatCents(s.itcCents)}</dd>
              </div>
              <div className="grand">
                <dt>{s.netCents < 0 ? 'Refund due to you' : 'Net to pay'}</dt>
                <dd className="sp-num">{formatCents(Math.abs(s.netCents))}</dd>
              </div>
            </dl>
          )}
          {s && s.unconfirmedCount > 0 && (
            <Notice tone="info">
              {s.unconfirmedCount === 1
                ? '1 entry in this period was added by AI and is not checked yet. It counts in these totals. '
                : `${s.unconfirmedCount} entries in this period were added by AI and are not checked yet. They count in these totals. `}
              <Link to="/to-confirm">Check {s.unconfirmedCount === 1 ? 'it' : 'them'}</Link>
            </Notice>
          )}
          {s?.beforeBooksStart && <BooksStartNotice />}
          {company && isGstOnly(company.province) && <Notice tone="warning">{GST_ONLY_NOTICE}</Notice>}
          <Notice tone="info">{CHECK_NOTICE}</Notice>
          {range && <PackLink from={range.from} to={range.to} />}
        </div>
      </section>
    </div>
  );
}

interface YearReport {
  year: number;
  from: string;
  to: string;
  incomeCents: number;
  taxInPaymentsCents: number;
  expensesCents: number;
  profitCents: number;
  mileage: { year: number; kmTenths: number; valueCents: number; rateYear: number; firstCents: number; afterCents: number };
  subs: { contactId: string; name: string; totalCents: number; totalExTaxCents: number; needsSlip: boolean }[];
  unconfirmedCount: number;
  beforeBooksStart: boolean;
}

function YearEnd() {
  const company = useCompany();
  const thisYear = Number(todayFor(company).slice(0, 4));
  const [year, setYear] = useState(thisYear);
  const r = useLoad<YearReport>(`/api/reports/year?year=${year}`);
  const d = r.data?.year === year ? r.data : null;
  return (
    <div className="sp-stack" style={{ '--gap': '18px' } as CSSProperties}>
      <div className="sp-field" style={{ maxWidth: 200 }}>
        <label htmlFor="year-pick">Year</label>
        <select id="year-pick" className="sp-input" value={year} onChange={(e) => setYear(Number(e.target.value))}>
          {[thisYear, thisYear - 1, thisYear - 2].map((y) => (
            <option key={y} value={y}>
              {y}
            </option>
          ))}
        </select>
      </div>
      {r.error ? (
        <Problem text={r.error} retry={r.retry} />
      ) : !d ? (
        <div className="sp-skeleton" />
      ) : (
        <>
          <section className="card" aria-labelledby="year-title">
            <h2 id="year-title" className="card-title">
              January to December {year}
            </h2>
            <p className="muted small">Before GST/HST. Income is what clients paid you in the year.</p>
            <dl className="totals" style={{ marginTop: 12 }}>
              <div>
                <dt>Income before tax</dt>
                <dd className="sp-num">{formatCents(d.incomeCents)}</dd>
              </div>
              <div>
                <dt>Expenses before tax</dt>
                <dd className="sp-num">{formatCents(d.expensesCents)}</dd>
              </div>
              <div className="grand">
                <dt>{d.profitCents < 0 ? 'Loss' : 'Profit'}</dt>
                <dd className="sp-num">{formatCents(Math.abs(d.profitCents))}</dd>
              </div>
              <div>
                <dt>GST/HST in payments received (not yours to keep)</dt>
                <dd className="sp-num">{formatCents(d.taxInPaymentsCents)}</dd>
              </div>
            </dl>
          </section>

          <section className="card" aria-labelledby="mi-title">
            <h2 id="mi-title" className="card-title">
              Mileage
            </h2>
            <dl className="totals" style={{ marginTop: 12 }}>
              <div>
                <dt>Distance for work</dt>
                <dd className="sp-num">{formatDecimal(d.mileage.kmTenths, 1)} km</dd>
              </div>
              <div className="grand">
                <dt>Value at CRA per-km rates</dt>
                <dd className="sp-num">{formatCents(d.mileage.valueCents)}</dd>
              </div>
            </dl>
            <p className="muted small" style={{ marginTop: 12 }}>
              What driving your own vehicle for work is worth at CRA rates: {d.mileage.firstCents}¢ a km for the first 5,000 km, then{' '}
              {d.mileage.afterCents}¢
              {d.mileage.rateYear !== d.mileage.year ? ` (the ${d.mileage.rateYear} rates; ${d.mileage.year} rates are not out yet)` : ''}. Your
              bookkeeper can tell you whether to claim it or pay it back to yourself. Trips are logged under{' '}
              <Link to="/expenses?tab=trips">Expenses</Link>.
            </p>
          </section>

          <section className="card" aria-labelledby="subs-title">
            <h2 id="subs-title" className="card-title">
              Paid to subcontractors
            </h2>
            <p className="muted small">A T5018 slip is needed for anyone paid more than $500 before GST/HST in the year.</p>
            {d.subs.length === 0 ? (
              <EmptyState>Nothing paid to subcontractors in {year}.</EmptyState>
            ) : (
              <div className="sp-scroll" role="region" aria-label="Subcontractor totals" tabIndex={0} style={{ marginTop: 16 }}>
                <table className="sp-table">
                  <thead>
                    <tr>
                      <th scope="col">Subcontractor</th>
                      <th scope="col" className="sp-num">Before GST/HST</th>
                      <th scope="col" className="sp-num">Total paid</th>
                      <th scope="col">T5018 slip</th>
                    </tr>
                  </thead>
                  <tbody>
                    {d.subs.map((x) => (
                      <tr key={x.contactId}>
                        <th scope="row">
                          <Link to={`/clients/${x.contactId}`}>{x.name}</Link>
                        </th>
                        <td className="sp-num">{formatCents(x.totalExTaxCents)}</td>
                        <td className="sp-num">{formatCents(x.totalCents)}</td>
                        <td>{x.needsSlip ? <Badge label="Slip needed" tone="warning" icon="triangle-alert" /> : <Badge label="Not needed" />}</td>
                      </tr>
                    ))}
                  </tbody>
                </table>
              </div>
            )}
          </section>
          {d.unconfirmedCount > 0 && (
            <Notice tone="info">
              {d.unconfirmedCount === 1 ? '1 entry added by AI is not checked yet. ' : `${d.unconfirmedCount} entries added by AI are not checked yet. `}
              <Link to="/to-confirm">Check {d.unconfirmedCount === 1 ? 'it' : 'them'}</Link>
            </Notice>
          )}
          {d.beforeBooksStart && <BooksStartNotice />}
          <Notice tone="info">{CHECK_NOTICE}</Notice>
          <PackLink from={d.from} to={d.to} />
        </>
      )}
    </div>
  );
}
