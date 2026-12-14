import { cleanup, fireEvent, render, screen, within } from '@testing-library/react';
import { afterEach, describe, expect, it } from 'vitest';
import { BarChart } from './BarChart';

afterEach(cleanup);

const months = [
  { month: '2026-10', inCents: 2180000, outCents: 1040000 },
  { month: '2026-11', inCents: 2155050, outCents: 876000 },
  { month: '2026-12', inCents: 0, outCents: 842075 },
];

describe('BarChart', () => {
  it('renders one labelled button per month', () => {
    render(<BarChart months={months} />);
    const bars = screen.getAllByRole('button').filter((b) => b.hasAttribute('data-month'));
    expect(bars).toHaveLength(3);
    expect(bars[0].getAttribute('aria-label')).toBe('Oct 2026: income $21,800.00, expenses $10,400.00');
    expect(bars[1].getAttribute('aria-label')).toBe('Nov 2026: income $21,550.50, expenses $8,760.00');
    expect(bars[2].getAttribute('aria-label')).toBe('Dec 2026: income $0.00, expenses $8,420.75');
  });

  it('shows the exact numbers for a month when its bar is chosen', () => {
    render(<BarChart months={months} />);
    fireEvent.click(screen.getByRole('button', { name: /^Nov 2026/ }));
    expect(screen.getByRole('status').textContent).toContain('Net $12,790.50');
  });

  it('"Show as table" swaps the bars for a table of the same dollar values', () => {
    render(<BarChart months={months} />);
    fireEvent.click(screen.getByRole('button', { name: 'Show as table' }));
    expect(screen.queryAllByRole('button').filter((b) => b.hasAttribute('data-month'))).toHaveLength(0);
    const table = screen.getByRole('table');
    const rows = within(table).getAllByRole('row').slice(1).map((r) =>
      Array.from(r.querySelectorAll('th, td')).map((c) => c.textContent));
    expect(rows).toEqual([
      ['Oct 2026', '$21,800.00', '$10,400.00', '$11,400.00'],
      ['Nov 2026', '$21,550.50', '$8,760.00', '$12,790.50'],
      ['Dec 2026', '$0.00', '$8,420.75', '-$8,420.75'],
    ]);
    fireEvent.click(screen.getByRole('button', { name: 'Show as chart' }));
    expect(screen.queryByRole('table')).toBeNull();
  });
});
