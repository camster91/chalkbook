import { useState } from 'react';
import { MONTHS, monthLabel } from '../dates';
import { formatCents } from '../money';
import { Icon } from './Icon';

export interface MonthTotals {
  month: string; // YYYY-MM
  inCents: number;
  outCents: number;
}

// The smallest "nice" top for the axis (1, 2, 2.5 or 5 times a power of ten, in dollars) that
// fits the largest bar in five steps.
function axisStepCents(maxCents: number): number {
  // At least $1,000 at the top, so an empty chart has a sensible scale.
  const target = Math.max(maxCents, 100_000) / 5;
  let pow = 100;
  while (pow * 10 <= target) pow *= 10;
  for (const m of [1, 2, 2.5, 5, 10]) if (pow * m >= target) return pow * m;
  return pow * 10;
}

const tickLabel = (cents: number) => {
  const dollars = cents / 100;
  return dollars >= 1000 ? `$${dollars / 1000}k` : `$${dollars}`;
};

// Income and expenses per month as paired bars from one zero baseline. Every bar is a button with
// the exact numbers in its name; choosing one shows them below. "Show as table" gives the same
// numbers as an sp-table.
export function BarChart({ months }: { months: MonthTotals[] }) {
  const [table, setTable] = useState(false);
  const [picked, setPicked] = useState<string | null>(null);
  const step = axisStepCents(Math.max(0, ...months.flatMap((m) => [m.inCents, m.outCents])));
  const top = step * 5;
  const chosen = months.find((m) => m.month === picked) ?? months[months.length - 1];
  const short = months.length > 6;

  return (
    <div>
      <div className="legend" aria-hidden={table}>
        <span>
          <i className="key" />
          Income
        </span>
        <span>
          <i className="key out" />
          Expenses
        </span>
      </div>
      {table ? (
        <div className="sp-scroll" role="region" aria-label="Cash flow by month" tabIndex={0}>
          <table className="sp-table">
            <thead>
              <tr>
                <th scope="col">Month</th>
                <th scope="col" className="sp-num">Income</th>
                <th scope="col" className="sp-num">Expenses</th>
                <th scope="col" className="sp-num">Net</th>
              </tr>
            </thead>
            <tbody>
              {months.map((m) => (
                <tr key={m.month}>
                  <th scope="row">{monthLabel(m.month)}</th>
                  <td className="sp-num">{formatCents(m.inCents)}</td>
                  <td className="sp-num">{formatCents(m.outCents)}</td>
                  <td className="sp-num">{formatCents(m.inCents - m.outCents)}</td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      ) : (
        <div className="chart">
          {[0, 1, 2, 3, 4, 5].map((i) => (
            <div key={i} className="tick" style={{ bottom: `${20 * i}%` }} aria-hidden="true">
              <span>{tickLabel(step * i)}</span>
            </div>
          ))}
          {months.map((m) => {
            const name = MONTHS[Number(m.month.slice(5, 7)) - 1];
            return (
              <button
                key={m.month}
                type="button"
                className="pair"
                data-month={m.month}
                aria-pressed={chosen?.month === m.month}
                aria-label={`${monthLabel(m.month)}: income ${formatCents(m.inCents)}, expenses ${formatCents(m.outCents)}`}
                onClick={() => setPicked(m.month)}
              >
                <i style={{ height: `${(m.inCents / top) * 100}%` }} />
                <i style={{ height: `${(m.outCents / top) * 100}%` }} />
                <span aria-hidden="true">{short ? name.charAt(0) : name}</span>
              </button>
            );
          })}
        </div>
      )}
      <div className="chart-foot">
        {!table && chosen && (
          <output className="sp-panel" role="status">
            {monthLabel(chosen.month)} · Income {formatCents(chosen.inCents)} · Expenses {formatCents(chosen.outCents)} · Net{' '}
            {formatCents(chosen.inCents - chosen.outCents)}
          </output>
        )}
        <button type="button" className="sp-button sp-ghost sp-sm sp-push" onClick={() => setTable(!table)}>
          <Icon name="table2" />
          {table ? 'Show as chart' : 'Show as table'}
        </button>
      </div>
    </div>
  );
}
