import { Link } from 'react-router-dom';
import type { Account, Category } from '@/db/types';
import type { ExpectedPayment, ExpectedSource } from '@/features/cashflow/expected';
import { AccountGlyph } from '@/components/accountOptions';
import { Card } from '@/components/ui/Card';
import { CategoryCoin } from '@/components/ui/CategoryCoin';
import { formatMoney } from '@/lib/money';
import { formatRelativeDate } from '@/lib/dates';

/** Whether an expected payment touches this account (paid from it, or for it). */
export function expectedFor(e: ExpectedPayment, accountId: string): boolean {
  const s = e.source;
  return (
    e.accountId === accountId ||
    ((s.kind === 'card-bill' || s.kind === 'instalments') && s.cardId === accountId) ||
    (s.kind === 'loan' && s.loanId === accountId)
  );
}

/** Where it's set up, to change it. */
function editLink(s: ExpectedSource): string {
  switch (s.kind) {
    case 'recurring':
      return `/transactions?view=recurring&edit=${s.ruleId}`;
    case 'instalments':
      return `/accounts?plans=${s.cardId}`;
    case 'card-bill':
      return `/accounts?edit=${s.cardId}`;
    case 'loan':
      return `/accounts?edit=${s.loanId}`;
  }
}

/** Read-only: these become entries on their dates (or when paid). */
export function ExpectedList({
  items,
  accounts,
  categories,
}: {
  items: ExpectedPayment[];
  accounts: Account[];
  categories: Category[];
}) {
  const accountName = (id: string | null) => accounts.find((a) => a.id === id)?.name;
  return (
    <Card className="!p-0">
      <ul aria-label="Expected payments" className="divide-y divide-slate-800">
        {items.map((e, i) => {
          const cat = e.categoryId ? categories.find((c) => c.id === e.categoryId) : undefined;
          // A card bill or loan payment shows its card's or loan's icon.
          const s = e.source;
          const ownerId = s.kind === 'loan' ? s.loanId : s.kind === 'recurring' ? null : s.cardId;
          const owner = accounts.find((a) => a.id === ownerId);
          // The card's or loan's name leads, so it fits on a phone; what's due goes below.
          const title = e.source.kind === 'recurring' ? e.note || cat?.name || 'Repeating entry' : (owner?.name ?? e.label);
          const what = { recurring: null, 'card-bill': 'Card bill', instalments: 'Instalments', loan: 'Loan payment' }[
            e.source.kind
          ];
          const from = accountName(e.accountId);
          return (
            <li key={`${e.date}-${i}`} className="flex items-center justify-between gap-3 px-4 py-3">
              <div className="flex min-w-0 items-center gap-3">
                {cat ? (
                  <CategoryCoin name={cat.name} color={cat.color} icon={cat.icon} />
                ) : owner ? (
                  <AccountGlyph account={owner} size="md" />
                ) : (
                  <span className="inline-flex h-9 w-9 shrink-0 items-center justify-center rounded-full bg-slate-800 text-slate-400">
                    ↻
                  </span>
                )}
                <div className="min-w-0">
                  <p className="truncate text-sm text-slate-200">{title}</p>
                  <p className="truncate text-xs text-slate-500">
                    {what && `${what} · `}
                    {formatRelativeDate(e.date)}
                    {from && ` · ${from}`}
                  </p>
                </div>
              </div>
              <div className="flex shrink-0 items-center gap-3">
                <span className={`text-sm tabular-nums ${e.amount < 0 ? 'text-clay-400' : 'text-mint-400'}`}>
                  {formatMoney(e.amount, e.currency, { signed: true })}
                </span>
                <Link to={editLink(e.source)} className="text-xs font-medium text-brand-400 hover:text-brand-300">
                  Edit
                </Link>
              </div>
            </li>
          );
        })}
      </ul>
    </Card>
  );
}
