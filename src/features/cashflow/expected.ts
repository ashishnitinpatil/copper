import type { Account, RecurringRule } from '@/db/types';
import type { RecurringTemplate } from '@/db/queries/recurring';
import type { CardPlanInfo } from '@/db/queries/cardPlans';
import { loanTerms } from '@/db/queries/loans';
import { dueOccurrences, upcomingOccurrences } from '@/features/recurring/frequencies';
import { getNextDueDate, type StatementInfo } from '@/features/creditCards/statementEngine';
import { planSchedule } from '@/features/creditCards/plans';
import { daysSincePayment, dueDatesBetween, splitPayment } from '@/features/loans/loanMath';

// Payments Copper expects but that aren't entries yet: repeating entries, card
// bills and the instalments due after them, and automatic loan payments. The
// Cashflow forecast and Transactions' Upcoming list both read them from here.

/** Where an expected payment is set up, to change it there. */
export type ExpectedSource =
  | { kind: 'recurring'; ruleId: string }
  | { kind: 'card-bill'; cardId: string }
  | { kind: 'instalments'; cardId: string }
  | { kind: 'loan'; loanId: string };

export interface ExpectedPayment {
  date: string;
  label: string;
  /** The account it leaves or reaches; null for a loan with no account to pay from. */
  accountId: string | null;
  currency: string;
  /** Signed, in minor units of `currency`. */
  amount: number;
  source: ExpectedSource;
  /** A loan payment's principal: what it takes off the loan. */
  principal?: number;
  /** A repeating entry's category and note, to show it as its entries are. */
  categoryId?: string | null;
  note?: string | null;
  /**
   * A repeating entry that asks first, due already and not yet added or
   * skipped: counted as of today (dated today), since it hasn't happened in
   * Copper yet. Upcoming lists these on their own, with Add and Skip.
   */
  waiting?: true;
}

export interface ExpectedInput {
  accounts: Account[];
  /** Each account's balance today. */
  balances: Map<string, number>;
  rules: RecurringRule[];
  /** rrule, loaded lazily; without it repeating entries are left out. */
  rrule: typeof import('rrule') | null;
  statements: StatementInfo[];
  plans: CardPlanInfo[];
  /** Each automatic loan's insurance, as a share of what's owed. */
  insurance: Map<string, number>;
  today: string;
  /** The last day to look at. */
  to: string;
  /** Days from today to `to` (card bills are due within it). */
  horizon: number;
}

/** What's expected after today up to `to`, in this order: repeating entries, card bills, instalments, loans. */
export function expectedPayments(input: ExpectedInput): ExpectedPayment[] {
  const { accounts, balances, rules, rrule, statements, plans, insurance, today, to, horizon } = input;
  const live = (id: string | null | undefined) => accounts.find((a) => a.id === id && !a.archived_at);
  const out: ExpectedPayment[] = [];

  if (rrule) {
    for (const rule of rules) {
      let tpl: RecurringTemplate;
      try {
        tpl = JSON.parse(rule.template_json);
      } catch {
        continue;
      }
      const acct = live(tpl.account_id);
      if (!acct) continue;
      let dates: string[];
      let waiting: string[] = [];
      try {
        // Past ones are already entries, unless the rule asks first and they're still waiting.
        dates = upcomingOccurrences(rrule, rule.rrule, today, to);
        if (tpl.ask && !rule.archived_at && rule.next_run_on <= today) waiting = dueOccurrences(rrule, rule, today).dates;
      } catch {
        continue;
      }
      const amount = tpl.kind === 'expense' ? -Math.abs(tpl.amount_minor) : Math.abs(tpl.amount_minor);
      for (const date of [...waiting, ...dates]) {
        const isWaiting = date <= today;
        out.push({
          ...(isWaiting ? { waiting: true as const } : {}),
          date: isWaiting ? today : date,
          label: tpl.note || `${tpl.kind === 'expense' ? '−' : '+'} Recurring`,
          accountId: acct.id,
          currency: acct.currency,
          amount,
          source: { kind: 'recurring', ruleId: rule.id },
          categoryId: tpl.category_id,
          note: tpl.note,
        });
      }
    }
  }

  // A card with no account to pay it from still has a bill: listed with none.
  for (const stmt of statements) {
    if (!live(stmt.account.id)) continue;
    if (stmt.daysUntilDue < 0 || stmt.daysUntilDue > horizon) continue;
    out.push({
      date: stmt.dueDate,
      label: `${stmt.account.name} payment due`,
      accountId: live(stmt.account.pay_from_account_id)?.id ?? null,
      currency: stmt.account.currency,
      amount: -stmt.statementBalance,
      source: { kind: 'card-bill', cardId: stmt.account.id },
    });
  }

  // Each statement bills a share of a plan: the bill above has the next one in
  // it; each later statement's is due on its own due date.
  const instalments = new Map<string, ExpectedPayment>();
  for (const plan of plans) {
    const card = live(plan.card_id);
    if (!card) continue;
    const shown = statements.find((s) => s.account.id === card.id)?.cycleEnd ?? today;
    for (const i of planSchedule(plan, plan.statement_day)) {
      if (i.statement <= shown) continue;
      const due = getNextDueDate(i.statement, card.due_day ?? plan.statement_day);
      if (due <= today || due > to) continue;
      const key = `${card.id}:${due}`;
      const cur = instalments.get(key) ?? {
        date: due,
        label: `${card.name} instalments`,
        accountId: live(card.pay_from_account_id)?.id ?? null,
        currency: card.currency,
        amount: 0,
        source: { kind: 'instalments', cardId: card.id } as const,
      };
      cur.amount -= i.principal + i.interest + i.fee;
      instalments.set(key, cur);
    }
  }
  out.push(...instalments.values());

  for (const loan of accounts) {
    if (loan.type !== 'loan' || loan.archived_at || !loan.loan_autopay_from || !loan.due_day) continue;
    const terms = loanTerms(loan);
    if (terms.payment <= 0) continue;
    let owed = Math.max(0, -(balances.get(loan.id) ?? loan.opening_balance_minor));
    for (const date of dueDatesBetween(today, to, loan.due_day)) {
      if (owed <= 0) break;
      const split = splitPayment(owed, terms, daysSincePayment(date, loan.due_day));
      const cover = Math.round(owed * (insurance.get(loan.id) ?? 0));
      owed -= split.principal;
      out.push({
        date,
        label: `${loan.name} payment`,
        accountId: live(loan.pay_from_account_id)?.id ?? null,
        currency: loan.currency,
        amount: -(split.principal + split.interest + cover),
        source: { kind: 'loan', loanId: loan.id },
        principal: split.principal,
      });
    }
  }
  return out;
}
