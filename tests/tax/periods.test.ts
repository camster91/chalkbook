import { describe, expect, it } from 'vitest';
import { hstPeriods } from '../../src/worker/tax/periods';

const co = (o: Partial<Parameters<typeof hstPeriods>[0]> = {}) => ({
  gst_registered: 1,
  gst_registered_from: '2026-01-01',
  books_start: '2026-01-01',
  hst_filing: 'monthly' as const,
  year_end_month: 12,
  created_at: '2026-01-01T00:00:00.000Z',
  ...o,
});

describe('hstPeriods', () => {
  it('monthly: calendar months from the start through today, newest first', () => {
    const p = hstPeriods(co({ books_start: '2026-09-15' }), '2026-12-14');
    expect(p).toEqual([
      { from: '2026-12-01', to: '2026-12-31', dueDate: '2027-01-31' },
      { from: '2026-11-01', to: '2026-11-30', dueDate: '2026-12-31' },
      { from: '2026-10-01', to: '2026-10-31', dueDate: '2026-11-30' },
      // The first period starts before books_start: nothing is clamped.
      { from: '2026-09-01', to: '2026-09-30', dueDate: '2026-10-31' },
    ]);
  });

  it('starts at the later of books_start and the registration date', () => {
    const p = hstPeriods(co({ books_start: '2026-01-01', gst_registered_from: '2026-11-03' }), '2026-12-14');
    expect(p.map((x) => x.from)).toEqual(['2026-12-01', '2026-11-01']);
  });

  it('monthly in a leap year: February 2028 ends on the 29th, due March 31', () => {
    const p = hstPeriods(co({ books_start: '2028-02-10', gst_registered_from: '2028-01-01' }), '2028-03-01');
    expect(p).toEqual([
      { from: '2028-03-01', to: '2028-03-31', dueDate: '2028-04-30' },
      { from: '2028-02-01', to: '2028-02-29', dueDate: '2028-03-31' },
    ]);
  });

  it('quarterly with a June year end: quarters end in Sep, Dec, Mar and Jun', () => {
    const p = hstPeriods(co({ hst_filing: 'quarterly', year_end_month: 6, books_start: '2026-02-15' }), '2026-12-14');
    expect(p).toEqual([
      { from: '2026-10-01', to: '2026-12-31', dueDate: '2027-01-31' },
      { from: '2026-07-01', to: '2026-09-30', dueDate: '2026-10-31' },
      { from: '2026-04-01', to: '2026-06-30', dueDate: '2026-07-31' },
      { from: '2026-01-01', to: '2026-03-31', dueDate: '2026-04-30' },
    ]);
  });

  it('quarterly with a February year end: quarters run Mar-May, Jun-Aug, Sep-Nov, Dec-Feb', () => {
    const p = hstPeriods(co({ hst_filing: 'quarterly', year_end_month: 2, books_start: '2026-11-20' }), '2027-01-05');
    expect(p).toEqual([
      { from: '2026-12-01', to: '2027-02-28', dueDate: '2027-03-31' },
      { from: '2026-09-01', to: '2026-11-30', dueDate: '2026-12-31' },
    ]);
  });

  it('annual: the fiscal year, due the last day of the third month after', () => {
    expect(hstPeriods(co({ hst_filing: 'annual', books_start: '2025-05-01', gst_registered_from: '2025-01-01' }), '2026-12-14')).toEqual([
      { from: '2026-01-01', to: '2026-12-31', dueDate: '2027-03-31' },
      { from: '2025-01-01', to: '2025-12-31', dueDate: '2026-03-31' },
    ]);
    expect(hstPeriods(co({ hst_filing: 'annual', year_end_month: 3, books_start: '2026-02-01' }), '2026-12-14')).toEqual([
      { from: '2026-04-01', to: '2027-03-31', dueDate: '2027-06-30' },
      { from: '2025-04-01', to: '2026-03-31', dueDate: '2026-06-30' },
    ]);
  });

  it('a missing year end means December', () => {
    const p = hstPeriods(co({ hst_filing: 'quarterly', year_end_month: null, books_start: '2026-11-01' }), '2026-12-14');
    expect(p).toEqual([{ from: '2026-10-01', to: '2026-12-31', dueDate: '2027-01-31' }]);
  });

  it('not registered: no periods', () => {
    expect(hstPeriods(co({ gst_registered: 0, gst_registered_from: null }), '2026-12-14')).toEqual([]);
  });

  it('a start after today: no periods', () => {
    expect(hstPeriods(co({ books_start: '2027-01-01' }), '2026-12-14')).toEqual([]);
  });

  it('no books start on file falls back to the sign-up day', () => {
    const p = hstPeriods(co({ books_start: null, gst_registered_from: null, created_at: '2026-12-02T03:00:00.000Z' }), '2026-12-14');
    expect(p).toEqual([{ from: '2026-12-01', to: '2026-12-31', dueDate: '2027-01-31' }]);
  });
});
