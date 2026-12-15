import { useState, type CSSProperties } from 'react';
import { Link, useSearchParams } from 'react-router';
import { APP_NAME } from '../../shared/brand';
import { BOOKS_START_NOTICE, CHECK_NOTICE, GST_ONLY_NOTICE } from '../../shared/notices';
import { todayFor, useCompany } from '../company';
import { Badge } from '../components/Badge';
import { BarChart, type MonthTotals } from '../components/BarChart';
import { EmptyState } from '../components/EmptyState';
import { Field } from '../components/Field';
import { Icon } from '../components/Icon';
import { Notice } from '../components/Notice';
import { Segment } from '../components/Segment';
import { longDate } from '../dates';
import { Problem, useLoad, useTitle } from '../hooks';
import { formatCents } from '../money';
import { isGstOnly } from '../provinces';
import { formatDecimal } from '../types';
import { Tabs } from './Invoices';

type Tab = 'cashflow' | 'hst' | 'mileage' | 'subs' | 'pack';
const TABS: [Tab, string][] = [
  ['cashflow', 'Cash flow'],
  ['hst', 'GST/HST'],
  ['mileage', 'Mileage'],
  ['subs', 'Subcontractors'],
  ['pack', 'Bookkeeper pack'],
];

const DATE = /^\d{4}-\d{2}-\d{2}$/;

export function Reports() {
  const [params, setParams] = useSearchParams();
  const tab = (TABS.find(([t]) => t === params.get('tab'))?.[0] ?? 'cashflow') as Tab;
  useTitle(TABS.find(([t]) => t === tab)![1], APP_NAME);
  return (
    <>
      <div className="intro">
        <div>
          <h1>Reports</h1>
          <p className="muted">Your numbers, worked out from what you have entered.</p>
        </div>
      </div>
      <Tabs tabs={TABS} value={tab} label="Report" onChange={(t) => setParams(t === 'cashflow' ? {} : { tab: t }, { replace: true })} />
      <div id={`panel-${tab}`} role="tabpanel" aria-labelledby={`tab-${tab}`} className="panel">
        {tab === 'cashflow' && <CashFlow />}
        {tab === 'hst' && <HstSummary />}
        {tab === 'mileage' && <Mileage />}
        {tab === 'subs' && <Subs />}
        {tab === 'pack' && <Pack />}
      </div>
    </>
  );
}

function CashFlow() {
  const [months, setMonths] = useState<3 | 6 | 12>(6);
  const data = useLoad<MonthTotals[]>(`/api/cashflow?months=${months}`);
  return (
    <section className="card" aria-labelledby="cf-title">
      <div className="card-head">
        <h2 id="cf-title">Cash flow</h2>
        <span className="sp-push">
          <Segment
            label="Months shown"
            options={[
              [3, '3 months'],
              [6, '6 months'],
              [12, '12 months'],
            ]}
            value={months}
            onChange={setMonths}
          />
        </span>
      </div>
      <p className="muted small">Money in is payments by the date paid; money out is expenses by their date.</p>
      {data.error ? <Problem text={data.error} retry={data.retry} /> : !data.data ? <div className="sp-skeleton" /> : <BarChart months={data.data} />}
    </section>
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
      {periods.data && list.length === 0 && (
        <Notice tone="info">
          {company?.gstRegistered === false
            ? 'You are not registered for GST/HST, so there is nothing to file. You can still look at any dates.'
            : 'No filing period has started yet. You can look at any dates.'}
        </Notice>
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
          {s?.beforeBooksStart && <Notice tone="warning">{BOOKS_START_NOTICE}</Notice>}
          {company && isGstOnly(company.province) && <Notice tone="warning">{GST_ONLY_NOTICE}</Notice>}
          <Notice tone="info">{CHECK_NOTICE}</Notice>
        </div>
      </section>
    </div>
  );
}

interface TripSummary {
  year: number;
  kmTenths: number;
  valueCents: number;
  rateYear: number;
  firstCents: number;
  afterCents: number;
}

function YearSelect({ year, setYear, id }: { year: number; setYear: (y: number) => void; id: string }) {
  const company = useCompany();
  const thisYear = Number(todayFor(company).slice(0, 4));
  return (
    <div className="sp-field" style={{ maxWidth: 200 }}>
      <label htmlFor={id}>Year</label>
      <select id={id} className="sp-input" value={year} onChange={(e) => setYear(Number(e.target.value))}>
        {[thisYear, thisYear - 1, thisYear - 2].map((y) => (
          <option key={y} value={y}>
            {y}
          </option>
        ))}
      </select>
    </div>
  );
}

function Mileage() {
  const company = useCompany();
  const [year, setYear] = useState(Number(todayFor(company).slice(0, 4)));
  const s = useLoad<TripSummary>(`/api/trips/summary?year=${year}`);
  const d = s.data?.year === year ? s.data : null;
  return (
    <div className="sp-stack" style={{ '--gap': '18px' } as CSSProperties}>
      <YearSelect year={year} setYear={setYear} id="mileage-year" />
      <section className="card" aria-labelledby="mi-title">
        <h2 id="mi-title" className="card-title">
          Mileage in {year}
        </h2>
        {s.error ? (
          <Problem text={s.error} retry={s.retry} />
        ) : !d ? (
          <div className="sp-skeleton" />
        ) : (
          <>
            <dl className="totals" style={{ marginTop: 12 }}>
              <div>
                <dt>Distance for work</dt>
                <dd className="sp-num">{formatDecimal(d.kmTenths, 1)} km</dd>
              </div>
              <div className="grand">
                <dt>Value at CRA per-km rates</dt>
                <dd className="sp-num">{formatCents(d.valueCents)}</dd>
              </div>
            </dl>
            <p className="muted small" style={{ marginTop: 12 }}>
              {d.firstCents}¢ a km for the first 5,000 km, then {d.afterCents}¢
              {d.rateYear !== d.year ? ` (the ${d.rateYear} rates; ${d.year} rates are not out yet)` : ''}. Trips are logged under{' '}
              <Link to="/expenses?tab=trips">Expenses</Link>.
            </p>
          </>
        )}
      </section>
    </div>
  );
}

interface SubTotal {
  contactId: string;
  name: string;
  totalCents: number;
  totalExTaxCents: number;
  needsSlip: boolean;
}

function Subs() {
  const company = useCompany();
  const [year, setYear] = useState(Number(todayFor(company).slice(0, 4)));
  const rows = useLoad<SubTotal[]>(`/api/reports/subs?year=${year}`);
  return (
    <div className="sp-stack" style={{ '--gap': '18px' } as CSSProperties}>
      <YearSelect year={year} setYear={setYear} id="subs-year" />
      <section className="card" aria-labelledby="subs-title">
        <h2 id="subs-title" className="card-title">
          Paid to subcontractors in {year}
        </h2>
        <p className="muted small">A T5018 slip is needed for anyone paid more than $500 before GST/HST in the year.</p>
        {rows.error ? (
          <Problem text={rows.error} retry={rows.retry} />
        ) : !rows.data ? (
          <div className="sp-skeleton" />
        ) : rows.data.length === 0 ? (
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
                {rows.data.map((r) => (
                  <tr key={r.contactId}>
                    <th scope="row">
                      <Link to={`/clients/${r.contactId}`}>{r.name}</Link>
                    </th>
                    <td className="sp-num">{formatCents(r.totalExTaxCents)}</td>
                    <td className="sp-num">{formatCents(r.totalCents)}</td>
                    <td>{r.needsSlip ? <Badge label="Slip needed" tone="warning" icon="triangle-alert" /> : <Badge label="Not needed" />}</td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        )}
      </section>
    </div>
  );
}

function Pack() {
  const company = useCompany();
  const today = todayFor(company);
  const [from, setFrom] = useState(`${today.slice(0, 4)}-01-01`);
  const [to, setTo] = useState(today);
  const ok = DATE.test(from) && DATE.test(to) && from <= to;
  return (
    <section className="card" aria-labelledby="pack-title">
      <h2 id="pack-title" className="card-title">
        Bookkeeper pack
      </h2>
      <p style={{ lineHeight: 1.6, margin: '6px 0 16px' }}>
        One zip file for your bookkeeper: invoices, payments, deposits, expenses, trips, subcontractor totals and the GST/HST summary as
        plain CSV files, the receipt photos, and a README that explains every column.
      </p>
      <div className="sp-stack" style={{ '--gap': '16px' } as CSSProperties}>
        <DateRange from={from} to={to} setFrom={setFrom} setTo={setTo} />
        <Notice tone="info">{CHECK_NOTICE}</Notice>
        <div>
          {ok ? (
            <a className="sp-button" href={`/api/export/pack?from=${from}&to=${to}`} download>
              <Icon name="download" />
              Download pack
            </a>
          ) : (
            <button type="button" className="sp-button" disabled>
              <Icon name="download" />
              Download pack
            </button>
          )}
        </div>
      </div>
    </section>
  );
}
