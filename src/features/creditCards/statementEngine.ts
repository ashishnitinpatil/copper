import type { DB } from '@/db/wasm';
import type { Account } from '@/db/types';
import { toDateString } from '@/lib/dates';
import { listCardPlans, type CardPlanInfo } from '@/db/queries/cardPlans';
import { feeAtStart, interestUpfront, planSchedule, totalInterest, unbilledAfter } from './plans';
import { dueDateAfter } from '@/features/loans/loanMath';

export interface StatementInfo {
  account: Account;
  cycleStart: string;
  cycleEnd: string;
  statementBalance: number;
  dueDate: string;
  daysUntilDue: number;
  isPastDue: boolean;
}

export async function getCreditCardStatements(
  db: DB,
  today?: string,
): Promise<StatementInfo[]> {
  const todayStr = today ?? toDateString();
  const todayDate = new Date(todayStr + 'T00:00:00');

  const cards = await db.execO<Account>(
    `SELECT * FROM accounts WHERE type = 'credit_card' AND archived_at IS NULL AND statement_day IS NOT NULL`,
  );

  const results: StatementInfo[] = [];
  const plans = cards.length ? await listCardPlans(db) : [];

  for (const card of cards) {
    const stDay = card.statement_day!;
    const dueDay = card.due_day ?? stDay;

    const open = getCycleDates(todayDate, stDay);
    const closedEnd = dayBefore(open.cycleStart);
    const closed = getCycleDates(new Date(closedEnd + 'T00:00:00'), stDay);

    // The closed statement: what it billed and what's gone in since, counted
    // exactly as To do and Pay bill count it (latestBill).
    const cardPlans = plans.filter((p) => p.card_id === card.id);
    const latest = await latestBill(db, card, cardPlans, todayStr);
    const closedBill = Math.max(0, latest.amount);
    // The open cycle's bill so far is its charges less refunds.
    const rows = await db.execO<{ open: number }>(
      `SELECT COALESCE(SUM(CASE WHEN occurred_on >= ? AND occurred_on <= ? AND (
         (amount_minor < 0 AND kind IN ('expense', 'transfer')) OR (amount_minor > 0 AND kind = 'income')
       ) THEN -amount_minor END), 0) AS open
       FROM transactions WHERE account_id = ?`,
      [open.cycleStart, open.cycleEnd, card.id],
    );
    // An entry paid in instalments bills one instalment a statement, not all at once.
    const openSum = (rows[0]?.open ?? 0) + planCycleShare(cardPlans, open.cycleStart, open.cycleEnd, todayStr);
    // The closed statement stays up until payments cover it; anything paid over
    // it counts toward the open cycle.
    const showClosed = latest.left > 0;
    const { cycleStart, cycleEnd } = showClosed ? closed : open;
    const statementBalance = showClosed
      ? latest.left
      : Math.max(0, openSum - Math.max(0, latest.paidSoFar - closedBill));
    const dueDate = getNextDueDate(cycleEnd, dueDay);

    const dueDateObj = new Date(dueDate + 'T00:00:00');
    const diffMs = dueDateObj.getTime() - todayDate.getTime();
    const daysUntilDue = Math.ceil(diffMs / 86400000);

    results.push({
      account: card,
      cycleStart,
      cycleEnd,
      statementBalance,
      dueDate,
      daysUntilDue,
      isPastDue: daysUntilDue < 0,
    });
  }

  return results;
}

/**
 * How a cycle's bill differs from its entries because of instalment plans: an
 * entry converted in the cycle is billed only in instalments (take its amount
 * out, and the interest put on with it up front), and each instalment the
 * cycle's statement bills goes in — with its interest (when that wasn't put on
 * up front, only while it's still to come: once added, it's an entry) and fee.
 */
function planCycleShare(plans: CardPlanInfo[], start: string, end: string, today: string): number {
  let share = 0;
  for (const plan of plans) {
    const upfront = interestUpfront(plan);
    if (plan.tx_date >= start && plan.tx_date <= end) {
      share -= plan.principal_minor + (upfront ? totalInterest(plan, plan.statement_day) : 0);
      // The fee goes on with the entry; until that day comes, it isn't an entry yet.
      if (feeAtStart(plan) && plan.tx_date > today) share += plan.fee_minor;
    }
    for (const i of planSchedule(plan, plan.statement_day)) {
      if (i.statement < start || i.statement > end) continue;
      share += i.principal;
      if (upfront) share += i.interest;
      if (i.statement > today) share += (upfront ? 0 : i.interest) + i.fee;
    }
  }
  return share;
}

/** The day a card's latest statement closed, on or before `today`. */
export function lastStatementDate(statementDay: number, today: string = toDateString()): string {
  return dayBefore(getCycleDates(new Date(today + 'T00:00:00'), statementDay).cycleStart);
}

function getCycleDates(today: Date, statementDay: number): { cycleStart: string; cycleEnd: string } {
  const y = today.getFullYear();
  const m = today.getMonth();
  const dayOfMonth = today.getDate();

  let cycleEndDate: Date;
  if (dayOfMonth <= statementDay) {
    cycleEndDate = clampToMonth(y, m, statementDay);
  } else {
    cycleEndDate = clampToMonth(y, m + 1, statementDay);
  }

  const prevMonthEnd = clampToMonth(cycleEndDate.getFullYear(), cycleEndDate.getMonth() - 1, statementDay);
  const cycleStartDate = new Date(prevMonthEnd);
  cycleStartDate.setDate(prevMonthEnd.getDate() + 1);

  return {
    cycleStart: toDateString(cycleStartDate),
    cycleEnd: toDateString(cycleEndDate),
  };
}

function dayBefore(date: string): string {
  const d = new Date(date + 'T00:00:00');
  d.setDate(d.getDate() - 1);
  return toDateString(d);
}

function clampToMonth(year: number, month: number, day: number): Date {
  const d = new Date(year, month, day);
  if (d.getMonth() !== ((month % 12) + 12) % 12) {
    return new Date(year, month + 1, 0);
  }
  return d;
}

/** When the bill of the statement closing on `statement` is due. */

export function getNextDueDate(cycleEnd: string, dueDay: number): string {
  const endDate = new Date(cycleEnd + 'T00:00:00');
  let dueDate: Date;
  if (dueDay > endDate.getDate()) {
    dueDate = clampToMonth(endDate.getFullYear(), endDate.getMonth(), dueDay);
  } else {
    dueDate = clampToMonth(endDate.getFullYear(), endDate.getMonth() + 1, dueDay);
  }
  return toDateString(dueDate);
}

export interface CardBill {
  account: Account;
  /** The day the latest statement closed. */
  statementDate: string;
  /** When that statement's payment is due; null when the card has no due day. */
  dueDate: string | null;
  daysUntilDue: number | null;
  /** Payments (transfers into the card) after the statement closed, up to its due date, cover it. */
  paid: boolean;
  /** What the statement asks for: the bank's figure when it was given, else Copper's. */
  amount: number;
  /**
   * Copper's own figure: the card's balance when the statement closed, less
   * the part of instalment plans still to be billed. Right as long as every
   * entry and instalment plan on the card is in Copper.
   */
  counted: number;
  /** The statement as the bank billed it, when the person gave it (Account.bank_bill). */
  bank: number | null;
  /** Paid into the card since the statement closed, up to its due date. */
  paidSoFar: number;
  /** Still to pay on it: never more than the card owes now (a refund since covers some). */
  left: number;
}

/** The bank's figure for the statement closing on `statementDate`, if given for that one. */
export function bankFigure(card: Pick<Account, 'bank_bill'>, statementDate: string): number | null {
  const [date, minor] = (card.bank_bill ?? '').split(':');
  return date === statementDate && minor ? Number(minor) : null;
}

/** The value stored for a bank figure: '' clears it. */
export const bankBillValue = (statementDate: string, minor: number | null) =>
  minor === null ? '' : `${statementDate}:${minor}`;

/**
 * A card's latest statement: what it billed and what's been paid on it. Owed
 * is everything up to the day it closed — a balance carried over from before
 * included, as banks bill it — less what instalment plans haven't billed yet.
 * Payments are transfers into the card after it closed, up to the due date (one
 * scheduled ahead counts too). Refunds and cashback aren't payments: they
 * lower what's owed, but the bank still expects a payment.
 */
async function latestBill(db: DB, card: Account, plans: CardPlanInfo[], today: string) {
  const statementDate = dayBefore(getCycleDates(new Date(today + 'T00:00:00'), card.statement_day!).cycleStart);
  const dueDate = card.due_day ? getNextDueDate(statementDate, card.due_day) : null;
  const payBy = dueDate && dueDate > today ? dueDate : today;
  const [row] = await db.execO<{ owed: number; paid: number; now: number }>(
    `SELECT ? + COALESCE(SUM(CASE WHEN occurred_on <= ? AND (? = '' OR occurred_on >= ?) THEN amount_minor END), 0) AS owed,
            COALESCE(SUM(CASE WHEN kind = 'transfer' AND amount_minor > 0 AND occurred_on > ? AND occurred_on <= ? THEN amount_minor END), 0) AS paid,
            ? + COALESCE(SUM(CASE WHEN occurred_on <= ? AND (? = '' OR occurred_on >= ?) THEN amount_minor END), 0) AS now
     FROM transactions WHERE account_id = ?`,
    [
      card.opening_balance_minor, statementDate, card.starts_on, card.starts_on,
      statementDate, payBy,
      card.opening_balance_minor, payBy, card.starts_on, card.starts_on,
      card.id,
    ],
  );
  const notYetBilled = plans
    .filter((p) => p.card_id === card.id && p.tx_date <= statementDate)
    .reduce((sum, p) => sum + unbilledAfter(p, p.statement_day, statementDate), 0);
  const counted = -(row?.owed ?? 0) - notYetBilled;
  const bank = bankFigure(card, statementDate);
  const amount = bank ?? counted;
  const paidSoFar = row?.paid ?? 0;
  // Never more than the card owes now (by the due date): a refund after the
  // statement, or the whole card paid off, covers the rest of it too. With the
  // bank's figure, the card owes what the bank added that Copper hasn't too.
  const owedNow = (row ? -row.now : 0) + (amount - counted);
  const left = Math.max(0, Math.min(amount - paidSoFar, owedNow));
  return { statementDate, dueDate, counted, bank, amount, paidSoFar, left };
}

/**
 * Each card's latest bill, and what's left to pay on it. A card that owed
 * nothing at its statement has none, unless `all` asks for every card with a
 * statement day (for the bank's figure, when Copper missed what the bank billed).
 */
export async function getCardBills(db: DB, today: string = toDateString(), all = false): Promise<CardBill[]> {
  const todayDate = new Date(today + 'T00:00:00');
  const cards = await db.execO<Account>(
    `SELECT * FROM accounts WHERE type = 'credit_card' AND archived_at IS NULL AND statement_day IS NOT NULL
     ORDER BY name`,
  );
  const bills: CardBill[] = [];
  const plans = cards.length ? await listCardPlans(db) : [];
  for (const card of cards) {
    const b = await latestBill(db, card, plans, today);
    if (b.amount <= 0 && !all) continue;
    bills.push({
      ...b,
      account: card,
      daysUntilDue: b.dueDate
        ? Math.round((new Date(b.dueDate + 'T00:00:00').getTime() - todayDate.getTime()) / 86400000)
        : null,
      paid: b.left === 0,
    });
  }
  // Soonest due first (an overdue bill has the earliest date); no due day last.
  return bills.sort(
    (a, b) =>
      (a.dueDate ?? '9999').localeCompare(b.dueDate ?? '9999') || a.account.name.localeCompare(b.account.name),
  );
}

/**
 * A statement named by the months its spending fell in, as people write it on
 * the payment: "August - September statement" for one closing on 23 Sep, or
 * "September statement" when the cycle is (all but a few days of) one month.
 */
export function statementName(statementDate: string, statementDay: number): string {
  const end = new Date(statementDate + 'T00:00:00');
  const start = new Date(dueDateAfter(statementDate, -1, statementDay) + 'T00:00:00');
  start.setDate(start.getDate() + 1);
  const month = (d: Date) => d.toLocaleDateString(undefined, { month: 'long' });
  const lastOfStart = new Date(start.getFullYear(), start.getMonth() + 1, 0).getDate();
  // A few days at either end don't make it a two-month statement.
  const FEW = 3;
  if (start.getMonth() === end.getMonth() || end.getDate() <= FEW) return `${month(start)} statement`;
  if (lastOfStart - start.getDate() + 1 <= FEW) return `${month(end)} statement`;
  return `${month(start)} - ${month(end)} statement`;
}
