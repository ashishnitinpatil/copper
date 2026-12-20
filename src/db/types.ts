export type AccountType = 'cash' | 'bank' | 'credit_card' | 'wallet' | 'loan' | 'other';
export type CategoryKind = 'expense' | 'income';
export type TransactionKind = 'expense' | 'income' | 'transfer';
export type ReviewReason =
  | 'duplicate'
  | 'outlier'
  | 'future_dated'
  | 'stale'
  | 'empty_category'
  | 'category_spike';
export type ReviewStatus = 'open' | 'dismissed' | 'resolved';
export type BudgetPeriod = 'monthly';

export interface Account {
  id: string;
  name: string;
  type: AccountType;
  currency: string;
  opening_balance_minor: number;
  is_main: number;
  include_in_total: number;
  credit_limit_minor: number | null;
  statement_day: number | null;
  due_day: number | null;
  pay_from_account_id: string | null;
  /** A loan's terms, from its papers: amount borrowed, yearly interest rate in
   *  basis points (8.5% = 850), length in months, and the monthly payment. */
  loan_principal_minor: number | null;
  loan_rate_bp: number | null;
  /** 'flat' charges interest on the amount borrowed; anything else, on what's still owed. */
  loan_interest_method: string | null;
  loan_term_months: number | null;
  loan_payment_minor: number | null;
  /** Payments are added automatically on due dates after this date (null: off). */
  loan_autopay_from: string | null;
  color: string | null;
  icon: string | null;
  starts_on: string;
  archived_at: string | null;
  created_at: string;
  /** A card's statement as the bank billed it, "2026-12-23:4500000" (statement
   *  date and amount in minor units, one value so two devices can't mix them);
   *  '' when not given. Only the statement with that date uses it. */
  bank_bill: string;
}

export interface Category {
  id: string;
  parent_id: string | null;
  name: string;
  kind: CategoryKind;
  icon: string | null;
  color: string | null;
  sort_order: number;
  archived_at: string | null;
  created_at: string;
}

export interface Transaction {
  id: string;
  account_id: string;
  category_id: string | null;
  amount_minor: number;
  kind: TransactionKind;
  transfer_peer_id: string | null;
  /** On a loan payment's interest: the outgoing leg of the payment's transfer. */
  payment_of: string | null;
  /** Which part of the payment: 'insurance' for insurance and fees; interest otherwise. */
  payment_part?: string | null;
  occurred_on: string;
  note: string | null;
  recurring_id: string | null;
  created_at: string;
}

export interface RecurringRule {
  id: string;
  template_json: string;
  rrule: string;
  next_run_on: string;
  last_run_on: string | null;
  archived_at: string | null;
  created_at: string;
}

export interface Budget {
  id: string;
  category_id: string;
  period: BudgetPeriod;
  amount_minor: number;
  currency: string;
  starts_on: string;
  archived_at: string | null;
  created_at: string;
}

export interface Tag {
  id: string;
  name: string;
  color: string | null;
  icon: string | null;
  /** Optional date range — a tag with a range presents as a trip/event. */
  starts_on: string | null;
  ends_on: string | null;
  /** Optional spending target, in `currency`. */
  budget_minor: number | null;
  currency: string;
  archived_at: string | null;
  created_at: string;
}

export interface ReviewFlag {
  id: string;
  transaction_id: string;
  related_transaction_id: string | null;
  reason: ReviewReason;
  score: number;
  status: ReviewStatus;
  created_at: string;
  resolved_at: string | null;
}

/** The kinds of records the audit trail tracks. */
export type ChangeEntity =
  | 'transaction'
  | 'account'
  | 'category'
  | 'tag'
  | 'budget'
  | 'recurring';
export type ChangeOp = 'insert' | 'update' | 'delete';

/** Parsed shape of `change_log.diff` (stored as JSON text). */
export type ChangeDiff =
  | { after: Record<string, unknown> }
  | { before: Record<string, unknown>; merged_into?: string }
  | { changes: Record<string, { old: unknown; new: unknown }> };

export interface ChangeLogEntry {
  id: string;
  entity: ChangeEntity;
  entity_id: string;
  op: ChangeOp;
  site_id: string;
  at: string;
  /** JSON-encoded `ChangeDiff`. */
  diff: string;
  batch_id: string | null;
  source: string | null;
}

export interface Device {
  site_id: string;
  name: string;
  /** First name of the Google account signed in on this device ('' if never). */
  person: string;
  last_seen: string;
  /** Set once a reset replaced this identity (see retireDevice). */
  retired_at: string;
}

/** Part of a card's balance paid back in monthly instalments (see schema.ts). */
export interface CardPlan {
  id: string;
  card_id: string;
  transaction_id: string;
  principal_minor: number;
  months: number;
  /** Yearly, in basis points: 0.89% a month is 1068. */
  rate_bp: number;
  method: 'reducing' | 'flat';
  fee_minor: number;
  /** The statement that bills the first instalment. */
  first_statement: string;
  /** The last statement whose interest (and fee) entries were added; '' for none. */
  billed_through: string;
  created_at: string;
  settled_on: string | null;
  settle_fee_minor: number | null;
  /** 1: all the interest goes on the card when the plan starts; 0: each statement's; null: by method (flat → 1). */
  interest_upfront: number | null;
  /** A balance transfer: each statement bills this share of the amount (300 is 3%), the last one the rest; null: equal instalments. */
  share_bp: number | null;
  /**
   * Part of a statement's balance converted, not one entry (transaction_id ''):
   * the date that statement closed. Its bill asks for that much less; the
   * instalments start on the next one.
   */
  converted_on: string | null;
}
