import { useCallback, useMemo, useState, useSyncExternalStore } from 'react';
import { Link } from 'react-router-dom';
import { Wallet, TrendingUp, TrendingDown, AlertTriangle, ArrowRight, X, Check } from 'lucide-react';
import { useAuth } from '@/auth/AuthProvider';
import { PageShell } from './PageShell';
import { Card, EmptyState } from '@/components/ui/Card';
import { InfoHint } from '@/components/ui/InfoHint';
import { useQuery } from '@/db/useQuery';
import {
  listAccounts,
  getAccountBalances,
  type AccountBalance,
  type CurrencyTotal,
} from '@/db/queries/accounts';
import { listTransactions, type TransactionWithMeta } from '@/db/queries/transactions';
import { TransferAmount, isLoanPayment, paymentSplit, transferRoute } from '@/components/transfer';
import { getBudgetsWithSpent, type BudgetWithSpent } from '@/db/queries/budgets';
import type { Account } from '@/db/types';
import { formatMoney } from '@/lib/money';
import { startOfMonth, toDateString, formatRelativeDate } from '@/lib/dates';
import { AccountGlyph } from '@/components/accountOptions';
import { Money } from '@/components/ui/Money';
import { CategoryCoin } from '@/components/ui/CategoryCoin';
import { useIsFirstPull } from '@/sync/SyncSetupScreen';
import { useAppSettings } from './AppSettingsProvider';
import { Glance } from './Glance';
import { ToDoCard } from './ToDo';
import { NameDevicePrompt } from './NameDevicePrompt';
import { Glyph } from '@/components/ui/Glyph';
import { getSavedOrder, useSortedAccounts } from '@/components/accountOrder';

// The Dashboard shows this many accounts and recent entries on a computer, and
// fewer on a phone (PHONE_*), so the page stays short; the rest are a tap away.
const ACCOUNTS_SHOWN = 6;
const PHONE_ACCOUNTS = 4;
const RECENT_SHOWN = 8;
const PHONE_RECENT = 5;
// Budgets: the ones closest to their limit (every one that's over, at least).
const BUDGETS_SHOWN = 3;
// Hides a row past the phone's share below the sm breakpoint.
const phoneOnly = (i: number, shown: number) => (i >= shown ? 'max-sm:hidden' : '');

function LocalOnlyWarning() {
  const { google } = useAuth();
  const [dismissed, setDismissed] = useState(
    () => localStorage.getItem('et-sync-warning-dismissed') === '1',
  );
  if (google || dismissed) return null;

  const dismiss = () => {
    localStorage.setItem('et-sync-warning-dismissed', '1');
    setDismissed(true);
  };

  return (
    <div className="flex items-start gap-3 rounded-xl border border-warning/40 bg-warning/10 p-4 text-warning">
      <AlertTriangle size={18} className="mt-0.5 shrink-0 text-warning" />
      <div className="min-w-0 flex-1 text-sm">
        <span className="font-medium">Your data is only on this device.</span>{' '}
        Clearing your browser or losing this device would erase it, with no way to get it back. Turn
        on sync to keep a copy in Google Drive, or download a backup now and then.
        <div className="mt-2">
          <Link
            to="/settings"
            className="inline-flex items-center gap-1 rounded-md bg-warning/20 px-2.5 py-1 text-xs font-medium text-warning transition hover:bg-warning/30"
          >
            Set up sync <ArrowRight size={13} />
          </Link>
        </div>
      </div>
      <button
        type="button"
        onClick={dismiss}
        aria-label="Dismiss"
        className="shrink-0 rounded p-1 text-warning/70 transition hover:bg-warning/20 hover:text-warning"
      >
        <X size={16} />
      </button>
    </div>
  );
}

interface GettingStartedStep {
  done: boolean;
  label: string;
  desc: string;
  to: string;
  cta: string;
}

// A friendly first-run checklist. Each step's tick is derived from real data —
// so it stays honest: adding an entry or an account, a budget or turning on sync
// checks the box for you. Auto-hides once every step is done or once dismissed.
function GettingStarted({ steps, onDismiss }: { steps: GettingStartedStep[]; onDismiss: () => void }) {
  const doneCount = steps.filter((s) => s.done).length;
  return (
    <Card className="relative border-brand-500/30 bg-brand-500/[0.05]">
      <button
        type="button"
        onClick={onDismiss}
        aria-label="Dismiss getting started"
        className="absolute right-3 top-3 rounded p-1 text-slate-400 transition hover:bg-slate-800 hover:text-slate-200"
      >
        <X size={16} />
      </button>
      <div className="font-display text-lg font-semibold text-slate-100">Welcome to Copper</div>
      <p className="mb-4 mt-0.5 text-sm text-slate-400">
        A few steps to make it yours — {doneCount} of {steps.length} done.
      </p>
      <ol className="space-y-3">
        {steps.map((s, i) => (
          <li key={s.to} className="flex items-center gap-3">
            <span
              className={`flex h-6 w-6 shrink-0 items-center justify-center rounded-full text-xs font-semibold ${
                s.done ? 'bg-brand-500 text-white' : 'border border-slate-500 text-slate-400'
              }`}
            >
              {s.done ? <Check size={14} /> : i + 1}
            </span>
            <div className="min-w-0 flex-1">
              <div
                className={`text-sm font-medium ${
                  s.done ? 'text-slate-500 line-through' : 'text-slate-100'
                }`}
              >
                {s.label}
              </div>
              {!s.done && <div className="text-xs text-slate-500">{s.desc}</div>}
            </div>
            {!s.done && (
              <Link
                to={s.to}
                className="inline-flex shrink-0 items-center gap-1 rounded-md bg-brand-500/15 px-2.5 py-1 text-xs font-medium text-brand-400 transition hover:bg-brand-500/25"
              >
                {s.cta} <ArrowRight size={12} />
              </Link>
            )}
          </li>
        ))}
      </ol>
    </Card>
  );
}

// Tailwind's `xl`: where the Dashboard has two columns.
const WIDE = '(min-width: 1280px)';
const useWide = () =>
  useSyncExternalStore(
    (onChange) => {
      const q = matchMedia(WIDE);
      q.addEventListener('change', onChange);
      return () => q.removeEventListener('change', onChange);
    },
    () => matchMedia(WIDE).matches,
  );

export function Dashboard() {
  const wide = useWide();
  const now = useMemo(() => new Date(), []);
  const monthFrom = toDateString(startOfMonth(now));
  const { defaultCurrency, fxRates } = useAppSettings();


  const accountsState = useQuery<Account[]>(
    useCallback((d) => listAccounts(d), []),
    { deps: ['accounts'], cacheKey: 'accounts', keep: true },
  );
  // Kept between visits: the balance shows the moment the app opens, from what
  // it was last time, and pulses until it's been counted again (seconds on a
  // big book on a phone).
  const balancesState = useQuery<AccountBalance[]>(
    useCallback((d) => getAccountBalances(d), []),
    { deps: ['accounts', 'transactions'], cacheKey: 'account-balances', keep: true },
  );
  const stale = !!(accountsState.stale || balancesState.stale);
  const updating = stale ? 'motion-safe:animate-pulse' : '';
  // The total is the account cards added up (each counted the same way), so
  // it comes with them rather than as another pass over every entry.
  const totals = useMemo<CurrencyTotal[] | null>(() => {
    if (!accountsState.data || !balancesState.data) return null;
    const balance = new Map(balancesState.data.map((b) => [b.account_id, b.balance_minor]));
    const byCurrency = new Map<string, CurrencyTotal>();
    for (const a of accountsState.data) {
      if (!a.include_in_total) continue;
      const t = byCurrency.get(a.currency) ?? { currency: a.currency, balance_minor: 0, account_count: 0 };
      t.balance_minor += balance.get(a.id) ?? a.opening_balance_minor;
      t.account_count += 1;
      byCurrency.set(a.currency, t);
    }
    return [...byCurrency.values()].sort((x, y) => y.balance_minor - x.balance_minor);
  }, [accountsState.data, balancesState.data]);
  const recentState = useQuery<TransactionWithMeta[]>(
    // Up to today: scheduled future entries (e.g. loan EMIs) aren't "recent".
    useCallback((d) => listTransactions(d, { limit: RECENT_SHOWN, dateTo: toDateString() }), []),
    { deps: ['transactions'], cacheKey: 'dashboard:recent' },
  );
  const budgetsState = useQuery<BudgetWithSpent[]>(
    useCallback(
      (d) => getBudgetsWithSpent(d, monthFrom, defaultCurrency, fxRates),
      [monthFrom, defaultCurrency, fxRates],
    ),
    {
      deps: ['budgets', 'transactions', 'accounts', 'categories'],
      cacheKey: `dashboard:budgets:${monthFrom}:${defaultCurrency}:${JSON.stringify(fxRates)}`,
    },
  );

  const accounts = accountsState.data ?? [];
  const balances = useMemo(() => {
    const m = new Map<string, number>();
    for (const b of balancesState.data ?? []) m.set(b.account_id, b.balance_minor);
    return m;
  }, [balancesState.data]);

  const recent = recentState.data ?? [];
  const sortedAccounts = useSortedAccounts(accounts, getSavedOrder(), balances);
  const topAccounts = sortedAccounts.slice(0, ACCOUNTS_SHOWN);
  const budgets = budgetsState.data ?? [];

  const { google } = useAuth();
  const [gsDismissed, setGsDismissed] = useState(
    () => localStorage.getItem('et-getting-started-dismissed') === '1',
  );
  const gettingStartedSteps: GettingStartedStep[] = [
    {
      done: recent.length > 0,
      label: 'Record your first transaction',
      desc: 'Tap Add to log an expense or income. Have them in a spreadsheet? Import it in Settings › Your data.',
      to: '/add',
      cta: 'Add',
    },
    {
      done: accounts.length > 1,
      label: 'Add your other accounts',
      desc: 'Banks, cards and loans, so you see what you owe and have left.',
      to: '/accounts',
      cta: 'Add',
    },
    {
      done: !!google,
      label: 'Keep your data safe',
      desc: 'Turn on Drive sync, or download a backup.',
      to: '/settings',
      cta: 'Set up',
    },
    {
      done: budgets.length > 0,
      label: 'Set a monthly budget',
      desc: 'Optional — pick a category and a limit to track spending.',
      to: '/budgets',
      cta: 'Create',
    },
  ];
  // While a first pull is streaming the ledger in, both the checklist ("record
  // your first transaction") and the local-only warning are wrong — the data is
  // arriving. The SyncSetupScreen covers the app during it anyway.
  const firstPull = useIsFirstPull();
  const showGettingStarted =
    // One account can be all someone has: that step alone doesn't bring the list back.
    !firstPull && !gsDismissed && !gettingStartedSteps.every((s) => s.done || s.to === '/accounts');

  return (
    <PageShell title="Dashboard" subtitle="Overview of accounts, budgets and recent activity">
      {showGettingStarted ? (
        <GettingStarted
          steps={gettingStartedSteps}
          onDismiss={() => {
            localStorage.setItem('et-getting-started-dismissed', '1');
            setGsDismissed(true);
          }}
        />
      ) : firstPull ? null : (
        <LocalOnlyWarning />
      )}
      {!firstPull && <NameDevicePrompt />}
      {/* Two columns on a wide screen: the balance and how the month is going on
          the left; what needs doing, the accounts and latest entries on the right.
          One on a phone, To do after the glance. Its card hides when there's
          nothing to do, so it loads last and comes in below what's shown first. */}
      <div className="grid items-start gap-6 xl:grid-cols-2">
        <div className="min-w-0 space-y-6">
          <TotalBalanceCard totals={totals} stale={stale} />
          <Glance />
          {!wide && <ToDoCard accounts={accounts} />}
          <BudgetsCard budgets={budgets} />
        </div>
        <div className="min-w-0 space-y-6">
        {wide && <ToDoCard accounts={accounts} />}
        {/* The first few accounts, in the order picked on the Accounts page
            (most used by default), so the ones in daily use are right here. */}
        {accounts.length > 0 && (
          <Card>
            <div className="mb-2 flex items-center justify-between gap-3">
              <h3 className="text-sm font-semibold text-slate-300">Accounts</h3>
              <Link to="/accounts" className="text-xs font-medium text-brand-400 hover:text-brand-300">
                {accounts.length > ACCOUNTS_SHOWN ? (
                `All ${accounts.length} accounts →`
              ) : accounts.length > PHONE_ACCOUNTS ? (
                <>
                  <span className="sm:hidden">All {accounts.length} accounts →</span>
                  <span className="max-sm:hidden">Manage →</span>
                </>
              ) : (
                'Manage →'
              )}
              </Link>
            </div>
            <div className="grid divide-y divide-slate-800 sm:grid-cols-2 sm:gap-x-8 sm:divide-y-0 xl:grid-cols-1 xl:divide-y xl:divide-slate-800/60">
              {topAccounts.map((a, i) => {
                const balance = balances.get(a.id) ?? a.opening_balance_minor;
                return (
                  <Link
                    key={a.id}
                    to={`/transactions?account=${a.id}`}
                    state={{ fromHome: true }}
                    className={`flex items-center justify-between gap-3 rounded-lg px-1 py-2.5 transition hover:bg-slate-800/50 sm:border-b sm:border-slate-800/60 xl:border-b-0 ${phoneOnly(i, PHONE_ACCOUNTS)}`}
                  >
                    <div className="flex min-w-0 items-center gap-2.5">
                      <AccountGlyph account={a} />
                      <div className="min-w-0">
                        <div className="truncate text-sm font-medium text-slate-50">{a.name}</div>
                        <div className="text-[11px] text-slate-500">
                          {a.type.replace('_', ' ')}
                          {a.include_in_total === 0 && ' · not counted'}
                        </div>
                      </div>
                    </div>
                    <Money
                      minor={balance}
                      currency={a.currency}
                      className={`shrink-0 font-display text-base font-semibold tabular-nums ${updating} ${
                        balance < 0 ? 'text-clay-400' : 'text-slate-100'
                      }`}
                    />
                  </Link>
                );
              })}
            </div>
          </Card>
        )}
        <Card>
          <div className="mb-3 flex items-center justify-between">
            <h3 className="text-sm font-semibold text-slate-300">Recent transactions</h3>
            <Link to="/transactions" className="flex items-center gap-1 text-xs text-brand-400 hover:underline">
              View all
              <ArrowRight className="h-3 w-3" />
            </Link>
          </div>
          {recentState.data === null ? (
            <LoadingRows />
          ) : recent.length === 0 ? (
            <EmptyState
              title="No transactions yet"
              description="Tap Add to record your first expense or income."
            />
          ) : (
            <div className="divide-y divide-slate-800">
              {recent.map((tx, i) => {
                const route = transferRoute(tx);
                return (
                <div key={tx.id} className={`flex items-center justify-between py-2.5 ${phoneOnly(i, PHONE_RECENT)}`}>
                  <div className="flex min-w-0 items-center gap-3">
                    {tx.kind === 'transfer' ? (
                      <span className="inline-flex h-8 w-8 shrink-0 items-center justify-center rounded-full bg-slate-800 text-slate-400">
                        ↔
                      </span>
                    ) : (
                      <CategoryCoin
                        name={tx.category_name ?? 'Uncategorized'}
                        color={tx.category_color}
                        icon={tx.category_icon}
                        size="sm"
                      />
                    )}
                    <div className="min-w-0">
                      <div className="truncate text-sm text-slate-100">
                        {tx.kind === 'transfer' ? (isLoanPayment(tx) ? 'Loan payment' : 'Transfer') : tx.category_name ?? 'Uncategorized'}
                      </div>
                      <div className="flex min-w-0 items-center gap-1 text-xs text-slate-500">
                        <span className="shrink-0">{formatRelativeDate(tx.occurred_on)} ·</span>
                        {!route && <AccountGlyph account={{ icon: tx.account_icon, type: tx.account_type }} size="xs" />}
                        <span className="truncate">
                          {route ?? tx.account_name}
                          {paymentSplit(tx) ? ` · ${paymentSplit(tx)}` : ''}
                          {tx.note ? ` · ${tx.note}` : ''}
                        </span>
                      </div>
                    </div>
                  </div>
                  {route ? (
                    <div className="pl-2">
                      <TransferAmount t={tx} className="font-display" />
                    </div>
                  ) : (
                  <div
                    className={`shrink-0 pl-2 font-display tabular-nums text-sm font-semibold ${
                      tx.amount_minor < 0 ? 'text-clay-400' : 'text-mint-400'
                    }`}
                  >
                    {formatMoney(tx.amount_minor, tx.account_currency, { signed: true })}
                  </div>
                  )}
                </div>
                );
              })}
            </div>
          )}
        </Card>
        </div>
      </div>
    </PageShell>
  );
}

/**
 * The budgets closest to their limit (every one that's over, at least), so the
 * card stays short however many there are. Budgets has them all.
 */
function BudgetsCard({ budgets }: { budgets: BudgetWithSpent[] }) {
  if (budgets.length === 0) return null;
  const used = (b: BudgetWithSpent) => (b.amount_minor > 0 ? b.spent_minor / b.amount_minor : 0);
  const over = budgets.filter((b) => b.spent_minor > b.amount_minor).length;
  const shown = [...budgets].sort((a, b) => used(b) - used(a)).slice(0, Math.max(BUDGETS_SHOWN, over));
  return (
    <Card>
      <div className="mb-3 flex items-center justify-between gap-3">
        <h3 className="flex items-center gap-2 text-sm font-semibold text-slate-300">
          Budgets
          {over > 0 && (
            <span className="inline-flex items-center gap-1 text-xs font-medium text-clay-400">
              <AlertTriangle className="h-3.5 w-3.5" />
              {over} over
            </span>
          )}
        </h3>
        <Link to="/budgets" className="flex items-center gap-1 text-xs text-brand-400 hover:underline">
          {budgets.length > shown.length ? `All ${budgets.length} budgets` : 'Manage'}
          <ArrowRight className="h-3 w-3" />
        </Link>
      </div>
      <div className="space-y-3">
        {shown.map((b) => {
          const pct = Math.min(used(b) * 100, 100);
          const isOver = b.spent_minor > b.amount_minor;
          const barColor = isOver ? 'bg-clay-500' : pct > 80 ? 'bg-warning' : 'bg-mint-500';
          return (
            <div key={b.id}>
              <div className="mb-1 flex items-center justify-between text-xs">
                <span className="flex min-w-0 items-center gap-1.5 text-slate-300">
                  <Glyph icon={b.category_icon} className="h-3.5 w-3.5 shrink-0 text-slate-400" />
                  <span className="truncate">{b.category_path}</span>
                </span>
                <span className={`shrink-0 pl-2 tabular-nums ${isOver ? 'text-clay-400' : 'text-slate-500'}`}>
                  {isOver
                    ? `Over by ${formatMoney(b.spent_minor - b.amount_minor, b.currency)}`
                    : `${formatMoney(b.amount_minor - b.spent_minor, b.currency)} left`}
                </span>
              </div>
              <div className="h-1.5 rounded-full bg-slate-800">
                <div className={`h-full rounded-full transition-all ${barColor}`} style={{ width: `${pct}%` }} />
              </div>
            </div>
          );
        })}
      </div>
    </Card>
  );
}

/** Placeholder rows while a query is still running, so a slow load doesn't read as "empty". */
function LoadingRows() {
  return (
    <div role="status" className="divide-y divide-slate-800">
      <span className="sr-only">Loading…</span>
      {[0, 1, 2].map((i) => (
        <div key={i} className="flex items-center gap-3 py-2.5 motion-safe:animate-pulse">
          <div className="h-8 w-8 shrink-0 rounded-full bg-slate-800" />
          <div className="flex-1 space-y-1.5">
            <div className="h-3 w-1/3 rounded bg-slate-800" />
            <div className="h-2.5 w-1/4 rounded bg-slate-800/70" />
          </div>
          <div className="h-3 w-16 rounded bg-slate-800" />
        </div>
      ))}
    </div>
  );
}

function TotalBalanceCard({ totals, stale }: { totals: CurrencyTotal[] | null; stale: boolean }) {
  if (totals === null) {
    return (
      <Card>
        <div role="status" className="motion-safe:animate-pulse">
          <span className="sr-only">Loading…</span>
          <div className="h-3 w-24 rounded bg-slate-800" />
          <div className="mt-4 h-7 w-40 rounded bg-slate-800" />
        </div>
      </Card>
    );
  }
  if (totals.length === 0) {
    return (
      <Card>
        <div className="flex items-center gap-3">
          <div className="rounded-lg bg-slate-800 p-2">
            <Wallet className="h-5 w-5 text-slate-400" />
          </div>
          <div>
            <div className="text-xs uppercase tracking-wide text-slate-500">Total balance</div>
            <div className="text-sm text-slate-400">No accounts yet</div>
          </div>
        </div>
      </Card>
    );
  }

  const accountsText = (t: CurrencyTotal) => `${t.account_count} account${t.account_count === 1 ? '' : 's'} · ${t.currency}`;
  // One currency: its count goes on the heading's line, keeping the card short.
  // Several: each total keeps its own count under it.
  const single = totals.length === 1;
  return (
    <Card>
      <div className="flex items-center gap-2 text-xs text-slate-500">
        <Wallet className="h-3.5 w-3.5" />
        <span className="uppercase tracking-wide">Total balance</span>
        <InfoHint label="How the balance is calculated" title="As of today">
          Balances count transactions up to today only. Future-dated entries —
          scheduled EMIs and the like — aren’t included until their date arrives.
        </InfoHint>
        {stale && <span className="sr-only">Updating…</span>}
        {single && <span className="ml-auto">{accountsText(totals[0])}</span>}
      </div>
      <div className={`mt-3 grid gap-4 ${totals.length > 1 ? 'sm:grid-cols-2 lg:grid-cols-3 xl:grid-cols-1' : ''}`}>
        {totals.map((t) => {
          // No icon at zero: a flat dash beside $0.00 reads as a minus sign.
          const TrendIcon = t.balance_minor > 0 ? TrendingUp : t.balance_minor < 0 ? TrendingDown : null;
          const color =
            t.balance_minor > 0
              ? 'text-mint-400'
              : t.balance_minor < 0
                ? 'text-clay-400'
                : 'text-slate-400';
          return (
            <div key={t.currency}>
              <div className={`flex items-center gap-2 ${color}`}>
                {TrendIcon && <TrendIcon className="h-5 w-5 shrink-0" />}
                <Money
                  minor={t.balance_minor}
                  currency={t.currency}
                  className={`whitespace-nowrap font-display text-3xl font-semibold tabular-nums sm:text-4xl ${
                    stale ? 'motion-safe:animate-pulse' : ''
                  }`}
                />
              </div>
              {!single && <div className="mt-1 text-xs text-slate-500">{accountsText(t)}</div>}
            </div>
          );
        })}
      </div>
    </Card>
  );
}
