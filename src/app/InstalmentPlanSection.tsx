import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { CalendarClock } from 'lucide-react';
import { Button } from '@/components/ui/Button';
import { Input, Select } from '@/components/ui/Input';
import { DateField } from '@/components/ui/DateField';
import { useDB } from '@/db/DBProvider';
import { useQuery } from '@/db/useQuery';
import type { Account } from '@/db/types';
import {
  createCardPlan,
  deleteCardPlan,
  getConversion,
  getPlanForTransaction,
  settleCardPlan,
  updateCardPlan,
  type CardPlanInfo,
} from '@/db/queries/cardPlans';
import {
  bpToMonthlyRate,
  feeAtStart,
  instalmentAmount,
  interestUpfront,
  monthlyRateToBp,
  planProgress,
  planSchedule,
  progressLabel,
  unbilledAfter,
} from '@/features/creditCards/plans';
import { dueDateAfter, nextDueDate } from '@/features/loans/loanMath';
import { formatMoney, fromMinor, parseAmount } from '@/lib/money';
import { parseDateString, toDateString } from '@/lib/dates';

/** Shown by a dialog whose Save was pressed with the plan form half filled. */
export function PlanIncomplete() {
  return (
    <p role="alert" className="text-xs text-danger">
      The instalment plan isn’t complete. Finish it, or choose “Don’t pay in instalments”.
    </p>
  );
}

export interface PendingPlan {
  /** False while the form is incomplete: Save waits rather than drop it. */
  valid: boolean;
  save: () => Promise<void>;
}

interface Props {
  /** The card the entry is on. */
  card: Account;
  /** The entry on the card: a purchase, or the card's side of a transfer out. */
  transactionId: string;
  /** What it took off the card, positive. */
  amount: number;
  /** The entry's date. */
  date: string;
  /**
   * The plan being started or changed, saved by the dialog's own Save after
   * the entry (null while no plan form is open). One Save for both: two made
   * people unsure whether skipping one lost the other.
   */
  onPending: (plan: PendingPlan | null) => void;
  /** Open with the plan form showing (for an entry with no plan yet). */
  startEditing?: boolean;
  /**
   * Part of a statement converted, not an entry (transactionId ''): `date` is
   * the day that statement closed, `amount` the most that can be converted.
   */
  convertedOn?: string;
  /** What a new plan's amount starts at, when not `amount` (a conversion: the statement's bill). */
  suggested?: number;
}

const shortDate = (s: string) =>
  parseDateString(s).toLocaleDateString(undefined, { day: 'numeric', month: 'short', year: 'numeric' });

/** "₹1,000.00 a month", or a balance transfer's "₹270.00 a month for 11 months, then ₹6,030.00". */
function paymentsText(terms: Parameters<typeof planSchedule>[0], statementDay: number, money: (n: number) => string) {
  const each = `${money(instalmentAmount(terms))} a month`;
  const schedule = planSchedule(terms, statementDay);
  const last = schedule[schedule.length - 1];
  if (!terms.share_bp || !last || last.settled || schedule.length < 2) return each;
  return `${each} for ${schedule.length - 1} months, then ${money(last.principal)}`;
}

/**
 * Deleting an entry ends its instalment plan too (interest and fees already
 * added stay), so the edit dialogs ask once first. `entryId` is the entry while
 * its dialog is open (undefined when closed), so each opening asks afresh.
 */
export function usePlanDeleteWarning(entryId: string | undefined) {
  const plan = useQuery(
    useCallback((d) => (entryId ? getPlanForTransaction(d, entryId) : Promise.resolve(null)), [entryId]),
    { deps: ['card_plans'] },
  ).data;
  const [confirming, setConfirming] = useState(false);
  const [askedFor, setAskedFor] = useState(entryId);
  if (askedFor !== entryId) {
    setAskedFor(entryId);
    setConfirming(false);
  }
  // A settled plan has nothing left to bill: nothing to warn about.
  const live = plan && !plan.settled_on ? plan : null;
  return {
    /** True when this delete should only show the warning. */
    holdDelete: () => {
      if (!live || confirming) return false;
      setConfirming(true);
      return true;
    },
    confirming,
    warning: confirming && live && (
      <p role="alert" className="rounded-lg border border-danger/40 bg-danger/10 px-3 py-2 text-xs text-danger">
        This entry is being paid in instalments. Deleting it ends the plan: what’s left stops showing on{' '}
        {live.card_name}’s bills. Interest and fees already added stay as entries.
      </p>
    ),
  };
}

/**
 * On a card entry's edit dialog: pay it back in monthly instalments (an EPP, or
 * a loan on the card), and later see how far along it is, change it, or settle
 * the rest early.
 */
export function InstalmentPlanSection({ card, transactionId, amount, date, onPending, startEditing, convertedOn, suggested }: Props) {
  const cardId = card.id;
  const planQ = useQuery(
    useCallback(
      (d) => (convertedOn ? getConversion(d, cardId, convertedOn) : getPlanForTransaction(d, transactionId)),
      [transactionId, cardId, convertedOn],
    ),
    { deps: ['card_plans', 'transactions', 'accounts'] },
  );
  const [mode, setMode] = useState<'idle' | 'edit' | 'settle'>(startEditing ? 'edit' : 'idle');
  const plan = planQ.data;
  if (planQ.loading && plan == null) return null;

  if (!card.statement_day) {
    return (
      <p className="rounded-lg border border-slate-800 px-3 py-2 text-xs text-slate-500">
        Paying this back in instalments? Add {card.name}’s statement day in Accounts first.
      </p>
    );
  }

  return (
    <div className="space-y-3 rounded-lg border border-slate-800 bg-slate-900/60 p-3">
      {plan && mode !== 'edit' ? (
        <PlanSummary plan={plan} currency={card.currency} />
      ) : mode === 'idle' ? (
        <div className="flex items-center justify-between gap-3">
          <p className="text-xs text-slate-400">
            {convertedOn
              ? 'Did you turn some or all of this statement into monthly instalments? Add the plan.'
              : 'Converted to monthly instalments (EPP), a balance transfer, or a loan on the card?'}
          </p>
          <Button size="sm" variant="secondary" onClick={() => setMode('edit')}>
            <CalendarClock className="h-4 w-4" />
            Pay in instalments…
          </Button>
        </div>
      ) : null}

      {mode === 'edit' && (
        <PlanForm
          card={card}
          transactionId={transactionId}
          amount={amount}
          date={date}
          plan={plan}
          convertedOn={convertedOn}
          suggested={suggested}
          onPending={onPending}
          onDone={() => setMode('idle')}
        />
      )}
      {mode === 'settle' && plan && <SettleForm plan={plan} currency={card.currency} onDone={() => setMode('idle')} />}

      {plan && mode === 'idle' && (
        <div className="flex flex-wrap gap-2">
          <Button size="sm" variant="secondary" onClick={() => setMode('edit')}>
            Change plan
          </Button>
          {!plan.settled_on && (
            <Button size="sm" variant="secondary" onClick={() => setMode('settle')}>
              Settle the rest…
            </Button>
          )}
        </div>
      )}
    </div>
  );
}

function PlanSummary({ plan, currency }: { plan: CardPlanInfo; currency: string }) {
  const { left, next, ...progress } = planProgress(plan, plan.statement_day, toDateString());
  const money = (n: number) => formatMoney(n, currency);
  return (
    <div className="space-y-1">
      <div className="flex items-center gap-2 text-sm font-medium text-slate-100">
        <CalendarClock className="h-4 w-4 text-brand-400" />
        {progressLabel({ left, next, ...progress }, true)}
      </div>
      <p className="text-xs text-slate-400">
        {plan.share_bp
          ? `${paymentsText(plan, plan.statement_day, money)} · ${plan.share_bp / 100}% a month`
          : `${money(instalmentAmount(plan))} a month for ${plan.months} months`}
        {plan.rate_bp > 0
          ? ` · ${bpToMonthlyRate(plan.rate_bp)}% a month ${plan.method === 'flat' ? 'flat' : 'on what’s left'}`
          : ' · no interest'}
        {plan.fee_minor > 0 ? ` · ${money(plan.fee_minor)} fee` : ''}
        {plan.rate_bp > 0 && interestUpfront(plan) ? ' · interest added at the start' : ''}
      </p>
      <p className="text-xs text-slate-400">
        {left > 0 ? (
          <>
            <span className="font-medium text-slate-200">{money(left)}</span> still to be billed
            {next ? ` · next on the ${shortDate(next)} statement` : ''}
          </>
        ) : (
          'All billed.'
        )}
      </p>
    </div>
  );
}

function PlanForm({
  card,
  transactionId,
  amount,
  date,
  plan,
  onPending,
  onDone,
  convertedOn,
  suggested,
}: Props & { plan: CardPlanInfo | null; onDone: () => void }) {
  const db = useDB();
  const currency = card.currency;
  const statementDay = card.statement_day!;
  const today = toDateString();
  // The statement the entry lands on, and the two after it.
  const firstChoices = useMemo(() => {
    // A statement converted after it closed: its instalments start on the next one.
    const first = convertedOn ? dueDateAfter(date, 1, statementDay) : nextDueDate(date, statementDay);
    return [0, 1, 2].map((n) => dueDateAfter(first, n, statementDay));
  }, [date, statementDay, convertedOn]);

  const [principalInput, setPrincipalInput] = useState(
    String(fromMinor(plan?.principal_minor ?? suggested ?? amount, currency)),
  );
  const [monthsInput, setMonthsInput] = useState(String(plan?.months ?? 12));
  const [rateUnit, setRateUnit] = useState<'month' | 'year'>('month');
  const [rateInput, setRateInput] = useState(plan ? String(bpToMonthlyRate(plan.rate_bp)) : '0');
  const [method, setMethod] = useState<'reducing' | 'flat'>(plan?.method ?? 'reducing');
  // A balance transfer: a share of the amount each month, the rest at the end, no interest.
  const [byShare, setByShare] = useState(!!plan?.share_bp);
  const [shareInput, setShareInput] = useState(plan?.share_bp ? String(plan.share_bp / 100) : '3');
  const [feeInput, setFeeInput] = useState(plan?.fee_minor ? String(fromMinor(plan.fee_minor, currency)) : '');
  const [first, setFirst] = useState(plan?.first_statement ?? firstChoices[0]);
  // Unset: ticked while no statement has closed since the entry (its charges
  // can't be in Copper yet); left off for an older one, whose may be.
  const [addPastChoice, setAddPast] = useState<boolean | null>(null);
  // null: follow the method (flat plans usually have all their interest put on at the start).
  const [upfrontChoice, setUpfrontChoice] = useState<boolean | null>(plan ? interestUpfront(plan) : null);
  const [busy, setBusy] = useState(false);

  const principal = parseAmount(principalInput, currency);
  const months = Math.floor(Number(monthsInput));
  const rateNumber = byShare ? 0 : Number(rateInput || 0);
  const shareNumber = Number(shareInput);
  const shareBp = byShare ? Math.round(shareNumber * 100) : null;
  const rateBp = rateUnit === 'month' ? monthlyRateToBp(rateNumber) : Math.round(rateNumber * 100);
  const fee = feeInput ? parseAmount(feeInput, currency) : 0;
  const valid =
    !!principal && principal > 0 && principal <= amount && months >= 1 && months <= 120 &&
    Number.isFinite(rateNumber) && rateNumber >= 0 && fee != null && fee >= 0 &&
    (shareBp == null || (shareBp > 0 && shareBp <= 10_000));

  const terms = valid
    ? {
        principal_minor: principal!,
        months,
        rate_bp: rateBp,
        method,
        fee_minor: fee!,
        first_statement: first,
        settled_on: null,
        share_bp: shareBp,
        created_at: plan?.created_at,
      }
    : null;
  const upfront = upfrontChoice ?? method === 'flat';
  const schedule = terms ? planSchedule(terms, statementDay) : [];
  const totalInterest = schedule.reduce((n, i) => n + i.interest, 0);
  // A new plan for an entry from a while back: the bank has charged some of it
  // already. That may be in Copper some other way, so it's only added on request.
  const pastStatements = !plan ? schedule.filter((i) => i.statement <= today) : [];
  const upfrontCharged = !plan && upfront && totalInterest > 0 && date <= today;
  // The fee goes on the card when the plan starts: charged already, for an entry dated today or before.
  const pastFee = !plan && fee != null && fee > 0 && date <= today;
  // A conversion's fee and interest go on the day it's saved: none are charged yet.
  const pastCharges =
    !convertedOn && (upfrontCharged || pastFee || (!upfront && pastStatements.some((i) => i.interest > 0)));
  const skipThrough = [date, ...pastStatements.map((i) => i.statement)].sort().pop()!;
  const addPast = addPastChoice ?? pastStatements.length === 0;
  const money = (n: number) => formatMoney(n, currency);

  // Saved by the dialog's Save (see Props.onPending), with whatever the form holds then.
  const save = async () => {
    if (!terms) return;
    if (plan) {
      await updateCardPlan(db, plan.id, terms);
    } else {
      await createCardPlan(db, {
        ...terms,
        card_id: card.id,
        transaction_id: transactionId,
        interest_upfront: upfront ? 1 : 0,
        billedThrough: pastCharges && !addPast ? skipThrough : '',
        converted_on: convertedOn ?? null,
      });
    }
  };
  const saveRef = useRef(save);
  saveRef.current = save;
  const ready = !!terms;
  useEffect(() => {
    onPending({ valid: ready, save: () => saveRef.current() });
  }, [ready, onPending]);
  useEffect(() => () => onPending(null), [onPending]);

  const remove = async () => {
    if (!plan) return;
    setBusy(true);
    try {
      await deleteCardPlan(db, plan.id);
      onDone();
    } finally {
      setBusy(false);
    }
  };

  return (
    <div className="space-y-3">
      <p className="text-xs text-slate-400">
        {convertedOn
          ? `The amount you convert comes off this statement’s bill. Each later statement then bills one instalment. What you owe on the card stays the same, spread over more months; any fee or interest is added when it’s charged.`
          : 'The whole amount stays on the card as this one entry; no entries are added for the instalments. Each bill just asks for that month’s share. Change this entry later and the plan follows it.'}
      </p>
      <div className="grid grid-cols-2 gap-3">
        <Input
          label="Amount converted"
          inputMode="decimal"
          value={principalInput}
          onChange={(e) => setPrincipalInput(e.target.value)}
        />
        <Input label="Months" inputMode="numeric" value={monthsInput} onChange={(e) => setMonthsInput(e.target.value)} />
      </div>
      <Select label="Billed as" value={byShare ? 'share' : 'equal'} onChange={(e) => setByShare(e.target.value === 'share')}>
        <option value="equal">Equal monthly instalments</option>
        <option value="share">Balance transfer: a share a month</option>
      </Select>
      {byShare ? (
        <Input
          label="Each month (% of the amount)"
          inputMode="decimal"
          value={shareInput}
          onChange={(e) => setShareInput(e.target.value)}
        />
      ) : (
        <div className="space-y-3">
          <div className="grid grid-cols-2 gap-3">
            <Input
              label="Interest rate (%)"
              inputMode="decimal"
              value={rateInput}
              onChange={(e) => setRateInput(e.target.value)}
            />
            <Select
              label="Per"
              value={rateUnit}
              onChange={(e) => {
                const unit = e.target.value as 'month' | 'year';
                // Keep the same rate, shown the new way.
                if (rateNumber) setRateInput(String(unit === 'year' ? Number((rateNumber * 12).toFixed(4)) : Number((rateNumber / 12).toFixed(4))));
                setRateUnit(unit);
              }}
            >
              <option value="month">month</option>
              <option value="year">year</option>
            </Select>
          </div>
          <Select label="Charged" value={method} onChange={(e) => setMethod(e.target.value as 'reducing' | 'flat')}>
            <option value="reducing">On what’s left</option>
            <option value="flat">Flat, on the full amount</option>
          </Select>
        </div>
      )}
      {/* Stacked on a phone: "Nov 3, 2026 statement" needs the width. */}
      <div className="grid gap-3 sm:grid-cols-2">
        <Input
          label="Processing fee"
          inputMode="decimal"
          placeholder="None"
          value={feeInput}
          onChange={(e) => setFeeInput(e.target.value)}
        />
        <Select label="First instalment" value={first} onChange={(e) => setFirst(e.target.value)}>
          {[...new Set([...firstChoices, first])].sort().map((d) => (
            <option key={d} value={d}>
              {shortDate(d)} statement
            </option>
          ))}
        </Select>
      </div>

      {terms && schedule.length > 0 && (
        <p className="text-xs text-slate-400">
          <span className="font-medium text-slate-200">{paymentsText(terms, statementDay, money)}</span>
          {totalInterest > 0 ? ` · ${money(totalInterest)} interest in all` : ' · no interest'}
          {fee ? ` · ${money(fee)} processing fee${terms && feeAtStart(terms) ? ', on the card when the plan starts' : ' on the first statement'}` : ''}.
          {totalInterest > 0 && (upfront ? ' All the interest goes on the card at the start.' : ' Each statement adds its interest to the card.')}
        </p>
      )}
      {rateNumber > 0 && (
        <label className="flex items-start gap-2 text-xs text-slate-400">
          <input
            type="checkbox"
            className="mt-0.5"
            checked={upfront}
            disabled={!!plan}
            onChange={(e) => setUpfrontChoice(e.target.checked)}
          />
          <span>
            <span className="text-slate-200">The bank adds all the interest at the start.</span>{' '}
            {plan
              ? 'To change this, remove the plan and start it again.'
              : 'Tick it if the statement’s deal amount already includes the interest (the instalment × the months).'}
          </span>
        </label>
      )}
      {principal != null && principal > amount && (
        <p className="text-xs text-danger">
          {convertedOn ? 'That’s more than you owe on this card' : 'More than the entry itself'} ({money(amount)}).
        </p>
      )}
      {pastCharges && (
        <label className="flex items-start gap-2 text-xs text-slate-400">
          <input type="checkbox" className="mt-0.5" checked={addPast} onChange={(e) => setAddPast(e.target.checked)} />
          <span>
            Also add the {[upfrontCharged || (!upfront && pastStatements.some((i) => i.interest > 0)) ? 'interest' : '', pastFee ? 'fee' : '']
              .filter(Boolean)
              .join(' and ')}{' '}
            the bank has already charged. Leave it off if it’s in Copper already (say, your card’s balance matches the
            statement).
          </span>
        </label>
      )}

      {!convertedOn && (
        <p className="text-xs text-slate-400">{plan ? 'Changes are saved' : 'The plan starts'} when you save the entry.</p>
      )}
      <div className="flex flex-wrap items-center justify-between gap-2">
        {plan ? (
          <Button size="sm" variant="ghost" onClick={remove} disabled={busy}>
            Remove plan
          </Button>
        ) : (
          <span />
        )}
        {/* A new conversion's dialog has its own Cancel. */}
        {(plan || !convertedOn) && (
          <Button size="sm" variant="ghost" onClick={onDone} disabled={busy}>
            {plan ? 'Keep the plan as it was' : 'Don’t pay in instalments'}
          </Button>
        )}
      </div>
      {plan && (
        <p className="text-[11px] text-slate-500">
          {interestUpfront(plan) && !plan.settled_on
            ? 'The interest added at the start changes with the plan. It stays if the plan is removed.'
            : 'Interest already added to the card stays when the plan changes or is removed.'}
        </p>
      )}
    </div>
  );
}

export function SettleForm({ plan, currency, onDone }: { plan: CardPlanInfo; currency: string; onDone: () => void }) {
  const db = useDB();
  const [on, setOn] = useState(toDateString());
  const [chargeInput, setChargeInput] = useState('');
  const [busy, setBusy] = useState(false);
  const charge = chargeInput ? parseAmount(chargeInput, currency) : 0;
  const left = unbilledAfter(plan, plan.statement_day, on);
  const settle = async () => {
    setBusy(true);
    try {
      await settleCardPlan(db, plan, on, charge ?? 0);
      onDone();
    } finally {
      setBusy(false);
    }
  };
  return (
    <div className="space-y-3">
      <p className="text-xs text-slate-400">
        The next statement bills what’s left —{' '}
        <span className="font-medium text-slate-200">{formatMoney(left, currency)}</span> — with no more interest.
      </p>
      <div className="grid grid-cols-2 gap-3">
        <DateField label="Settled on" value={on} onChange={setOn} />
        <Input
          label="Settlement charge"
          inputMode="decimal"
          placeholder="None"
          value={chargeInput}
          onChange={(e) => setChargeInput(e.target.value)}
        />
      </div>
      <div className="flex justify-end gap-2">
        <Button size="sm" variant="ghost" onClick={onDone} disabled={busy}>
          Cancel
        </Button>
        <Button size="sm" onClick={settle} disabled={busy || charge == null}>
          Settle
        </Button>
      </div>
    </div>
  );
}
