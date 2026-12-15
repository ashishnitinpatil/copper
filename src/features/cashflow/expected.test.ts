import { describe, expect, it } from 'vitest';
import * as rrule from 'rrule';
import type { Account, RecurringRule } from '@/db/types';
import { expectedPayments } from './expected';

const cash = { id: 'cash', name: 'Cash', type: 'cash', currency: 'INR', archived_at: null } as unknown as Account;
const rule = (ask: boolean, next: string): RecurringRule => ({
  id: 'cook',
  template_json: JSON.stringify({ account_id: 'cash', category_id: null, amount_minor: 3000, kind: 'expense', note: 'Cook', ask }),
  rrule: 'DTSTART:20261115T000000Z\nFREQ=MONTHLY;INTERVAL=1',
  next_run_on: next,
  last_run_on: null,
  archived_at: null,
  created_at: '2026-11-01',
});
const run = (r: RecurringRule) =>
  expectedPayments({
    accounts: [cash],
    balances: new Map(),
    rules: [r],
    rrule: rrule as unknown as typeof import('rrule'),
    statements: [],
    plans: [],
    insurance: new Map(),
    today: '2026-12-20',
    to: '2027-01-31',
    horizon: 42,
  }).map((e) => [e.date, e.amount, e.waiting ?? false]);

describe('expected payments from an entry that asks first', () => {
  it('counts the dates still waiting as of today, then the ones to come', () => {
    expect(run(rule(true, '2026-11-15'))).toEqual([
      ['2026-12-20', -3000, true],
      ['2026-12-20', -3000, true],
      ['2027-01-15', -3000, false],
    ]);
  });

  it('a rule that adds by itself has nothing waiting: its past dates are entries already', () => {
    expect(run(rule(false, '2027-01-15'))).toEqual([['2027-01-15', -3000, false]]);
  });
});
