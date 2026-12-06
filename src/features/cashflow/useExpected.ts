import { useCallback, useEffect, useMemo, useState } from 'react';
import { useQuery } from '@/db/useQuery';
import { listAccounts, getAccountBalances } from '@/db/queries/accounts';
import { listRecurringRules } from '@/db/queries/recurring';
import { listCardPlans } from '@/db/queries/cardPlans';
import { autopayInsurance } from '@/db/queries/loans';
import { getCreditCardStatements, type StatementInfo } from '@/features/creditCards/statementEngine';
import type { Account } from '@/db/types';
import { addDays, toDateString } from '@/lib/dates';
import { expectedPayments, type ExpectedPayment } from './expected';

export interface Expected {
  /** Live accounts; null while loading. */
  accounts: Account[] | null;
  /** Each account's balance today; null while loading. */
  balances: Map<string, number> | null;
  /** Each card's latest statement; null while loading. */
  statements: StatementInfo[] | null;
  /** What's expected over the next `days`, soonest first; null while loading. */
  items: ExpectedPayment[] | null;
}

/**
 * Everything expectedPayments() needs, loaded in one place, and what it
 * expects over the next `days`. Cashflow's forecast and Transactions' Upcoming
 * (which leaves out card bills) both read it, so a new input is wired once.
 */
export function useExpected(days: number, priority?: 'first' | 'later'): Expected {
  // Loaded lazily: the same engine that adds repeating entries on their dates.
  const [rrule, setRrule] = useState<typeof import('rrule') | null>(null);
  useEffect(() => {
    let active = true;
    import('rrule').then((m) => {
      if (active) setRrule(m);
    });
    return () => {
      active = false;
    };
  }, []);

  // Remembered between visits, so what's expected shows at once on coming back.
  const accounts = useQuery(useCallback((d) => listAccounts(d), []), {
    deps: ['accounts'],
    cacheKey: 'accounts',
    priority,
  }).data;
  const balanceRows = useQuery(useCallback((d) => getAccountBalances(d), []), {
    deps: ['accounts', 'transactions'],
    cacheKey: 'account-balances',
    priority,
  }).data;
  const statements = useQuery(useCallback((d) => getCreditCardStatements(d), []), {
    deps: ['accounts', 'transactions', 'card_plans'],
    cacheKey: 'expected:statements',
    priority,
  }).data;
  const rules = useQuery(useCallback((d) => listRecurringRules(d), []), {
    deps: ['recurring_rules'],
    cacheKey: 'expected:rules',
    priority,
  }).data;
  const plans = useQuery(useCallback((d) => listCardPlans(d), []), {
    deps: ['card_plans', 'transactions', 'accounts'],
    cacheKey: 'card-plans',
    priority,
  }).data;
  const insurance = useQuery(useCallback((d) => autopayInsurance(d), []), {
    deps: ['accounts', 'transactions'],
    cacheKey: 'expected:insurance',
    priority,
  }).data;

  const balances = useMemo(
    () => (balanceRows ? new Map(balanceRows.map((b) => [b.account_id, b.balance_minor])) : null),
    [balanceRows],
  );

  const items = useMemo(() => {
    if (!accounts || !balances || !statements || !rules || !plans || !insurance || !rrule) return null;
    return expectedPayments({
      accounts,
      balances,
      rules,
      rrule,
      statements,
      plans,
      insurance,
      today: toDateString(),
      to: toDateString(addDays(new Date(), days)),
      horizon: days,
    }).sort((a, b) => a.date.localeCompare(b.date));
  }, [accounts, balances, statements, rules, plans, insurance, rrule, days]);

  return { accounts, balances, statements, items };
}
