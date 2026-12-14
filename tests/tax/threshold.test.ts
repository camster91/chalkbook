import { describe, expect, it } from 'vitest';
import { smallSupplierCheck } from '../../src/worker/tax/threshold';

describe('smallSupplierCheck', () => {
  it('one quarter: the sale that passes $30,000 sets chargeFrom; registerBy is 29 days later', () => {
    const r = smallSupplierCheck(
      [
        { date: '2026-01-15', cents: 2_000_000 },
        { date: '2026-02-10', cents: 1_500_000 },
      ],
      '2026-02-20',
    );
    expect(r.status).toBe('over_quarter');
    expect(r.chargeFrom).toBe('2026-02-10');
    expect(r.registerBy).toBe('2026-03-11');
    expect(r.thisQuarterCents).toBe(3_500_000);
    expect(r.lastFourQuartersCents).toBe(3_500_000);
  });

  it('four quarters: chargeFrom is the day after the end of the month that follows the quarter', () => {
    const r = smallSupplierCheck(
      [
        { date: '2026-02-01', cents: 900_000 },
        { date: '2026-05-01', cents: 900_000 },
        { date: '2026-08-01', cents: 900_000 },
        { date: '2026-11-20', cents: 900_000 },
      ],
      '2026-12-31',
    );
    expect(r.status).toBe('over_four_quarters');
    expect(r.chargeFrom).toBe('2027-02-01');
    expect(r.registerBy).toBe('2027-03-02');
    expect(r.lastFourQuartersCents).toBe(3_600_000);
    expect(r.thisQuarterCents).toBe(900_000);
  });

  it('26,000 over four quarters is near, 10,000 is under; neither has dates', () => {
    const near = smallSupplierCheck(
      [
        { date: '2026-01-10', cents: 1_000_000 },
        { date: '2026-10-10', cents: 1_600_000 },
      ],
      '2026-12-01',
    );
    expect(near).toMatchObject({ status: 'near', chargeFrom: null, registerBy: null, lastFourQuartersCents: 2_600_000 });
    const under = smallSupplierCheck([{ date: '2026-06-10', cents: 1_000_000 }], '2026-12-01');
    expect(under).toMatchObject({ status: 'under', chargeFrom: null, registerBy: null });
  });

  it('exactly $30,000 does not pass; one cent more does', () => {
    expect(smallSupplierCheck([{ date: '2026-03-01', cents: 3_000_000 }], '2026-03-31').status).toBe('near');
    const r = smallSupplierCheck([{ date: '2026-03-01', cents: 3_000_001 }], '2026-03-31');
    expect(r).toMatchObject({ status: 'over_quarter', chargeFrom: '2026-03-01' });
  });

  it('near starts at exactly $25,000', () => {
    expect(smallSupplierCheck([{ date: '2026-03-01', cents: 2_499_999 }], '2026-03-31').status).toBe('under');
    expect(smallSupplierCheck([{ date: '2026-03-01', cents: 2_500_000 }], '2026-03-31').status).toBe('near');
  });

  it('uses calendar quarters: $20,000 in March and $15,000 in April is not one quarter', () => {
    const r = smallSupplierCheck(
      [
        { date: '2026-03-31', cents: 2_000_000 },
        { date: '2026-04-01', cents: 1_500_000 },
      ],
      '2026-04-10',
    );
    // Not over in one quarter; over in four consecutive quarters ending Q2 2026, so charge from
    // the day after the end of July.
    expect(r.status).toBe('over_four_quarters');
    expect(r.chargeFrom).toBe('2026-08-01');
    expect(r.thisQuarterCents).toBe(1_500_000);
  });

  it('only the last four quarters count toward the four-quarter figure', () => {
    const r = smallSupplierCheck(
      [
        { date: '2025-03-01', cents: 2_000_000 },
        { date: '2026-04-01', cents: 600_000 },
      ],
      '2026-04-10',
    );
    // Q2 2025..Q2 2026 is five quarters; the four ending Q2 2026 are Q3 2025..Q2 2026.
    expect(r).toMatchObject({ status: 'under', lastFourQuartersCents: 600_000 });
  });

  it('ignores sales dated after asOf', () => {
    const r = smallSupplierCheck([{ date: '2027-01-02', cents: 9_000_000 }], '2026-12-31');
    expect(r).toMatchObject({ status: 'under', thisQuarterCents: 0, lastFourQuartersCents: 0 });
  });

  it('an earlier four-quarter crossing wins over a later single-quarter crossing', () => {
    const r = smallSupplierCheck(
      [
        { date: '2025-02-01', cents: 900_000 },
        { date: '2025-05-01', cents: 900_000 },
        { date: '2025-08-01', cents: 900_000 },
        { date: '2025-11-01', cents: 900_000 },
        { date: '2026-05-01', cents: 3_100_000 },
      ],
      '2026-06-01',
    );
    expect(r).toMatchObject({ status: 'over_four_quarters', chargeFrom: '2026-02-01', registerBy: '2026-03-02' });
  });

  it('a month that follows the quarter in the next year: Q4 crossing charges from February 1', () => {
    const r = smallSupplierCheck(
      [
        { date: '2025-12-01', cents: 2_000_000 },
        { date: '2025-09-01', cents: 1_100_000 },
      ],
      '2026-01-05',
    );
    expect(r).toMatchObject({ status: 'over_four_quarters', chargeFrom: '2026-02-01' });
  });

  it('an empty list is under with zeros', () => {
    expect(smallSupplierCheck([], '2026-12-14')).toEqual({
      thisQuarterCents: 0, lastFourQuartersCents: 0, status: 'under', chargeFrom: null, registerBy: null,
    });
  });
});
