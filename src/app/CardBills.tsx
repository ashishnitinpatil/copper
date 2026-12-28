import { useCallback, useId, useState } from 'react';
import { Button } from '@/components/ui/Button';
import { AccountGlyph } from '@/components/accountOptions';
import { useQuery } from '@/db/useQuery';
import type { Account } from '@/db/types';
import { bankBillValue, getCardBills, statementName, type CardBill } from '@/features/creditCards/statementEngine';
import { useDB } from '@/db/DBProvider';
import { setBankBill } from '@/db/queries/accounts';
import { createTransaction } from '@/db/queries/transactions';
import { partCategory } from '@/db/queries/loans';
import { getConversion, listCardPlans, type CardPlanInfo } from '@/db/queries/cardPlans';
import { instalmentAmount, planProgress, planStanding, progressLabel } from '@/features/creditCards/plans';
import { Modal } from '@/components/ui/Modal';
import { useNavigate } from 'react-router-dom';
import { CalendarClock } from 'lucide-react';
import { parseDateString, toDateString } from '@/lib/dates';
import { formatMoney, fromMinor, parseAmount } from '@/lib/money';
import { TransferModal, type TransferDraft } from './TransferModal';
import { InstalmentPlanSection, PlanIncomplete, type PendingPlan } from './InstalmentPlanSection';

/** `all`: every card with a statement day, a bill or not (see getCardBills). */
export function useCardBills(priority?: 'later', all = false) {
  return useQuery<CardBill[]>(
    useCallback((d) => getCardBills(d, undefined, all), [all]),
    { deps: ['accounts', 'transactions', 'card_plans'], cacheKey: all ? 'card-bills:all' : 'card-bills', priority },
  );
}

/** Per card: how many instalment plans are still running, and what they have left to bill. */
export function useCardPlanTotals() {
  return useQuery<Map<string, { count: number; left: number }>>(
    useCallback(async (d) => {
      const today = toDateString();
      const totals = new Map<string, { count: number; left: number }>();
      for (const plan of await listCardPlans(d)) {
        // The same rule as the list of all plans: on the card, something still to come.
        const standing = planStanding(plan, plan.statement_day, today);
        if (!standing.running) continue;
        const left = standing.progress.left;
        const t = totals.get(plan.card_id) ?? { count: 0, left: 0 };
        totals.set(plan.card_id, { count: t.count + 1, left: t.left + left });
      }
      return totals;
    }, []),
    { deps: ['accounts', 'transactions', 'card_plans'], cacheKey: 'card-plan-totals' },
  );
}

const shortDate = (s: string) => parseDateString(s).toLocaleDateString(undefined, { day: 'numeric', month: 'short' });

/** "Due in 6 days", "Due today", "2 days overdue" — with its colour. */
export function dueText(bill: CardBill): { text: string; tone: string } {
  const days = bill.daysUntilDue;
  if (days == null || !bill.dueDate) return { text: 'No due day set', tone: 'text-slate-400' };
  if (days < 0) return { text: `${-days} ${days === -1 ? 'day' : 'days'} overdue`, tone: 'text-danger font-semibold' };
  const when = days === 0 ? 'today' : days === 1 ? 'tomorrow' : `in ${days} days`;
  return { text: `Due ${when} · ${shortDate(bill.dueDate)}`, tone: days <= 5 ? 'text-warning' : 'text-slate-400' };
}

export function billNote(bill: CardBill): string {
  const money = (n: number) => formatMoney(n, bill.account.currency);
  const statement = `the ${shortDate(bill.statementDate)} statement`;
  if (bill.paid) return `Payment recorded for ${statement} of ${money(bill.amount)}`;
  // Part paid, or a refund since: less than the statement left to pay.
  if (bill.left < bill.amount) return `${money(bill.left)} left to pay of ${money(bill.amount)} on ${statement}`;
  return `${money(bill.amount)} on ${statement} · no payment yet`;
}

/** Where a card's bill is paid from (its own setting, else the main account), for the bill's amount. */
export function payDraft(card: Account, accounts: Account[], bill?: CardBill): TransferDraft {
  const from =
    accounts.find((a) => a.id === card.pay_from_account_id && !a.archived_at) ??
    accounts.find((a) => a.is_main === 1 && a.id !== card.id && !a.archived_at);
  return {
    fromId: from?.id ?? '',
    toId: card.id,
    // Named like people write it on the payment: "August - September statement".
    note: bill && card.statement_day ? statementName(bill.statementDate, card.statement_day) : `${card.name} bill`,
    ...(bill && !bill.paid && from?.currency === card.currency ? { amountMinor: bill.left } : {}),
  };
}

/** A card bill not paid yet, with Pay (a payment from where the card's paid from, for the bill's amount). */
export function CardBillRow({ bill, accounts }: { bill: CardBill; accounts: Account[] }) {
  const [paying, setPaying] = useState<TransferDraft | null>(null);
  const due = dueText(bill);
  return (
    <li className="flex items-center gap-3 py-2.5">
      <AccountGlyph account={bill.account} />
      <div className="min-w-0 flex-1">
        <div className="truncate text-sm font-medium text-slate-50">{bill.account.name}</div>
        <div className={`text-xs ${due.tone}`}>{due.text}</div>
        <div className="text-[11px] text-slate-500">{billNote(bill)}</div>
        <BankBill bill={bill} />
      </div>
      <Button size="sm" variant="secondary" onClick={() => setPaying(payDraft(bill.account, accounts, bill))}>
        Pay
      </Button>
      <TransferModal open={!!paying} draft={paying} accounts={accounts} onClose={() => setPaying(null)} />
    </li>
  );
}

/**
 * The statement as the bank billed it, when Copper's figure isn't quite it:
 * fees, interest, a currency charge, or an entry missing or dated differently.
 * Given, it's what Copper uses for that statement everywhere (To do, Pay bill,
 * Cashflow); Copper's own figure stays beside it, so the gap shows. One shared
 * piece, on the To do card and on the card in Accounts.
 */
export function BankBill({ bill }: { bill: CardBill }) {
  const db = useDB();
  const id = useId();
  const cur = bill.account.currency;
  const money = (n: number) => formatMoney(n, cur);
  const [editing, setEditing] = useState(false);
  const [value, setValue] = useState('');
  const [busy, setBusy] = useState(false);
  const gap = bill.bank === null ? 0 : bill.bank - bill.counted;
  const link = 'text-[11px] font-medium text-brand-400 underline decoration-dotted underline-offset-2 hover:text-brand-300';

  const save = async (minor: number | null) => {
    if (!db) return;
    setBusy(true);
    try {
      // The same as Copper's figure: nothing to keep.
      await setBankBill(db, bill.account.id, bankBillValue(bill.statementDate, minor === bill.counted ? null : minor));
      setEditing(false);
    } finally {
      setBusy(false);
    }
  };
  // Fees, interest or a currency charge the bank added: one entry on the card,
  // on the statement's date, so its balance matches the bank's. Deleted like any entry.
  const addGap = async () => {
    if (!db || gap <= 0) return;
    setBusy(true);
    try {
      await createTransaction(db, {
        account_id: bill.account.id,
        category_id: await partCategory(db, 'fee'),
        amount_minor: gap,
        kind: 'expense',
        occurred_on: bill.statementDate,
        note: `Fees and charges on the ${shortDate(bill.statementDate)} statement`,
      });
    } finally {
      setBusy(false);
    }
  };

  if (editing) {
    const minor = parseAmount(value, cur);
    return (
      <form
        className="mt-1.5 flex flex-wrap items-center gap-2"
        onSubmit={(e) => {
          e.preventDefault();
          // Nothing due (refunds or a payment covered it) is a bill of 0.
          if (minor !== null && minor >= 0) void save(minor);
        }}
      >
        <label htmlFor={id} className="text-[11px] text-slate-400">
          The bank’s bill ({cur})
        </label>
        <input
          id={id}
          autoFocus
          inputMode="decimal"
          value={value}
          onChange={(e) => setValue(e.target.value)}
          className="w-28 rounded-md border border-slate-700 bg-slate-900/60 px-2 py-1 text-sm tabular-nums text-slate-50 focus:border-brand-400 focus:outline-none"
        />
        <Button size="sm" type="submit" disabled={busy || minor === null || minor < 0}>
          Save
        </Button>
        {bill.bank !== null && (
          <button type="button" className={link} onClick={() => void save(null)} disabled={busy}>
            Use Copper’s figure
          </button>
        )}
        <button type="button" className={link} onClick={() => setEditing(false)}>
          Cancel
        </button>
      </form>
    );
  }
  const edit = () => {
    // The bank's figure as given (0 included), else Copper's when there is one.
    setValue(bill.bank !== null ? String(fromMinor(bill.bank, cur)) : bill.amount > 0 ? String(fromMinor(bill.amount, cur)) : '');
    setEditing(true);
  };
  if (bill.bank === null) {
    return (
      <button type="button" className={`${link} mt-0.5`} onClick={edit}>
        {/* Copper counts no bill: the bank may still have sent one. */}
        {bill.amount > 0 ? 'Bank billed a different amount?' : 'Enter the bank’s bill amount'}
      </button>
    );
  }
  return (
    <div className="mt-0.5 text-[11px] text-slate-500">
      {gap === 0
        ? 'The bank’s bill matches what Copper has.'
        : gap > 0
          ? `Bank’s bill: ${money(bill.bank!)}. Copper has ${money(bill.counted)}, which is ${money(gap)} less (fees, interest, or an entry missing from Copper).`
          : `Bank’s bill: ${money(bill.bank!)}. Copper has ${money(bill.counted)}, which is ${money(-gap)} more (maybe an entry was added twice, or dated after the statement).`}{' '}
      {gap > 0 && (
        <button type="button" className={link} onClick={() => void addGap()} disabled={busy}>
          Add {money(gap)} as fees and charges
        </button>
      )}{' '}
      <button type="button" className={link} onClick={edit}>
        Change
      </button>
    </div>
  );
}

/**
 * A card's instalment plans: how far along each is and what's left to bill,
 * running ones first. Tapping one shows its entry in Transactions.
 */
/** Part of a card's statement, converted (or to be) to monthly instalments. */
export interface Conversion {
  card: Account;
  /** The day the statement closed. */
  statementDate: string;
  /** What the statement's bill asks for now (less any conversion of it already); 0 with no bill. */
  billed: number;
  /** What's owed on the card: banks convert from the outstanding balance, not just the bill. */
  owed: number;
}

/** The plan that converts some or all of a statement to instalments: start it, see it, change it. */
export function ConvertModal({ conversion, onClose }: { conversion: Conversion | null; onClose: () => void }) {
  return (
    <Modal open={!!conversion} onClose={onClose} title={conversion ? `Pay in instalments · ${conversion.card.name}` : ''}>
      {conversion && <ConvertForm key={`${conversion.card.id}:${conversion.statementDate}`} {...conversion} onClose={onClose} />}
    </Modal>
  );
}

function ConvertForm({ card, statementDate, billed, owed, onClose }: Conversion & { onClose: () => void }) {
  const cardId = card.id;
  const existing = useQuery(
    useCallback((d) => getConversion(d, cardId, statementDate), [cardId, statementDate]),
    { deps: ['card_plans', 'accounts'] },
  );
  // The statement as it closed: a conversion of it is taken off its bill.
  const statement = billed + (existing.data?.principal_minor ?? 0);
  const [pending, setPending] = useState<PendingPlan | null>(null);
  const [incomplete, setIncomplete] = useState(false);
  const [busy, setBusy] = useState(false);
  const onPending = useCallback((p: PendingPlan | null) => {
    setPending(p);
    setIncomplete(false);
  }, []);
  const save = async () => {
    if (pending && !pending.valid) {
      setIncomplete(true);
      return;
    }
    setBusy(true);
    try {
      await pending?.save();
      onClose();
    } finally {
      setBusy(false);
    }
  };
  if (existing.loading && existing.data == null) return null;
  return (
    <div className="space-y-4">
      <p className="text-sm text-slate-300">
        {statementName(statementDate, card.statement_day!)} (closed {shortDate(statementDate)})
        {statement > 0 && (
          <>
            : <span className="font-medium tabular-nums text-slate-100">{formatMoney(statement, card.currency)}</span> to pay
          </>
        )}
        {' · '}
        {formatMoney(owed, card.currency)} owed on the card
      </p>
      <InstalmentPlanSection
        card={card}
        transactionId=""
        amount={Math.max(statement, owed)}
        suggested={statement > 0 ? statement : undefined}
        date={statementDate}
        convertedOn={statementDate}
        onPending={onPending}
        startEditing={!existing.data}
      />
      {incomplete && <PlanIncomplete />}
      <div className="flex justify-end gap-2 pt-2">
        {pending ? (
          <>
            <Button variant="ghost" onClick={onClose}>
              Cancel
            </Button>
            <Button onClick={save} disabled={busy}>
              Save
            </Button>
          </>
        ) : (
          <Button variant="ghost" onClick={onClose}>
            Close
          </Button>
        )}
      </div>
    </div>
  );
}

export function CardPlansModal({
  card,
  onClose,
  onOpenConversion,
}: {
  card: Account | null;
  onClose: () => void;
  /** A conversion has no entry to show: it opens here instead. */
  onOpenConversion: (plan: CardPlanInfo) => void;
}) {
  const navigate = useNavigate();
  const cardId = card?.id ?? '';
  const plans = useQuery(
    useCallback((d) => (cardId ? listCardPlans(d, cardId) : Promise.resolve([])), [cardId]),
    { deps: ['card_plans', 'transactions', 'accounts'] },
  );
  const today = toDateString();
  const rows = (plans.data ?? [])
    .map((plan) => ({ plan, progress: planProgress(plan, plan.statement_day, today) }))
    .sort((a, b) => Number(a.progress.left <= 0) - Number(b.progress.left <= 0));
  const money = (n: number) => formatMoney(n, card?.currency ?? 'USD');
  return (
    <Modal open={!!card} onClose={onClose} title={card ? `Instalment plans · ${card.name}` : 'Instalment plans'}>
      <ul className="divide-y divide-slate-800">
        {rows.map(({ plan, progress }) => (
          <li key={plan.id}>
            <button
              type="button"
              onClick={() => {
                onClose();
                if (plan.converted_on) onOpenConversion(plan);
                else navigate(`/transactions?account=${plan.card_id}&from=${plan.tx_date}&to=${plan.tx_date}`);
              }}
              className="flex w-full items-start justify-between gap-3 py-3 text-left hover:bg-slate-800/40"
            >
              <div className="min-w-0">
                <div className="truncate text-sm font-medium text-slate-100">
                  {plan.tx_note || 'Card purchase'}
                  <span className="font-normal text-slate-500"> · {shortDate(plan.tx_date)}</span>
                </div>
                <div className="mt-0.5 flex items-center gap-1 text-xs text-brand-300">
                  <CalendarClock aria-hidden className="h-3 w-3" />
                  {progressLabel(progress)}
                </div>
                <div className="mt-0.5 text-xs text-slate-400">
                  {progress.left > 0 ? (
                    <>
                      {money(progress.left)} still to be billed
                      {progress.next ? ` · next on the ${shortDate(progress.next)} statement` : ''}
                    </>
                  ) : (
                    'Nothing left to bill'
                  )}
                </div>
              </div>
              <div className="shrink-0 text-right">
                <div className="text-sm font-semibold tabular-nums text-slate-100">{money(instalmentAmount(plan))}</div>
                <div className="text-[11px] text-slate-500">a month</div>
              </div>
            </button>
          </li>
        ))}
      </ul>
    </Modal>
  );
}
