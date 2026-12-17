import { useCallback, useState } from 'react';
import { Card } from '@/components/ui/Card';
import { Button } from '@/components/ui/Button';
import { CategoryCoin } from '@/components/ui/CategoryCoin';
import { useDB } from '@/db/DBProvider';
import { useQuery } from '@/db/useQuery';
import { listCategories } from '@/db/queries/categories';
import { listWaiting, settleWaiting, type Waiting } from '@/db/queries/recurring';
import type { Account, Category } from '@/db/types';
import { formatMoney, fromMinor, parseAmount } from '@/lib/money';
import { parseDateString, toDateString } from '@/lib/dates';
import { CardBillRow, useCardBills } from './CardBills';

// The Dashboard shows this many to-dos; "Show N more" opens the rest in place.
const SHOWN = 4;

/** Repeating entries that ask first and are due: each waiting for Add or Skip. */
export function useWaiting() {
  return useQuery<Waiting[]>(
    useCallback((d) => listWaiting(d), []),
    // After what a page opens with: it shows below it, or beside it.
    { deps: ['recurring_rules', 'transactions'], cacheKey: 'waiting', priority: 'later' },
  );
}

export function useCategoryList() {
  return useQuery<Category[]>(
    useCallback((d) => listCategories(d), []),
    { deps: ['categories'], cacheKey: 'categories' },
  );
}

const shortDate = (s: string) => parseDateString(s).toLocaleDateString(undefined, { day: 'numeric', month: 'short' });

/**
 * One waiting entry: what it is, when it was due, and Add (with the amount it
 * really was, which can differ) or Skip (not this time).
 */
export function WaitingRow({ item, accounts, categories }: { item: Waiting; accounts: Account[]; categories: Category[] }) {
  const db = useDB();
  const { template: tpl, date, count } = item;
  const account = accounts.find((a) => a.id === tpl.account_id);
  const currency = account?.currency ?? 'USD';
  const cat = categories.find((c) => c.id === tpl.category_id);
  const [amountInput, setAmountInput] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  const amount = amountInput == null ? tpl.amount_minor : parseAmount(amountInput, currency);
  const today = toDateString();
  const late = date < today;
  const name = cat?.name ?? 'Repeating entry';

  const settle = async (add: boolean) => {
    if (add && !amount) return;
    setBusy(true);
    try {
      await settleWaiting(db, item.rule.id, date, add ? { amountMinor: amount! } : null);
      setAmountInput(null);
    } finally {
      setBusy(false);
    }
  };

  // A rule's stored amount may carry the sign or not; the kind decides it.
  const money = `${tpl.kind === 'income' ? '+' : '−'}${formatMoney(Math.abs(tpl.amount_minor), currency)}`;
  return (
    <li className="py-2.5">
      <div className="flex items-center gap-3">
        <CategoryCoin name={name} color={cat?.color} icon={cat?.icon} size="sm" />
        <div className="min-w-0 flex-1">
          <div className="truncate text-sm font-medium text-slate-50">
            {name}
            {tpl.note && <span className="font-normal text-slate-400"> · {tpl.note}</span>}
          </div>
          <div className={`text-xs ${late ? 'text-warning' : 'text-slate-400'}`}>
            {date === today ? 'Due today' : `Due ${shortDate(date)}`}
            {count > 1 && ` · ${count - 1} more waiting`}
          </div>
          <div className="truncate text-[11px] text-slate-500">
            <span className={`tabular-nums ${tpl.kind === 'income' ? 'text-mint-400' : 'text-slate-300'}`}>{money}</span>
            {account && ` · ${account.name}`}
          </div>
        </div>
        {amountInput == null && (
          <div className="flex shrink-0 items-center gap-1">
            <Button size="sm" variant="ghost" title="Not this time" onClick={() => settle(false)} disabled={busy}>
              Skip
            </Button>
            <Button size="sm" onClick={() => setAmountInput(String(fromMinor(Math.abs(tpl.amount_minor), currency)))} disabled={busy}>
              Add
            </Button>
          </div>
        )}
      </div>
      {amountInput != null && (
        <div className="mt-2 flex items-center justify-end gap-2">
          <label className="flex items-center gap-2 text-xs text-slate-400">
            Amount
            <input
              inputMode="decimal"
              aria-label={`Amount for ${name}`}
              value={amountInput}
              onChange={(e) => setAmountInput(e.target.value)}
              onKeyDown={(e) => e.key === 'Enter' && settle(true)}
              autoFocus
              className="w-28 rounded-lg border border-slate-700 bg-slate-900 px-2 py-1.5 text-right text-sm tabular-nums text-slate-50 focus:border-brand-500 focus:outline-none"
            />
          </label>
          <Button size="sm" variant="ghost" onClick={() => setAmountInput(null)} disabled={busy}>
            Cancel
          </Button>
          <Button size="sm" onClick={() => settle(true)} disabled={busy || !amount}>
            Save
          </Button>
        </div>
      )}
    </li>
  );
}

/**
 * The Dashboard's to-do list: repeating entries waiting for Add or Skip, and
 * card bills not paid yet, soonest first. Shows nothing when there's nothing to do.
 */
export function ToDoCard({ accounts }: { accounts: Account[] }) {
  const waiting = useWaiting().data ?? [];
  const bills = (useCardBills('later').data ?? []).filter((b) => !b.paid);
  const categories = useCategoryList().data ?? [];
  const [all, setAll] = useState(false);
  const rows = [
    ...waiting.map((w) => ({ key: `w:${w.rule.id}`, date: w.date, node: <WaitingRow key={`w:${w.rule.id}`} item={w} accounts={accounts} categories={categories} /> })),
    ...bills.map((b) => ({ key: `b:${b.account.id}`, date: b.dueDate ?? '9999', node: <CardBillRow key={`b:${b.account.id}`} bill={b} accounts={accounts} /> })),
  ].sort((a, b) => a.date.localeCompare(b.date));
  if (rows.length === 0) return null;
  const shown = all ? rows : rows.slice(0, SHOWN);
  return (
    <Card>
      <h3 className="mb-1 text-sm font-semibold text-slate-300">To do</h3>
      <ul className="divide-y divide-slate-800">{shown.map((r) => r.node)}</ul>
      {rows.length > shown.length && (
        <button
          type="button"
          onClick={() => setAll(true)}
          className="mt-1 text-xs font-medium text-brand-400 hover:text-brand-300"
        >
          Show {rows.length - shown.length} more
        </button>
      )}
    </Card>
  );
}
