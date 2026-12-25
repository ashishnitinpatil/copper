import { useCallback, useMemo } from 'react';
import { Link } from 'react-router-dom';
import { ArrowRight } from 'lucide-react';
import { Modal } from '@/components/ui/Modal';
import { useQuery } from '@/db/useQuery';
import type { DB } from '@/db/wasm';
import { formatMoney } from '@/lib/money';
import { convert } from '@/lib/fx';
import { formatHumanDate } from '@/lib/dates';
import { useAppSettings } from './AppSettingsProvider';

/** A category picked on a spending chart; a null id is "Uncategorized". `from` '' is all time. */
export interface PickedCategory {
  id: string | null;
  name: string;
}

interface Row {
  id: string;
  occurred_on: string;
  amount_minor: number;
  note: string | null;
  account_name: string;
  currency: string;
}

// A long period can hold thousands; the biggest are what's asked for.
const SHOWN = 100;

/** A category's expenses (or income) in a period, the biggest first, from a chart. */
export function CategoryEntries({
  category,
  from,
  to,
  onClose,
  kind = 'expense',
  accountId = '',
}: {
  category: PickedCategory | null;
  from: string;
  to: string;
  onClose: () => void;
  kind?: 'expense' | 'income';
  /** Only this account's entries; '' is every account. */
  accountId?: string;
}) {
  const { defaultCurrency: currency, fxRates } = useAppSettings();
  const entries = useQuery<Row[]>(
    useCallback(
      (db: DB) =>
        category
          ? db.execO<Row>(
              `SELECT t.id, t.occurred_on, t.amount_minor, t.note, a.name AS account_name, a.currency
               FROM transactions t JOIN accounts a ON a.id = t.account_id
               WHERE t.kind = ? AND t.occurred_on >= ? AND t.occurred_on <= ?
                 AND ${category.id ? 't.category_id = ?' : 't.category_id IS NULL'}
                 ${accountId ? "AND t.account_id = ? AND (a.starts_on = '' OR t.occurred_on >= a.starts_on)" : ''}`,
              [kind, from, to, ...(category.id ? [category.id] : []), ...(accountId ? [accountId] : [])],
            )
          : Promise.resolve([]),
      [category, from, to, kind, accountId],
    ),
    { deps: ['transactions', 'accounts'] },
  );
  const sorted = useMemo(() => {
    const inMain = (r: Row) => convert(Math.abs(r.amount_minor), r.currency, currency, currency, fxRates);
    return [...(entries.data ?? [])].sort((a, b) => inMain(b) - inMain(a) || (a.occurred_on < b.occurred_on ? 1 : -1));
  }, [entries.data, currency, fxRates]);

  const inTransactions = (on?: string) =>
    `/transactions?${new URLSearchParams({
      ...(category?.id ? { category: category.id } : {}),
      ...(accountId ? { account: accountId } : {}),
      type: kind,
      ...(on ?? from ? { from: on ?? from } : {}),
      to: on ?? to,
    })}`;

  return (
    <Modal open={!!category} onClose={onClose} title={category?.name ?? ''}>
      {entries.data === null ? (
        <p className="text-sm text-slate-400">Loading…</p>
      ) : (
        <div className="space-y-3">
          <p className="text-xs text-slate-400">
            {sorted.length} {sorted.length === 1 ? 'entry' : 'entries'},{' '}
            {from ? `${formatHumanDate(from)} to ${formatHumanDate(to)}` : `up to ${formatHumanDate(to)}`}, biggest first.
          </p>
          <ul className="divide-y divide-slate-800">
            {sorted.slice(0, SHOWN).map((r) => (
              <li key={r.id}>
                <Link
                  to={inTransactions(r.occurred_on)}
                  className="flex items-center justify-between gap-3 rounded-lg px-1 py-2 hover:bg-slate-800/60"
                >
                  <div className="min-w-0">
                    <div className="truncate text-sm text-slate-100">{r.note || category?.name}</div>
                    <div className="truncate text-xs text-slate-500">
                      {formatHumanDate(r.occurred_on)} · {r.account_name}
                    </div>
                  </div>
                  <span className="shrink-0 text-sm tabular-nums text-slate-200">
                    {formatMoney(Math.abs(r.amount_minor), r.currency)}
                  </span>
                </Link>
              </li>
            ))}
          </ul>
          {sorted.length > SHOWN && (
            <p className="text-xs text-slate-500">The biggest {SHOWN} are shown.</p>
          )}
          {category?.id && (
            <Link
              to={inTransactions()}
              className="inline-flex items-center gap-1 text-xs text-brand-400 hover:underline"
            >
              All of them by date in Transactions <ArrowRight className="h-3 w-3" />
            </Link>
          )}
        </div>
      )}
    </Modal>
  );
}
