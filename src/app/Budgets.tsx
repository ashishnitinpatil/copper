import { useCallback, useEffect, useMemo, useState } from 'react';
import { Pencil } from 'lucide-react';
import { MonthField } from '@/components/ui/DateField';
import { PageShell } from './PageShell';
import { Button } from '@/components/ui/Button';
import { EmptyState } from '@/components/ui/Card';
import { Input } from '@/components/ui/Input';
import { Combobox } from '@/components/ui/Combobox';
import { Modal } from '@/components/ui/Modal';
import { useDB } from '@/db/DBProvider';
import { useQuery } from '@/db/useQuery';
import {
  budgetDays,
  getBudgetsWithSpent,
  createBudget,
  updateBudget,
  archiveBudget,
  type BudgetInput,
  type BudgetWithSpent,
} from '@/db/queries/budgets';
import { categoryPaths, listCategories } from '@/db/queries/categories';
import type { Category } from '@/db/types';
import { formatMoney, parseAmount, fromMinor, CURRENCY_OPTIONS } from '@/lib/money';
import { ConvertedMark } from '@/components/ConvertedMark';
import { convert } from '@/lib/fx';
import { toDateString, startOfMonth, endOfMonth } from '@/lib/dates';
import { useAppSettings, useDefaultCurrency } from './AppSettingsProvider';
import { Glyph } from '@/components/ui/Glyph';
import { CategoryEntries, type PickedCategory } from './CategoryEntries';
import { offerUndo } from './Shortcuts';

export function Budgets() {
  const [editing, setEditing] = useState<BudgetWithSpent | null>(null);
  const [creating, setCreating] = useState(false);
  const [picked, setPicked] = useState<PickedCategory | null>(null);
  const { defaultCurrency, fxRates } = useAppSettings();

  const [month, setMonth] = useState(() => toDateString().slice(0, 7));
  const refDate = month + '-01';

  const budgetsState = useQuery<BudgetWithSpent[]>(
    useCallback(
      (d) => getBudgetsWithSpent(d, refDate, defaultCurrency, fxRates),
      [refDate, defaultCurrency, fxRates],
    ),
    { deps: ['budgets', 'transactions', 'accounts', 'categories'] },
  );

  const categoriesState = useQuery<Category[]>(
    useCallback((d) => listCategories(d), []),
    { deps: ['categories'] },
  );

  const budgets = budgetsState.data ?? [];
  const categories = categoriesState.data ?? [];
  const expenseCategories = useMemo(
    () => categoryPaths(categories).filter((c) => c.kind === 'expense'),
    [categories],
  );

  // A sub-category's budget sits inside its parent's: counted once.
  const counted = budgets.filter((b) => b.counted);
  const totalBudgeted = counted.reduce(
    (s, b) => s + convert(b.amount_minor, b.currency, defaultCurrency, defaultCurrency, fxRates),
    0,
  );
  const totalSpent = counted.reduce(
    (s, b) => s + convert(b.spent_minor, b.currency, defaultCurrency, defaultCurrency, fxRates),
    0,
  );
  const totalLeft = totalBudgeted - totalSpent;
  const days = budgetDays(refDate);
  const thisMonth = toDateString().slice(0, 7);

  return (
    <PageShell
      title="Budgets"
      subtitle="Monthly spending limits by category"
      actions={budgets.length > 0 ? <Button onClick={() => setCreating(true)}>+ New budget</Button> : undefined}
    >
      <div className="flex flex-wrap items-center gap-x-4 gap-y-2">
        <MonthField value={month} onChange={setMonth} />
        {budgets.length > 0 && (
          <div>
            <div className="flex items-center gap-1 text-sm tabular-nums text-slate-300">
              <ConvertedMark
                currencies={counted.flatMap((b) => [b.currency, ...b.converted_from])}
                target={defaultCurrency}
              />
              <span>
                <span className={`font-semibold ${totalLeft < 0 ? 'text-clay-400' : 'text-slate-50'}`}>
                  {totalLeft < 0
                    ? `Over by ${formatMoney(-totalLeft, defaultCurrency)}`
                    : `${formatMoney(totalLeft, defaultCurrency)} left`}
                </span>{' '}
                of {formatMoney(totalBudgeted, defaultCurrency)}
              </span>
            </div>
            <p className="text-xs text-slate-500">
              {month === thisMonth ? daysLeft() : month < thisMonth ? 'Shown against your limits today' : 'Counts what’s already scheduled'}
            </p>
          </div>
        )}
      </div>

      {budgets.length === 0 && !budgetsState.loading && (
        <EmptyState
          title="No budgets set"
          description="Pick a category and what you want to spend on it in a month. Copper shows what’s left as you go."
          action={<Button onClick={() => setCreating(true)}>+ New budget</Button>}
        />
      )}

      {budgets.length > 0 && (
        <div className="grid gap-3 sm:grid-cols-2 lg:grid-cols-3">
          {budgets.map((b) => (
            <BudgetCard
              key={b.id}
              budget={b}
              onOpen={() => setPicked({ id: b.category_id, name: b.category_path, ids: b.category_ids })}
              onEdit={() => setEditing(b)}
            />
          ))}
        </div>
      )}

      <BudgetFormModal
        open={creating}
        categories={expenseCategories}
        budgets={budgets}
        onEditInstead={(b) => {
          setCreating(false);
          setEditing(b);
        }}
        onClose={() => setCreating(false)}
      />
      <BudgetFormModal
        open={editing !== null}
        categories={expenseCategories}
        budgets={budgets}
        existing={editing}
        onEditInstead={setEditing}
        onClose={() => setEditing(null)}
      />
      <CategoryEntries category={picked} from={days.from} to={days.to} onClose={() => setPicked(null)} />
    </PageShell>
  );
}

/** "12 days left in January", counting the days after today. */
function daysLeft(): string {
  const today = new Date();
  const month = today.toLocaleDateString(undefined, { month: 'long' });
  const left = endOfMonth(today).getDate() - today.getDate();
  return left === 0 ? `Last day of ${month}` : `${left} ${left === 1 ? 'day' : 'days'} left in ${month}`;
}

/** Tap it for the entries behind it; the pencil changes the limit. */
function BudgetCard({ budget, onOpen, onEdit }: { budget: BudgetWithSpent; onOpen: () => void; onEdit: () => void }) {
  const pct = budget.amount_minor > 0 ? Math.min((budget.spent_minor / budget.amount_minor) * 100, 100) : 0;
  const left = budget.amount_minor - budget.spent_minor;
  const over = left < 0;
  const barColor = over ? 'bg-clay-500' : pct > 80 ? 'bg-warning' : 'bg-mint-500';

  return (
    <div className="relative rounded-xl border border-slate-800 bg-slate-900/40 transition hover:border-brand-500">
      <button type="button" onClick={onOpen} className="block w-full rounded-xl p-4 text-left">
        <div className="flex items-center gap-2 pr-8">
          <Glyph icon={budget.category_icon} className="h-4 w-4 shrink-0 text-slate-400" />
          <span className="truncate text-sm font-medium text-slate-50">{budget.category_path}</span>
        </div>
        <div className={`mt-3 text-lg font-semibold tabular-nums ${over ? 'text-clay-400' : 'text-slate-50'}`}>
          {budget.converted_from.length > 0 && (
            <span title={`Includes spending in ${budget.converted_from.join(' and ')}, converted`}>≈ </span>
          )}
          {over ? `Over by ${formatMoney(-left, budget.currency)}` : `${formatMoney(left, budget.currency)} left`}
        </div>
        <div className="mt-2 h-1.5 rounded-full bg-slate-800">
          <div className={`h-full rounded-full transition-all ${barColor}`} style={{ width: `${pct}%` }} />
        </div>
        <div className="mt-1.5 text-xs tabular-nums text-slate-500">
          {formatMoney(budget.spent_minor, budget.currency)} spent of {formatMoney(budget.amount_minor, budget.currency)}
        </div>
      </button>
      <button
        type="button"
        onClick={onEdit}
        aria-label={`Edit budget for ${budget.category_path}`}
        className="absolute right-2 top-2 rounded-lg p-2 text-slate-500 transition hover:bg-slate-800 hover:text-slate-200"
      >
        <Pencil className="h-4 w-4" />
      </button>
    </div>
  );
}

interface BudgetFormModalProps {
  open: boolean;
  onClose: () => void;
  categories: (Category & { path: string })[];
  budgets: BudgetWithSpent[];
  existing?: BudgetWithSpent | null;
  /** The chosen category already has this budget: change that one. */
  onEditInstead: (budget: BudgetWithSpent) => void;
}

function BudgetFormModal({ open, onClose, categories, budgets, existing, onEditInstead }: BudgetFormModalProps) {
  const db = useDB();
  const defaultCurrency = useDefaultCurrency();
  const [categoryId, setCategoryId] = useState('');
  const [amountInput, setAmountInput] = useState('');
  const [currency, setCurrency] = useState(defaultCurrency);
  const [submitting, setSubmitting] = useState(false);

  useEffect(() => {
    if (!open) return;
    if (existing) {
      setCategoryId(existing.category_id);
      setAmountInput(String(fromMinor(existing.amount_minor, existing.currency)));
      setCurrency(existing.currency);
    } else {
      setCategoryId('');
      setAmountInput('');
      setCurrency(defaultCurrency);
    }
  }, [open, existing, defaultCurrency]);

  // Only when choosing a category: two phones can each have added one for the
  // same category, and both must stay editable.
  const taken =
    categoryId === existing?.category_id ? undefined : budgets.find((b) => b.category_id === categoryId);

  const handleSubmit = async () => {
    const minor = parseAmount(amountInput, currency);
    if (!categoryId || taken || !minor || minor <= 0) return;
    setSubmitting(true);
    try {
      const input: BudgetInput = {
        category_id: categoryId,
        period: 'monthly',
        amount_minor: minor,
        currency,
        starts_on: toDateString(startOfMonth()),
      };
      if (existing) {
        await updateBudget(db, existing.id, input);
      } else {
        await createBudget(db, input);
      }
      onClose();
    } finally {
      setSubmitting(false);
    }
  };

  const handleRemove = async () => {
    if (!existing) return;
    await archiveBudget(db, existing.id);
    offerUndo(`Removed the budget for ${existing.category_path}`);
    onClose();
  };

  return (
    <Modal open={open} onClose={onClose} title={existing ? 'Edit budget' : 'New budget'}>
      <div className="space-y-3">
        <Combobox
          label="Category"
          value={categoryId}
          onChange={setCategoryId}
          emptyOption={{ value: '', label: 'Select…' }}
          options={categories.map((c) => ({
            value: c.id,
            label: c.path,
            icon: <Glyph icon={c.icon} className="h-4 w-4 text-slate-400" />,
          }))}
        />
        {taken && (
          <div className="flex items-center justify-between gap-3 rounded-lg bg-slate-800/60 px-3 py-2 text-sm text-slate-300">
            <span>
              {taken.category_path} already has a budget of {formatMoney(taken.amount_minor, taken.currency)}.
            </span>
            <Button variant="secondary" size="sm" onClick={() => onEditInstead(taken)}>
              Edit it
            </Button>
          </div>
        )}
        <div className="grid grid-cols-2 gap-3">
          <Input
            label="Monthly limit"
            inputMode="decimal"
            value={amountInput}
            onChange={(e) => setAmountInput(e.target.value)}
            placeholder="5000"
            autoFocus={!!existing}
          />
          <Combobox
            label="Currency"
            value={currency}
            onChange={setCurrency}
            options={CURRENCY_OPTIONS}
          />
        </div>
        <div className="flex items-center justify-between gap-2 pt-2">
          {existing ? (
            <Button variant="danger" size="sm" onClick={handleRemove}>
              Remove
            </Button>
          ) : (
            <span />
          )}
          <div className="flex items-center gap-2">
            <Button variant="ghost" onClick={onClose}>
              Cancel
            </Button>
            <Button onClick={handleSubmit} disabled={submitting || !categoryId || !!taken || !amountInput}>
              {existing ? 'Save' : 'Create'}
            </Button>
          </div>
        </div>
      </div>
    </Modal>
  );
}
