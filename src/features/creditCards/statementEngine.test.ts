import { describe, expect, it } from 'vitest';
import { getCardBills, getCreditCardStatements, statementName } from './statementEngine';
import type { DB } from '@/db/wasm';
import type { Account } from '@/db/types';

// The cycle/due-date math lives in non-exported helpers, but getCreditCardStatements
// takes an injectable `today` and only reaches the DB via execO — so a tiny fake DB
// lets us exercise the real logic deterministically through the public surface.
function card(over: Partial<Account>): Account {
  return {
    id: 'cc1',
    name: 'Card',
    type: 'credit_card',
    currency: 'INR',
    opening_balance_minor: 0,
    is_main: 0,
    include_in_total: 1,
    credit_limit_minor: null,
    statement_day: 15,
    due_day: 5,
    pay_from_account_id: null,
    loan_principal_minor: null,
    loan_rate_bp: null,
    loan_interest_method: null,
    loan_term_months: null,
    loan_payment_minor: null,
    loan_autopay_from: null,
    color: null,
    icon: null,
    starts_on: '2020-01-01',
    archived_at: null,
    created_at: '',
    bank_bill: '',
    ...over,
  };
}

type Sums = { closed?: number; paid?: number; open?: number; now?: number };

function fakeDB(cards: Account[], sumsById: Record<string, Sums> = {}, plans: unknown[] = []): DB {
  return {
    execO: async (sql: string, params?: unknown[]) => {
      if (sql.includes('FROM card_plans')) return plans;
      if (sql.includes('FROM accounts')) return cards as unknown[];
      const id = params?.[params.length - 1] as string;
      const s = sumsById[id] ?? {};
      // The closed statement's bill is what was owed when it closed.
      // Owed now: by default, what the statement billed plus the open cycle, less payments.
      const now = s.now ?? -((s.closed ?? 0) + (s.open ?? 0) - (s.paid ?? 0));
      return [{ owed: -(s.closed ?? 0), paid: s.paid ?? 0, open: s.open ?? 0, now }];
    },
  } as unknown as DB;
}

describe('getCreditCardStatements', () => {
  it('when today is on/before the statement day, the cycle ends this month', async () => {
    const db = fakeDB([{ ...card({}), statement_day: 15, due_day: 5 }]);
    const [info] = await getCreditCardStatements(db, '2026-06-10');
    expect(info.cycleStart).toBe('2026-05-16'); // day after the previous statement
    expect(info.cycleEnd).toBe('2026-06-15');
    // due day 5 <= cycleEnd day 15, so the due date rolls to the next month
    expect(info.dueDate).toBe('2026-07-05');
    expect(info.daysUntilDue).toBe(25);
    expect(info.isPastDue).toBe(false);
  });

  it('when today is after the statement day, the cycle ends next month', async () => {
    const db = fakeDB([{ ...card({}), statement_day: 15, due_day: 5 }]);
    const [info] = await getCreditCardStatements(db, '2026-06-20');
    expect(info.cycleStart).toBe('2026-06-16');
    expect(info.cycleEnd).toBe('2026-07-15');
    expect(info.dueDate).toBe('2026-08-05');
  });

  it('due day after the cycle-end day stays in the cycle-end month', async () => {
    const db = fakeDB([{ ...card({}), statement_day: 15, due_day: 20 }]);
    const [info] = await getCreditCardStatements(db, '2026-06-10');
    expect(info.cycleEnd).toBe('2026-06-15');
    // due day 20 > 15, so it falls in the same month as the cycle end
    expect(info.dueDate).toBe('2026-06-20');
  });

  it('clamps a statement day of 31 to the last day of a short month (Feb)', async () => {
    const db = fakeDB([{ ...card({}), statement_day: 31, due_day: 20 }]);
    const [info] = await getCreditCardStatements(db, '2026-02-10');
    expect(info.cycleStart).toBe('2026-02-01'); // prev statement Jan 31 + 1 day
    expect(info.cycleEnd).toBe('2026-02-28'); // 2026 is not a leap year
    expect(info.dueDate).toBe('2026-03-20');
  });

  it('falls back to the statement day when no due day is set', async () => {
    const db = fakeDB([{ ...card({}), statement_day: 15, due_day: null }]);
    const [info] = await getCreditCardStatements(db, '2026-06-10');
    // due_day defaults to statement_day (15); 15 is not > cycleEnd day 15, so next month
    expect(info.dueDate).toBe('2026-07-15');
  });

  it('shows the open cycle once the closed statement is paid', async () => {
    const db = fakeDB([{ ...card({}), id: 'visa' }], { visa: { closed: 500, paid: 500, open: 1234500 } });
    const [info] = await getCreditCardStatements(db, '2026-06-20');
    expect(info.statementBalance).toBe(1234500);
    expect(info.cycleEnd).toBe('2026-07-15');
    expect(info.account.id).toBe('visa');
  });

  it('keeps showing the closed statement until payments cover it', async () => {
    const db = fakeDB([card({})], { cc1: { closed: 10000, paid: 4000, open: 2500 } });
    const [info] = await getCreditCardStatements(db, '2026-06-20');
    expect(info.cycleStart).toBe('2026-05-16');
    expect(info.cycleEnd).toBe('2026-06-15');
    expect(info.statementBalance).toBe(6000); // what's left to pay
    expect(info.dueDate).toBe('2026-07-05');
  });

  it('an unpaid statement past its due date is past due', async () => {
    const db = fakeDB([card({})], { cc1: { closed: 10000 } });
    const [info] = await getCreditCardStatements(db, '2026-07-08');
    expect(info.cycleEnd).toBe('2026-06-15');
    expect(info.isPastDue).toBe(true);
    expect(info.daysUntilDue).toBe(-3);
  });

  it('paying more than the statement counts toward the open cycle', async () => {
    const db = fakeDB([card({})], { cc1: { closed: 10000, paid: 12000, open: 5000 } });
    const [info] = await getCreditCardStatements(db, '2026-06-20');
    expect(info.cycleEnd).toBe('2026-07-15');
    expect(info.statementBalance).toBe(3000);
  });

  it('reports multiple cards independently', async () => {
    const db = fakeDB([
      { ...card({}), id: 'a', statement_day: 15, due_day: 5 },
      { ...card({}), id: 'b', statement_day: 1, due_day: 28 },
    ]);
    const infos = await getCreditCardStatements(db, '2026-06-10');
    expect(infos.map((i) => i.account.id)).toEqual(['a', 'b']);
    // statement day 1, today June 10 is past it, so card b's cycle ends next month
    expect(infos[1].cycleEnd).toBe('2026-07-01');
  });
});

describe('getCardBills', () => {
  // Answers the bill query with what the card owed at the statement and what
  // was paid in after it, and notes the dates asked about.
  function billDB(cards: Account[], owed: number, paid: number, asked: unknown[][] = [], plans: unknown[] = [], now = owed + paid): DB {
    return {
      execO: async (sql: string, params?: unknown[]) => {
        if (sql.includes('FROM card_plans')) return plans;
        if (sql.includes('FROM accounts')) return cards as unknown[];
        asked.push(params ?? []);
        return [{ owed, paid, now }];
      },
    } as unknown as DB;
  }

  it('a card that owed money at its statement has an unpaid bill until a payment goes in', async () => {
    const asked: unknown[][] = [];
    const [bill] = await getCardBills(billDB([card({ statement_day: 3, due_day: 18 })], -500000, 0, asked), '2026-11-12');
    expect(bill.statementDate).toBe('2026-11-03');
    expect(bill.dueDate).toBe('2026-11-18');
    expect(bill.daysUntilDue).toBe(6);
    expect(bill.paid).toBe(false);
    // Owed is counted up to the statement; payments after it, up to the due date
    // (a payment scheduled for it counts).
    expect(asked[0]).toEqual([
      0, '2026-11-03', '2020-01-01', '2020-01-01',
      '2026-11-03', '2026-11-18',
      0, '2026-11-18', '2020-01-01', '2020-01-01',
      'cc1',
    ]);

    const [paid] = await getCardBills(billDB([card({ statement_day: 3, due_day: 18 })], -500000, 500000), '2026-11-12');
    expect(paid.paid).toBe(true);
  });

  it('part of a bill paid leaves the rest to pay', async () => {
    const [bill] = await getCardBills(billDB([card({ statement_day: 3, due_day: 18 })], -500000, 200000), '2026-11-12');
    expect(bill).toMatchObject({ amount: 500000, paidSoFar: 200000, left: 300000, paid: false });
  });

  it('a refund since the statement covers the rest: never more left than the card owes', async () => {
    // Billed 2,500; a 300 refund came in, then 2,200 was paid: the card owes nothing.
    const [bill] = await getCardBills(billDB([card({ statement_day: 3, due_day: 18 })], -250000, 220000, [], [], 0), '2026-11-12');
    expect(bill).toMatchObject({ left: 0, paid: true });
  });

  it('the bank’s figure, given for this statement, is what it asks for; Copper’s stays alongside', async () => {
    const visa = card({ statement_day: 3, due_day: 18, bank_bill: '2026-11-03:512000' });
    const [bill] = await getCardBills(billDB([visa], -500000, 512000), '2026-11-12');
    expect(bill).toMatchObject({ amount: 512000, counted: 500000, bank: 512000, left: 0, paid: true });
    // Nothing paid yet: all of the bank's figure is left, though Copper's balance is less.
    const [unpaid] = await getCardBills(billDB([visa], -500000, 0), '2026-11-12');
    expect(unpaid).toMatchObject({ left: 512000, paid: false });
    // Given for an earlier statement: not this one's.
    const [next] = await getCardBills(billDB([visa], -500000, 0), '2026-12-12');
    expect(next).toMatchObject({ amount: 500000, bank: null });
  });

  it('no bill when nothing was owed at the statement', async () => {
    expect(await getCardBills(billDB([card({})], 0, 0), '2026-11-12')).toEqual([]);
    expect(await getCardBills(billDB([card({})], 2500, 0), '2026-11-12')).toEqual([]);
  });

  it('a missed due date shows as negative days; no due day, no due date', async () => {
    const [late] = await getCardBills(billDB([card({ statement_day: 3, due_day: 18 })], -100, 0), '2026-11-20');
    expect(late.daysUntilDue).toBe(-2);
    const [undated] = await getCardBills(billDB([card({ statement_day: 3, due_day: null })], -100, 0), '2026-11-20');
    expect(undated.dueDate).toBeNull();
    expect(undated.daysUntilDue).toBeNull();
  });

  it('on the statement day itself, the bill is still the previous one', async () => {
    const [bill] = await getCardBills(billDB([card({ statement_day: 3, due_day: 18 })], -100, 0), '2026-12-03');
    expect(bill.statementDate).toBe('2026-11-03');
  });

  it('lists the bill due soonest first, overdue before upcoming, no due day last', async () => {
    const cards = [
      card({ id: 'a', name: 'Alpha', statement_day: 3, due_day: 25 }), // due 25 Nov
      card({ id: 'b', name: 'Beta', statement_day: 3, due_day: null }), // no due day
      card({ id: 'c', name: 'Gamma', statement_day: 1, due_day: 10 }), // due 10 Nov: overdue
      card({ id: 'd', name: 'Delta', statement_day: 3, due_day: 18 }), // due 18 Nov
    ];
    const bills = await getCardBills(billDB(cards, -100, 0), '2026-11-12');
    expect(bills.map((b) => b.account.name)).toEqual(['Gamma', 'Delta', 'Alpha', 'Beta']);
  });

  // A 9,000 purchase on 20 Oct turned into 3 interest-free instalments of 3,000,
  // the first on the 3 Nov statement. The card owed 10,000 when that closed.
  const plan = {
    id: 'p1',
    card_id: 'cc1',
    transaction_id: 't1',
    principal_minor: 900_000,
    months: 3,
    rate_bp: 0,
    method: 'reducing',
    fee_minor: 0,
    first_statement: '2026-11-03',
    billed_through: '',
    created_at: '',
    settled_on: null,
    settle_fee_minor: null,
    statement_day: 3,
    card_name: 'Card',
    tx_date: '2026-10-20',
    tx_note: null,
    tx_amount: 900_000,
  };

  it('the bill is what the statement asks for: instalments not billed yet are left out', async () => {
    const [bill] = await getCardBills(
      billDB([card({ statement_day: 3, due_day: 18 })], -1_000_000, 0, [], [plan]),
      '2026-11-12',
    );
    // 10,000 owed − 6,000 of the plan still to come = 1,000 of other spending + the first 3,000.
    expect(bill.amount).toBe(400_000);
  });

  it('no bill when all that was owed is instalments still to come', async () => {
    const later = { ...plan, first_statement: '2026-12-03' };
    expect(await getCardBills(billDB([card({ statement_day: 3 })], -900_000, 0, [], [later]), '2026-11-12')).toEqual([]);
  });
});

describe('getCreditCardStatements with instalment plans', () => {
  it('a converted purchase counts only as the instalments its statements bill', async () => {
    const plan = {
      id: 'p1', card_id: 'cc1', transaction_id: 't1', principal_minor: 900_000, months: 3, rate_bp: 0,
      method: 'reducing', fee_minor: 0, first_statement: '2026-11-03', billed_through: '', created_at: '',
      settled_on: null, settle_fee_minor: null, statement_day: 3, card_name: 'Card', tx_date: '2026-10-20',
      tx_note: null, tx_amount: 900_000,
    };
    // Closed cycle 4 Oct–3 Nov: 10,000 of charges, 9,000 of them the converted purchase.
    const [s] = await getCreditCardStatements(
      fakeDB([card({ statement_day: 3, due_day: 18 })], { cc1: { closed: 1_000_000 } }, [plan]),
      '2026-11-12',
    );
    expect(s.statementBalance).toBe(400_000);
  });
});

describe('statementName', () => {
  it('names a cycle across two months by both', () => {
    expect(statementName('2026-09-23', 23)).toBe('August - September statement');
    expect(statementName('2026-01-15', 15)).toBe('December - January statement');
  });
  it('names a cycle that is (nearly) one month by that month', () => {
    expect(statementName('2026-10-01', 1)).toBe('September statement');
    expect(statementName('2026-09-30', 30)).toBe('September statement');
    expect(statementName('2026-11-30', 31)).toBe('November statement');
    expect(statementName('2026-02-28', 28)).toBe('February statement');
    expect(statementName('2026-10-03', 3)).toBe('September statement');
  });
});
