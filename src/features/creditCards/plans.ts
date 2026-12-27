import type { CardPlan } from '@/db/types';
import { dueDateAfter, monthlyPayment, splitPayment } from '@/features/loans/loanMath';

// A card instalment plan (an EPP, or a loan on the card): the whole amount sits
// on the card's balance from the start — the credit is used — but each
// statement bills only one instalment of it, plus that month's interest. The
// interest works like a loan's: on what's still owed ("reducing", what a
// monthly rate on the card usually means) or on the amount converted ("flat").
// A balance transfer is billed another way: a share of the amount each month
// (3%, say) and the rest on the last statement, with no interest.

export interface Instalment {
  /** 1-based. */
  n: number;
  /** The statement that bills it. */
  statement: string;
  principal: number;
  interest: number;
  /** The processing fee, on the first statement — only for plans from before
   *  the fee went on the card when the plan starts (see feeAtStart). */
  fee: number;
  /** Settled early: everything left, billed at once, without interest. */
  settled?: boolean;
}

type PlanTerms = Pick<
  CardPlan,
  'principal_minor' | 'months' | 'rate_bp' | 'method' | 'fee_minor' | 'first_statement' | 'settled_on'
> &
  Partial<Pick<CardPlan, 'interest_upfront' | 'share_bp' | 'created_at'>>;

// Plans made from this moment on put the processing fee on the card when the
// plan starts, dated with its entry, as banks charge it. Older plans keep it on
// the first statement, where it may already have been added. created_at is a UTC
// timestamp, so this is one too (the start of 13 December 2026 in India).
const FEE_AT_START_FROM = '2026-12-12T18:30:00.000Z';

/** Whether the fee goes on the card when the plan starts. A plan not saved yet (no created_at) does. */
export const feeAtStart = (plan: Partial<Pick<CardPlan, 'created_at'>>) =>
  plan.created_at == null || plan.created_at >= FEE_AT_START_FROM;

/**
 * Whether the bank puts all the interest on the card when the plan starts (as
 * many do for flat-rate deals: the statement's deal amount includes it), rather
 * than each statement adding that month's.
 */
export const interestUpfront = (plan: Pick<CardPlan, 'method'> & Partial<Pick<CardPlan, 'interest_upfront'>>) =>
  plan.interest_upfront == null ? plan.method === 'flat' : plan.interest_upfront === 1;

/** The fixed monthly instalment (principal + interest); a balance transfer's monthly share. */
export function instalmentAmount(
  plan: Pick<CardPlan, 'principal_minor' | 'months' | 'rate_bp' | 'method'> & Partial<Pick<CardPlan, 'share_bp'>>,
): number {
  if (plan.share_bp) return Math.round((plan.principal_minor * plan.share_bp) / 10_000);
  return monthlyPayment(plan.method, plan.principal_minor, plan.rate_bp, plan.months);
}

/** Every instalment: one a statement, from the first, on the card's statement day. */
export function planSchedule(plan: PlanTerms, statementDay: number): Instalment[] {
  const payment = instalmentAmount(plan);
  const terms = { method: plan.method, rateBp: plan.rate_bp, principal: plan.principal_minor, payment };
  const out: Instalment[] = [];
  let owed = plan.principal_minor;
  // Flat: the last instalment brings the interest to the bank's figure (amount × rate × months).
  const flatInterest = plan.method === 'flat' ? Math.round((plan.principal_minor * plan.rate_bp * plan.months) / 120_000) : null;
  let interestSoFar = 0;
  for (let i = 0; i < plan.months && owed > 0; i++) {
    const statement = dueDateAfter(plan.first_statement, i, statementDay);
    const fee = i === 0 && !feeAtStart(plan) ? plan.fee_minor : 0;
    if (plan.settled_on && statement >= plan.settled_on) {
      out.push({ n: i + 1, statement, principal: owed, interest: 0, fee, settled: true });
      break;
    }
    // The last instalment takes whatever rounding left over (a balance transfer's: all the rest).
    const last = i === plan.months - 1;
    if (plan.share_bp) {
      out.push({ n: i + 1, statement, principal: last ? owed : Math.min(owed, payment), interest: 0, fee });
      owed -= out[out.length - 1].principal;
      continue;
    }
    const s = splitPayment(owed, terms);
    const principal = last ? owed : s.principal;
    const interest = last && flatInterest != null ? Math.max(0, flatInterest - interestSoFar) : s.interest;
    out.push({ n: i + 1, statement, principal, interest, fee });
    owed -= principal;
    interestSoFar += interest;
  }
  return out;
}

/**
 * What's on the card but still to be billed after the statement of `date`:
 * principal, and the interest of later instalments too when it all went on at
 * the start.
 */
export function unbilledAfter(plan: PlanTerms, statementDay: number, date: string): number {
  const upfront = interestUpfront(plan);
  return planSchedule(plan, statementDay)
    .filter((i) => i.statement > date)
    .reduce((sum, i) => sum + i.principal + (upfront ? i.interest : 0), 0);
}

/** The interest of the whole plan. */
export const totalInterest = (plan: PlanTerms, statementDay: number) =>
  planSchedule(plan, statementDay).reduce((sum, i) => sum + i.interest, 0);

/** "0.89% a month" ⇄ the yearly basis points the plan stores. */
export const monthlyRateToBp = (percentAMonth: number) => Math.round(percentAMonth * 12 * 100);
export const bpToMonthlyRate = (bp: number) => Number((bp / 12 / 100).toFixed(4));

export interface PlanProgress {
  /** Instalments on statements up to `today`. */
  billed: number;
  total: number;
  settled: boolean;
  /** The next statement with an instalment, if any are left. */
  next: string | null;
  /** On the card, still to come on statements (principal, plus interest when it went on at the start). */
  left: number;
}

/** Where a plan is on `today`. */
export function planProgress(plan: PlanTerms, statementDay: number, today: string): PlanProgress {
  const schedule = planSchedule(plan, statementDay);
  return {
    billed: schedule.filter((i) => i.statement <= today).length,
    total: schedule.length,
    settled: !!plan.settled_on,
    next: schedule.find((i) => i.statement > today)?.statement ?? null,
    left: unbilledAfter(plan, statementDay, today),
  };
}

/** "Instalments · 8 of 48" (with `billed`, "8 of 48 billed"), "Instalments · all 48 billed", "Instalments · settled". */
export function progressLabel(p: PlanProgress, billed = false): string {
  if (p.settled) return 'Instalments · settled';
  if (p.billed >= p.total) return `Instalments · all ${p.total} billed`;
  return `Instalments · ${p.billed} of ${p.total}${billed ? ' billed' : ''}`;
}

/** One plan in the list of all plans: where it is, and what's still to come. */
export interface PlanStanding {
  progress: PlanProgress;
  /** What a month bills: the instalment (a balance transfer's share); once settled, the rest, on its one statement. */
  monthly: number;
  /** On the card already, with an instalment still to come: counted in the totals. */
  running: boolean;
  /** Its entry is dated after today, so it isn't on the card yet. */
  startsLater: boolean;
  /** The statement with its last instalment. */
  endsOn: string | null;
  /** Interest and fees on statements still to come that aren't on the card yet. */
  costToCome: number;
}

export function planStanding(plan: PlanTerms & { tx_date?: string }, statementDay: number, today: string): PlanStanding {
  const schedule = planSchedule(plan, statementDay);
  const upfront = interestUpfront(plan);
  const ahead = schedule.filter((i) => i.statement > today);
  const progress = planProgress(plan, statementDay, today);
  const startsLater = !!plan.tx_date && plan.tx_date > today;
  const next = ahead[0];
  return {
    progress,
    running: !startsLater && progress.next !== null,
    startsLater,
    monthly: plan.settled_on ? (next ? next.principal + next.interest + next.fee : 0) : instalmentAmount(plan),
    endsOn: schedule.length ? schedule[schedule.length - 1].statement : null,
    // Interest put on at the start is on the card already, so it's in what's left.
    costToCome: ahead.reduce((n, i) => n + (upfront ? 0 : i.interest) + i.fee, 0),
  };
}

/** All running plans in one currency, added up. */
export interface PlansTotal {
  currency: string;
  count: number;
  /** On the cards, still to come on statements (as in each plan's "left"). */
  owed: number;
  monthly: number;
  costToCome: number;
  borrowed: number;
  /** When the last of them ends. */
  endsOn: string | null;
}

/** Running plans (on the card, some instalment still to come) added up per currency. */
export function plansTotals(
  plans: (PlanTerms & { statement_day: number; card_currency: string; tx_date?: string })[],
  today: string,
): PlansTotal[] {
  const out = new Map<string, PlansTotal>();
  for (const plan of plans) {
    const s = planStanding(plan, plan.statement_day, today);
    if (!s.running) continue;
    const t = out.get(plan.card_currency) ?? {
      currency: plan.card_currency, count: 0, owed: 0, monthly: 0, costToCome: 0, borrowed: 0, endsOn: null,
    };
    t.count += 1;
    t.owed += s.progress.left;
    t.monthly += s.monthly;
    t.costToCome += s.costToCome;
    t.borrowed += plan.principal_minor;
    if (s.endsOn && (!t.endsOn || s.endsOn > t.endsOn)) t.endsOn = s.endsOn;
    out.set(plan.card_currency, t);
  }
  // Amounts in different currencies don't compare: the one with most plans first.
  return [...out.values()].sort((a, b) => b.count - a.count || a.currency.localeCompare(b.currency));
}
