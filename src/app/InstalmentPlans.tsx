import { useCallback, useMemo, useState } from 'react';
import { useNavigate } from 'react-router-dom';
import { CalendarClock, ChevronDown } from 'lucide-react';
import { Button } from '@/components/ui/Button';
import { Modal } from '@/components/ui/Modal';
import { useQuery } from '@/db/useQuery';
import { listCardPlans, type CardPlanInfo } from '@/db/queries/cardPlans';
import {
  bpToMonthlyRate,
  interestUpfront,
  planSchedule,
  planStanding,
  plansTotals,
  progressLabel,
  totalInterest,
  type PlansTotal,
} from '@/features/creditCards/plans';
import { formatRate, reducingEquivalent } from '@/features/loans/loanMath';
import { formatMoney } from '@/lib/money';
import { parseDateString, toDateString } from '@/lib/dates';
import { SettleForm } from './InstalmentPlanSection';

/**
 * Every card's instalment plans in one place, with what they add up to. The
 * money is part of the cards' balances already: this is a view of the cards,
 * not more debt, and it's never added to a total balance.
 */

const monthYear = (s: string) => parseDateString(s).toLocaleDateString(undefined, { month: 'short', year: 'numeric' });
const shortDate = (s: string) => parseDateString(s).toLocaleDateString(undefined, { day: 'numeric', month: 'short', year: 'numeric' });

/** Plans on cards still in use. */
export function useAllPlans() {
  return useQuery<CardPlanInfo[]>(
    useCallback(async (d) => (await listCardPlans(d)).filter((p) => !p.card_archived_at), []),
    { deps: ['card_plans', 'transactions', 'accounts'], cacheKey: 'all-card-plans' },
  );
}

function totalLine(t: PlansTotal) {
  const money = (n: number) => formatMoney(n, t.currency);
  return [
    `${t.count} running`,
    `${money(t.owed)} still owed`,
    `${money(t.monthly)} a month`,
    t.endsOn ? `last plan finishes ${monthYear(t.endsOn)}` : '',
  ]
    .filter(Boolean)
    .join(' · ');
}

/** At the top of Accounts, only while a plan is running. */
export function InstalmentSummary({ plans, onOpen }: { plans: CardPlanInfo[]; onOpen: () => void }) {
  const totals = useMemo(() => plansTotals(plans, toDateString()), [plans]);
  if (totals.length === 0) return null;
  return (
    <button
      type="button"
      onClick={onOpen}
      className="flex w-full items-start gap-3 rounded-xl border border-slate-800 bg-slate-900/40 px-4 py-3 text-left transition hover:bg-slate-800/60"
    >
      <CalendarClock aria-hidden className="mt-0.5 h-4 w-4 shrink-0 text-brand-400" />
      <div className="min-w-0 flex-1">
        <div className="text-sm font-medium text-slate-100">Instalment plans</div>
        {totals.map((t) => (
          <div key={t.currency} className="text-xs text-slate-400">
            {totalLine(t)}
          </div>
        ))}
      </div>
      <span className="shrink-0 self-center text-xs font-medium text-brand-400">See all</span>
    </button>
  );
}

function rateText(plan: CardPlanInfo) {
  if (plan.share_bp) return `${plan.share_bp / 100}% of the amount a month, no interest`;
  if (plan.rate_bp <= 0) return 'No interest';
  const monthly = `${bpToMonthlyRate(plan.rate_bp)}% a month`;
  return plan.method === 'flat'
    ? `${monthly} flat · ${formatRate(plan.rate_bp)} a year flat, about ${formatRate(reducingEquivalent(plan.rate_bp, plan.months))} a year on what’s left`
    : `${monthly} on what’s left · ${formatRate(plan.rate_bp)} a year`;
}

function PlanRow({
  plan,
  today,
  onOpenEntry,
  onSettled,
}: {
  plan: CardPlanInfo;
  today: string;
  onOpenEntry: (plan: CardPlanInfo) => void;
  onSettled?: (plan: CardPlanInfo) => void;
}) {
  const [open, setOpen] = useState(false);
  const [settling, setSettling] = useState(false);
  const money = (n: number) => formatMoney(n, plan.card_currency);
  const s = planStanding(plan, plan.statement_day, today);
  const schedule = open ? planSchedule(plan, plan.statement_day) : [];
  const interest = totalInterest(plan, plan.statement_day);
  return (
    <li className="py-3">
      <button
        type="button"
        aria-expanded={open}
        onClick={() => setOpen((v) => !v)}
        className="flex w-full items-start justify-between gap-3 text-left"
      >
        <div className="min-w-0">
          <div className="truncate text-sm font-medium text-slate-100">
            {plan.tx_note || 'Card purchase'}
            <span className="font-normal text-slate-500"> · {plan.card_name}</span>
          </div>
          <div className="mt-0.5 flex items-center gap-1 text-xs text-brand-300">
            <CalendarClock aria-hidden className="h-3 w-3" />
            {progressLabel(s.progress)}
          </div>
          <div className="mt-0.5 text-xs text-slate-400">
            {s.startsLater ? (
              `Starts with its entry on ${shortDate(plan.tx_date)}`
            ) : plan.settled_on && s.progress.next ? (
              `${money(s.monthly)} left, billed in full on the ${shortDate(s.progress.next)} statement`
            ) : s.progress.left > 0 ? (
              <>
                {money(s.progress.left)} still owed
                {s.progress.next ? ` · next on the ${shortDate(s.progress.next)} statement` : ''}
              </>
            ) : (
              'Nothing left to bill'
            )}
          </div>
        </div>
        <div className="flex shrink-0 items-start gap-2">
          <div className="text-right">
            <div className="text-sm font-semibold tabular-nums text-slate-100">{money(s.monthly)}</div>
            <div className="text-[11px] text-slate-500">{plan.settled_on ? 'last bill' : 'a month'}</div>
          </div>
          <ChevronDown aria-hidden className={`mt-0.5 h-4 w-4 text-slate-500 transition ${open ? 'rotate-180' : ''}`} />
        </div>
      </button>

      {open && (
        <div className="mt-3 space-y-3 rounded-lg border border-slate-800 bg-slate-900/60 p-3">
          <dl className="grid grid-cols-[7.5rem_minmax(0,1fr)] gap-x-3 gap-y-1 text-xs">
            <dt className="text-slate-500">Borrowed</dt>
            <dd className="text-right tabular-nums text-slate-200">
              {money(plan.principal_minor)} on {shortDate(plan.tx_date)}
            </dd>
            <dt className="text-slate-500">Rate</dt>
            <dd className="text-right text-slate-200">{rateText(plan)}</dd>
            <dt className="text-slate-500">Interest, whole plan</dt>
            <dd className="text-right tabular-nums text-slate-200">
              {money(interest)}
              {plan.rate_bp > 0 && interestUpfront(plan) ? ' (added at the start)' : ''}
            </dd>
            {plan.fee_minor > 0 && (
              <>
                <dt className="text-slate-500">Processing fee</dt>
                <dd className="text-right tabular-nums text-slate-200">{money(plan.fee_minor)}</dd>
              </>
            )}
            {s.costToCome > 0 && (
              <>
                <dt className="text-slate-500">Interest and fees to come</dt>
                <dd className="text-right tabular-nums text-slate-200">{money(s.costToCome)}</dd>
              </>
            )}
            {s.endsOn && (
              <>
                <dt className="text-slate-500">{plan.settled_on ? 'Settled' : 'Last instalment'}</dt>
                <dd className="text-right text-slate-200">
                  {plan.settled_on ? shortDate(plan.settled_on) : `${shortDate(s.endsOn)} statement`}
                </dd>
              </>
            )}
          </dl>

          <div className="max-h-64 overflow-y-auto pr-3">
            <table className="w-full text-left text-xs tabular-nums">
              <thead className="sticky top-0 bg-slate-900">
                <tr className="text-slate-500">
                  <th className="py-1 font-medium">Statement</th>
                  <th className="py-1 text-right font-medium">Amount</th>
                  <th className="py-1 text-right font-medium">Interest</th>
                </tr>
              </thead>
              <tbody>
                {schedule.map((i) => (
                  <tr key={i.n} className={i.statement <= today ? 'text-slate-500' : 'text-slate-200'}>
                    <td className="py-0.5">
                      {i.n}. {shortDate(i.statement)}
                      {i.settled ? ' · settled' : ''}
                    </td>
                    <td className="py-0.5 text-right">{money(i.principal + i.interest + i.fee)}</td>
                    <td className="py-0.5 text-right">{money(i.interest)}</td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>

          {settling ? (
            <SettleForm
              plan={plan}
              currency={plan.card_currency}
              onDone={() => {
                setSettling(false);
                onSettled?.(plan);
              }}
            />
          ) : (
            <div className="flex flex-wrap gap-2">
              {!plan.settled_on && s.progress.next && (
                <Button size="sm" variant="secondary" onClick={() => setSettling(true)}>
                  Settle the rest…
                </Button>
              )}
              <Button size="sm" variant="ghost" onClick={() => onOpenEntry(plan)}>
                {plan.converted_on ? 'Open the statement plan' : 'Open the entry'}
              </Button>
            </div>
          )}
        </div>
      )}
    </li>
  );
}

/** The full list: totals on top, running plans, then finished ones folded away. */
export function AllPlansModal({
  open,
  plans,
  onClose,
  onOpenConversion,
}: {
  open: boolean;
  plans: CardPlanInfo[];
  onClose: () => void;
  onOpenConversion: (plan: CardPlanInfo) => void;
}) {
  const navigate = useNavigate();
  const today = toDateString();
  const [showDone, setShowDone] = useState(false);
  // Settled here: stays in place until the list is closed, rather than jumping to the finished ones.
  const [settledHere, setSettledHere] = useState<Set<string>>(new Set());
  const totals = useMemo(() => plansTotals(plans, today), [plans, today]);
  const { running, later, done } = useMemo(() => {
    const all = plans.map((p) => ({ p, s: planStanding(p, p.statement_day, today) }));
    const kept = (x: (typeof all)[number]) => x.s.running || settledHere.has(x.p.id);
    return {
      running: all.filter(kept).sort((a, b) => b.s.progress.left - a.s.progress.left).map((x) => x.p),
      later: all.filter((x) => !kept(x) && x.s.startsLater).map((x) => x.p),
      done: all.filter((x) => !kept(x) && !x.s.startsLater).map((x) => x.p),
    };
  }, [plans, today, settledHere]);
  const close = () => {
    setSettledHere(new Set());
    onClose();
  };
  const openEntry = (plan: CardPlanInfo) => {
    close();
    if (plan.converted_on) onOpenConversion(plan);
    else navigate(`/transactions?entry=${plan.transaction_id}`);
  };

  return (
    <Modal open={open} onClose={close} title="Instalment plans" size="lg">
      {totals.length > 0 && (
        <div className="mb-2 space-y-3">
          {totals.map((t) => {
            const money = (n: number) => formatMoney(n, t.currency);
            return (
              <dl key={t.currency} className="grid grid-cols-2 gap-3 rounded-lg bg-slate-800/40 p-3 sm:grid-cols-4">
                <Total label="Still owed" value={money(t.owed)} strong />
                <Total label="A month" value={money(t.monthly)} />
                <Total label="Last plan finishes" value={t.endsOn ? monthYear(t.endsOn) : '—'} />
                <Total label="Interest and fees to come" value={money(t.costToCome)} />
                <p className="col-span-2 text-[11px] text-slate-500 sm:col-span-4">
                  {t.count} running · {money(t.borrowed)} borrowed in all
                </p>
              </dl>
            );
          })}
          <p className="text-xs text-slate-500">
            What’s still owed is part of your cards’ balances, so it isn’t added again anywhere. Each statement bills one
            instalment.
          </p>
        </div>
      )}
      {running.length === 0 && <p className="text-sm text-slate-400">No plans running.</p>}
      <ul className="divide-y divide-slate-800">
        {running.map((p) => (
          <PlanRow
            key={p.id}
            plan={p}
            today={today}
            onOpenEntry={openEntry}
            onSettled={(x) => setSettledHere((prev) => new Set(prev).add(x.id))}
          />
        ))}
      </ul>
      {later.length > 0 && (
        <div className="mt-2 border-t border-slate-800 pt-2">
          <h3 className="text-xs font-semibold text-slate-400">Starting later</h3>
          <p className="text-[11px] text-slate-500">Not on the card yet, so not in the totals above.</p>
          <ul className="divide-y divide-slate-800">
            {later.map((p) => (
              <PlanRow key={p.id} plan={p} today={today} onOpenEntry={openEntry} />
            ))}
          </ul>
        </div>
      )}
      {done.length > 0 && (
        <div className="mt-2 border-t border-slate-800 pt-2">
          <button
            type="button"
            aria-expanded={showDone}
            onClick={() => setShowDone((v) => !v)}
            className="text-xs font-medium text-brand-400"
          >
            {showDone ? 'Hide' : 'Show'} finished plans ({done.length})
          </button>
          {showDone && (
            <ul className="divide-y divide-slate-800">
              {done.map((p) => (
                <PlanRow key={p.id} plan={p} today={today} onOpenEntry={openEntry} />
              ))}
            </ul>
          )}
        </div>
      )}
    </Modal>
  );
}

function Total({ label, value, strong }: { label: string; value: string; strong?: boolean }) {
  return (
    <div className="min-w-0">
      <dt className="text-[11px] uppercase tracking-wide text-slate-500">{label}</dt>
      <dd className={`mt-0.5 break-words tabular-nums ${strong ? 'text-base font-semibold text-clay-400' : 'text-sm text-slate-100'}`}>
        {value}
      </dd>
    </div>
  );
}
