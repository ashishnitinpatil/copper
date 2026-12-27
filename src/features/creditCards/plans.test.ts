import { describe, expect, it } from 'vitest';
import { instalmentAmount, interestUpfront, monthlyRateToBp, planSchedule, planStanding, plansTotals, totalInterest, unbilledAfter } from './plans';

const plan = {
  principal_minor: 1_000_000, // 10,000.00
  months: 48,
  rate_bp: monthlyRateToBp(0.89),
  method: 'reducing' as const,
  fee_minor: 0,
  first_statement: '2026-01-03',
  settled_on: null,
};

describe('card instalment plans', () => {
  it('0.89% a month over 48 months: the usual amortised instalment, paying it all off', () => {
    expect(plan.rate_bp).toBe(1068);
    const s = planSchedule(plan, 3);
    expect(s).toHaveLength(48);
    expect(instalmentAmount(plan)).toBe(25_690); // 256.90 a month
    expect(s[0].interest).toBe(8_900); // 0.89% of 10,000
    expect(s.reduce((n, i) => n + i.principal, 0)).toBe(1_000_000);
    expect(s[1].statement).toBe('2026-02-03');
    expect(s[47].statement).toBe('2029-12-03');
  });

  it('flat interest comes mostly early, adding up to amount × rate × months; 0% has none', () => {
    const flat = planSchedule({ ...plan, method: 'flat', months: 12 }, 3);
    const interest = flat.map((i) => i.interest);
    expect(interest[0]).toBeGreaterThan(interest[10]);
    expect(interest.reduce((n, i) => n + i, 0)).toBe(Math.round((1_000_000 * plan.rate_bp * 12) / 120_000));
    expect(flat.reduce((n, i) => n + i.principal, 0)).toBe(1_000_000);
    const free = planSchedule({ ...plan, rate_bp: 0, months: 3 }, 3);
    expect(free.map((i) => i.interest)).toEqual([0, 0, 0]);
    expect(free.reduce((n, i) => n + i.principal, 0)).toBe(1_000_000);
  });

  it('a plan from before 13 December 2026 has its fee on the first statement', () => {
    const s = planSchedule({ ...plan, fee_minor: 10_500, created_at: '2026-11-01T09:00:00.000Z' }, 3);
    expect(s[0].fee).toBe(10_500);
    expect(s[1].fee).toBe(0);
  });

  it('a newer plan puts its fee on the card when it starts, so no statement adds it again', () => {
    for (const created_at of ['2026-12-12T22:58:23.725Z', undefined]) {
      const s = planSchedule({ ...plan, fee_minor: 10_500, created_at }, 3);
      expect(s.every((i) => i.fee === 0)).toBe(true);
    }
  });

  it('what is left to bill after a statement', () => {
    expect(unbilledAfter(plan, 3, '2025-12-31')).toBe(1_000_000);
    const s = planSchedule(plan, 3);
    expect(unbilledAfter(plan, 3, '2026-02-03')).toBe(1_000_000 - s[0].principal - s[1].principal);
    expect(unbilledAfter(plan, 3, '2030-01-01')).toBe(0);
  });

  it('settling early bills everything left on the next statement, without interest', () => {
    const settled = { ...plan, settled_on: '2026-03-10' };
    const s = planSchedule(settled, 3);
    expect(s).toHaveLength(4);
    expect(s[3]).toMatchObject({ statement: '2026-04-03', interest: 0, settled: true });
    expect(s.reduce((n, i) => n + i.principal, 0)).toBe(1_000_000);
    expect(unbilledAfter(settled, 3, '2026-04-03')).toBe(0);
  });

  // A Mashreq statement (23 Oct 2026): 55,000 at 0.79% a month flat over 48
  // months, booked 24 Mar; deal amount 75,856.00, instalment 1,580.33, 41 left,
  // 64,793.77 outstanding.
  it('reproduces a real flat deal from a bank statement', () => {
    const deal = {
      principal_minor: 5_500_000,
      months: 48,
      rate_bp: monthlyRateToBp(0.79),
      method: 'flat' as const,
      fee_minor: 0,
      first_statement: '2026-04-23',
      settled_on: null,
    };
    expect(interestUpfront(deal)).toBe(true);
    expect(instalmentAmount(deal)).toBe(158_033);
    expect(totalInterest(deal, 23)).toBe(2_085_600);
    expect(planSchedule(deal, 23).filter((i) => i.statement <= '2026-10-23')).toHaveLength(7);
    // Principal and interest still to come: the deal's outstanding, to rounding.
    expect(unbilledAfter(deal, 23, '2026-10-23')).toBe(6_479_369);
    // The bank splits each instalment at the rate it works out to (about 1.4% a
    // month on what's left): 8 statements in (23 Nov), 5,820 of interest has
    // been billed and 48,178 of the 55,000 is still owed.
    const billed = planSchedule({ ...deal, interest_upfront: 0 }, 23).filter((i) => i.statement <= '2026-11-23');
    expect(billed).toHaveLength(8);
    expect(Math.abs(billed.reduce((n, i) => n + i.interest, 0) - 582_029)).toBeLessThan(10);
    expect(Math.abs(unbilledAfter({ ...deal, interest_upfront: 0 }, 23, '2026-11-23') - 4_817_765)).toBeLessThan(10);
  });

  it('interest goes on up front for flat plans unless said otherwise; monthly for reducing', () => {
    expect(interestUpfront({ method: 'flat', interest_upfront: null })).toBe(true);
    expect(interestUpfront({ method: 'reducing', interest_upfront: null })).toBe(false);
    expect(interestUpfront({ method: 'flat', interest_upfront: 0 })).toBe(false);
    expect(interestUpfront({ method: 'reducing', interest_upfront: 1 })).toBe(true);
    // Monthly interest: only principal is left to bill.
    expect(unbilledAfter({ ...plan, interest_upfront: 0 }, 3, '2025-12-31')).toBe(1_000_000);
  });

  it('a balance transfer: 3% of the amount a month for 11 months, the rest on the 12th, no interest', () => {
    const bt = { ...plan, principal_minor: 900_000, months: 12, rate_bp: 0, share_bp: 300, first_statement: '2026-10-11' };
    expect(instalmentAmount(bt)).toBe(27_000);
    const s = planSchedule(bt, 11);
    expect(s.map((i) => i.principal)).toEqual([...Array(11).fill(27_000), 603_000]);
    expect(s.every((i) => i.interest === 0)).toBe(true);
    expect(s[11].statement).toBe('2027-09-11');
    expect(unbilledAfter(bt, 11, '2026-12-11')).toBe(900_000 - 3 * 27_000);
    // A share that pays it off early just stops.
    expect(planSchedule({ ...bt, share_bp: 1_000 }, 11)).toHaveLength(10);
    // Settled early: the rest at once, as for any plan.
    expect(planSchedule({ ...bt, settled_on: '2027-01-01' }, 11).at(-1)).toMatchObject({ principal: 900_000 - 3 * 27_000, settled: true });
  });
});

describe('all plans, added up', () => {
  const card = { statement_day: 3, card_currency: 'AED' };
  const laptop = { ...plan, ...card, principal_minor: 600_000, months: 12, rate_bp: 0 };
  const loan = { ...plan, ...card };
  const done = { ...plan, ...card, months: 3, rate_bp: 0, first_statement: '2025-01-03' };
  const rupees = { ...laptop, card_currency: 'INR' };

  it('a plan’s monthly amount, end and interest still to come', () => {
    const s = planStanding(loan, 3, '2026-06-10');
    expect(s.monthly).toBe(25_690);
    expect(s.endsOn).toBe('2029-12-03');
    expect(s.progress.billed).toBe(6);
    // Reducing interest is added each month, so the later months' is still to come.
    const ahead = planSchedule(loan, 3).slice(6).reduce((n, i) => n + i.interest, 0);
    expect(s.costToCome).toBe(ahead);
    // Flat interest put on at the start is already in what's left, not to come.
    expect(planStanding({ ...loan, method: 'flat' }, 3, '2026-06-10').costToCome).toBe(0);
  });

  it('only running plans count, one total per currency, biggest first', () => {
    const totals = plansTotals([laptop, loan, done, rupees], '2026-06-10');
    expect(totals.map((t) => t.currency)).toEqual(['AED', 'INR']);
    const aed = totals[0];
    expect(aed.count).toBe(2);
    expect(aed.borrowed).toBe(1_600_000);
    expect(aed.monthly).toBe(50_000 + 25_690);
    expect(aed.owed).toBe(unbilledAfter(laptop, 3, '2026-06-10') + unbilledAfter(loan, 3, '2026-06-10'));
    expect(aed.endsOn).toBe('2029-12-03');
    expect(totals[1].count).toBe(1);
    expect(plansTotals([done], '2026-06-10')).toEqual([]);
  });

  it('a plan on a future-dated entry isn’t on the card yet, so it isn’t counted', () => {
    const later = { ...laptop, tx_date: '2026-07-01' };
    const s = planStanding(later, 3, '2026-06-10');
    expect(s.startsLater).toBe(true);
    expect(s.running).toBe(false);
    expect(plansTotals([later], '2026-06-10')).toEqual([]);
    expect(planStanding(later, 3, '2026-07-01').running).toBe(true);
  });

  it('settled: the month shows the one bill for the rest, not the old instalment', () => {
    const settled = { ...laptop, settled_on: '2026-06-10' };
    const s = planStanding(settled, 3, '2026-06-10');
    expect(s.running).toBe(true);
    expect(s.monthly).toBe(unbilledAfter(laptop, 3, '2026-06-10'));
    // Once that statement has billed it, it's finished.
    expect(planStanding(settled, 3, '2026-07-03').running).toBe(false);
  });

  it('a balance transfer counts its monthly share; a converted statement counts like any plan', () => {
    const transfer = { ...laptop, share_bp: 300 };
    const converted = { ...laptop, converted_on: '2026-01-03' };
    const [t] = plansTotals([transfer, converted], '2026-06-10');
    expect(t.count).toBe(2);
    expect(t.monthly).toBe(18_000 + 50_000);
  });
});
