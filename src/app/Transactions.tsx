import { useCallback, useEffect, useMemo, useState } from 'react';
import { DateField } from '@/components/ui/DateField';
import { AccountGlyph, accountOptions } from '@/components/accountOptions';
import { RecurringList } from './Recurring';
import { Link, useNavigate, useSearchParams } from 'react-router-dom';
import { CalendarClock, Check, Plus } from 'lucide-react';
import { listCardPlans } from '@/db/queries/cardPlans';
import { planProgress, progressLabel } from '@/features/creditCards/plans';
import { PageShell } from './PageShell';
import { Button } from '@/components/ui/Button';
import { Card, EmptyState, LoadingRows } from '@/components/ui/Card';
import { Input, Select, Textarea } from '@/components/ui/Input';
import { Combobox } from '@/components/ui/Combobox';
import { InfoHint } from '@/components/ui/InfoHint';
import { Modal } from '@/components/ui/Modal';
import { CategoryCoin } from '@/components/ui/CategoryCoin';
import { useDB } from '@/db/DBProvider';
import { prefetchQuery, useQuery } from '@/db/useQuery';
import type { DB } from '@/db/wasm';
import { getAccountFlows, getDailyBalances, listAccounts } from '@/db/queries/accounts';
import { categoryPaths, listCategories } from '@/db/queries/categories';
import {
  bulkDeleteTransactions,
  bulkSetCategory,
  deleteTransaction,
  listTransactions,
  searchTransactions,
  summarizeTransactions,
  updateTransaction,
  type TransactionWithMeta,
} from '@/db/queries/transactions';
import {
  listTags,
  listTxTagLinks,
  bulkAddTag,
  getTagIdsForTransaction,
  setTransactionTags,
} from '@/db/queries/tags';
import { TagChip, TagPicker } from '@/components/ui/TagPicker';
import { EntityHistory } from './Activity';
import { InstalmentPlanSection, PlanIncomplete, usePlanDeleteWarning, type PendingPlan } from './InstalmentPlanSection';
import { TransferModal } from './TransferModal';
import { NoteSuggestions, usePastNotes } from '@/components/NoteSuggestions';
import { suggestNotes } from '@/lib/noteSuggestions';
import { offerUndo } from './Shortcuts';
import type { Tag, Transaction, TransactionKind } from '@/db/types';
import { formatMoney, parseAmount, fromMinor } from '@/lib/money';
import { useAppSettings, useConvert, useDefaultCurrency } from './AppSettingsProvider';
import { addDays, formatRelativeDate, toDateString } from '@/lib/dates';
import { Glyph } from '@/components/ui/Glyph';
import { TransferAmount, isLoanPayment, paymentSplit, transferRoute } from '@/components/transfer';
import { LoanPaymentModal } from './LoanPaymentModal';
import { ExpectedList, expectedFor } from './ExpectedList';
import { useExpected } from '@/features/cashflow/useExpected';
import { WaitingRow, useWaiting } from './ToDo';

function useDebouncedValue<T>(value: T, delayMs: number): T {
  const [debounced, setDebounced] = useState(value);
  useEffect(() => {
    const id = setTimeout(() => setDebounced(value), delayMs);
    return () => clearTimeout(id);
  }, [value, delayMs]);
  return debounced;
}


const PAGE_SIZE = 50;

// What the list's remembered results are filed under: the filters, the day (the
// list splits past from upcoming at today) and, for a search, the currency it
// ranks amounts in.
const listCacheKey = (filterKey: string, today: string, searchCurrency: string) =>
  `tx:${filterKey}:${today}:${searchCurrency}`;

/** Reads the unfiltered list ahead of time, so Transactions opens with it. */
export function warmTransactionsPage(db: DB) {
  const key = listCacheKey(filterKeyOf(NO_FILTERS, ''), toDateString(), '');
  prefetchQuery(db, `past:${PAGE_SIZE}:${key}`, (d) => listTransactions(d, { dateTo: toDateString(), limit: PAGE_SIZE + 1 }));
  prefetchQuery(db, `upcoming:${key}`, (d) =>
    listTransactions(d, { dateFrom: toDateString(addDays(new Date(), 1)), limit: UPCOMING_LIMIT }),
  );
}
/** Scheduled entries all show at once (folded); this only guards against runaway rules. */
const UPCOMING_LIMIT = 2000;

type Filters = {
  accountId: string;
  categoryId: string;
  tagId: string;
  kind: '' | TransactionKind;
  dateFrom: string;
  dateTo: string;
  search: string;
  /** '' newest first; 'amount' largest first. */
  sort: '' | 'amount';
};
// Filters live in the address, so they're still set on coming back to the page
// (after adding an entry, say) and an account card can link straight to its own.
const FILTER_PARAMS: Record<keyof Filters, string> = {
  accountId: 'account',
  categoryId: 'category',
  tagId: 'tag',
  kind: 'type',
  dateFrom: 'from',
  dateTo: 'to',
  search: 'q',
  sort: 'sort',
};
const NO_FILTERS: Filters = { accountId: '', categoryId: '', tagId: '', kind: '', dateFrom: '', dateTo: '', search: '', sort: '' };
const filterKeyOf = (f: Filters, search: string) =>
  JSON.stringify([f.accountId, f.categoryId, f.tagId, f.kind, f.dateFrom, f.dateTo, search, f.sort]);
const filtersFrom = (params: URLSearchParams): Filters =>
  Object.fromEntries(
    Object.entries(FILTER_PARAMS).map(([key, param]) => [key, params.get(param) ?? '']),
  ) as Filters;

export function Transactions() {
  const [editing, setEditing] = useState<TransactionWithMeta | null>(null);
  const [showTransfer, setShowTransfer] = useState(false);
  // Phones only: the filters fill the first screen, so they start folded away.
  const [showFilters, setShowFilters] = useState(false);
  const [selectMode, setSelectMode] = useState(false);
  const [selected, setSelected] = useState<Set<string>>(new Set());
  // Whether the folded Upcoming list is open: "Select all shown" only picks what's on screen.
  const [upcomingOpen, setUpcomingOpen] = useState(false);
  const [showRecat, setShowRecat] = useState(false);
  const [confirmDelete, setConfirmDelete] = useState(false);

  const navigate = useNavigate();
  const [searchParams, setSearchParams] = useSearchParams();
  const view = searchParams.get('view') === 'recurring' ? 'recurring' : 'all';
  const filters = useMemo(() => filtersFrom(searchParams), [searchParams]);
  // Replaces the page's history entry: changing a filter isn't a step to go back through.
  const setFilters = useCallback(
    (next: Filters | ((f: Filters) => Filters)) =>
      setSearchParams(
        (params) => {
          const value = typeof next === 'function' ? next(filtersFrom(params)) : next;
          const out = new URLSearchParams();
          for (const [key, param] of Object.entries(FILTER_PARAMS)) {
            const v = value[key as keyof Filters];
            if (v) out.set(param, v);
          }
          return out;
        },
        { replace: true },
      ),
    [setSearchParams],
  );
  // Phones: a pick from a list folds the filters away and goes back up, so the
  // results are in view. Dates and search leave them open: a range takes two
  // picks, and search is typed.
  const pickFilter = (change: Partial<Filters>) => {
    setFilters((f) => ({ ...f, ...change }));
    if (showFilters) {
      setShowFilters(false);
      window.scrollTo({ top: 0 });
    }
  };
  const db = useDB();

  // `?entry=<id>` opens that entry (`?edit=` is the Recurring tab's, for a rule); with `&plan=1`, its instalment plan form too
  // (Add, with "Pay in instalments" on, saves the entry and comes here).
  const [planFirst, setPlanFirst] = useState(false);
  const openId = searchParams.get('entry');
  const wantPlan = searchParams.get('plan') === '1';
  useEffect(() => {
    if (!openId) return;
    void listTransactions(db, { id: openId, limit: 1 }).then(([t]) => {
      if (!t) return;
      setPlanFirst(wantPlan);
      setEditing(t);
    });
    setSearchParams(
      (p) => {
        p.delete('entry');
        p.delete('plan');
        return p;
      },
      { replace: true },
    );
  }, [openId, wantPlan, db, setSearchParams]);
  // Results are remembered (cacheKey), so coming back shows the page at once
  // while it refreshes.
  const accountsQuery = useQuery(useCallback((db) => listAccounts(db, false), []), {
    deps: ['accounts'],
    cacheKey: 'accounts',
  });
  const categoriesQuery = useQuery(useCallback((db) => listCategories(db, false), []), {
    deps: ['categories'],
    cacheKey: 'categories',
  });
  const tagsQuery = useQuery<Tag[]>(useCallback((db) => listTags(db, false), []), { deps: ['tags'], cacheKey: 'tags' });
  const linksQuery = useQuery(useCallback((db) => listTxTagLinks(db), []), {
    deps: ['transaction_tags'],
    cacheKey: 'tag-links',
  });

  const tagsById = useMemo(
    () => new Map((tagsQuery.data ?? []).map((t) => [t.id, t])),
    [tagsQuery.data],
  );
  // Entries paid in instalments on a card say how far along they are.
  const plansQuery = useQuery(useCallback((db) => listCardPlans(db), []), {
    deps: ['card_plans', 'transactions', 'accounts'],
    cacheKey: 'card-plans',
    priority: 'later',
  });
  const planLabelByTx = useMemo(() => {
    const today = toDateString();
    return new Map(
      (plansQuery.data ?? []).map((p) => [p.transaction_id, progressLabel(planProgress(p, p.statement_day, today))]),
    );
  }, [plansQuery.data]);
  const tagsByTx = useMemo(() => {
    const m = new Map<string, Tag[]>();
    for (const l of linksQuery.data ?? []) {
      const t = tagsById.get(l.tag_id);
      if (!t) continue;
      const arr = m.get(l.transaction_id) ?? [];
      arr.push(t);
      m.set(l.transaction_id, arr);
    }
    return m;
  }, [linksQuery.data, tagsById]);

  const toggleSelected = (id: string) =>
    setSelected((cur) => {
      const next = new Set(cur);
      if (next.has(id)) next.delete(id);
      else next.add(id);
      return next;
    });

  const exitSelect = () => {
    setSelectMode(false);
    setSelected(new Set());
  };

  const assignSelectedToTag = async (tagId: string) => {
    if (!tagId || selected.size === 0) return;
    await bulkAddTag(db, [...selected], tagId);
    setSelected(new Set());
  };

  const recategorizeSelected = async (categoryId: string) => {
    if (!categoryId || selected.size === 0) return;
    await bulkSetCategory(db, [...selected], categoryId);
    setShowRecat(false);
    setSelected(new Set());
  };

  const deleteSelected = async () => {
    if (selected.size === 0) return;
    await bulkDeleteTransactions(db, [...selected]);
    offerUndo(`Deleted ${selected.size === 1 ? '1 entry' : `${selected.size} entries`}`);
    setConfirmDelete(false);
    // Done picking: the bar would sit under the Undo notice.
    exitSelect();
  };

  const defaultCurrency = useDefaultCurrency();
  const toMain = useConvert();
  const { fxRates } = useAppSettings();
  // Debounce only the text query so each keystroke doesn't re-scan the table.
  const debouncedSearch = useDebouncedValue(filters.search, 250);

  const today = toDateString();
  const tomorrow = toDateString(addDays(new Date(), 1));
  // Past entries come a page at a time; "Load more" asks for another page.
  const [pageLimit, setPageLimit] = useState(PAGE_SIZE);
  const filterKey = filterKeyOf(filters, debouncedSearch);
  // New filters also drop the selection: a bulk delete must only ever touch
  // entries that are on screen.
  useEffect(() => {
    setPageLimit(PAGE_SIZE);
    setSelected(new Set());
  }, [filterKey]);

  // Past and upcoming are queried separately: scheduled entries (years of loan
  // EMIs, say) sort first, and in one capped query they crowded out the past.
  const makeLoader = useCallback(
    (range: { dateFrom?: string; dateTo?: string }, limit: number, largestFirst = false) =>
      async (db: import('@/db/wasm').DB) => {
        if (range.dateFrom && range.dateTo && range.dateFrom > range.dateTo) return Promise.resolve([]);
        const base = {
          accountId: filters.accountId || undefined,
          categoryId: filters.categoryId || undefined,
          tagId: filters.tagId || undefined,
          kind: filters.kind || undefined,
          ...range,
          limit,
          // Sizes compare in the main currency: what a minor unit of each
          // currency in the book is worth (archived accounts' too).
          byAmount: largestFirst
            ? Object.fromEntries(
                (await db.execA<[string]>('SELECT DISTINCT currency FROM accounts')).map(([c]) => [c, toMain(1_000_000, c) / 1_000_000]),
              )
            : undefined,
        };
        const q = debouncedSearch.trim();
        return q ? searchTransactions(db, q, base, defaultCurrency) : listTransactions(db, base);
      },
    [filters.accountId, filters.categoryId, filters.tagId, filters.kind, debouncedSearch, defaultCurrency, toMain],
  );
  const txDeps = ['transactions', 'accounts', 'categories', 'transaction_tags'];
  const byAmount = filters.sort === 'amount';
  // The order only matters to the past list (its key adds it): Upcoming and the totals stay put.
  const listKey = listCacheKey(filterKeyOf({ ...filters, sort: '' }, debouncedSearch), today, debouncedSearch ? defaultCurrency : '');
  const pastQuery = useQuery(
    useMemo(
      () =>
        makeLoader(
          {
            dateFrom: filters.dateFrom || undefined,
            dateTo: filters.dateTo && filters.dateTo < today ? filters.dateTo : today,
          },
          // One extra row tells us whether there's more to load.
          pageLimit + 1,
          byAmount,
        ),
      [makeLoader, filters.dateFrom, filters.dateTo, today, pageLimit, byAmount],
    ),
    // Largest first also depends on the rates it compares with.
    { deps: txDeps, cacheKey: `past:${pageLimit}:${listKey}${byAmount ? `:amount:${defaultCurrency}:${JSON.stringify(fxRates)}` : ''}` },
  );
  const upcomingQuery = useQuery(
    useMemo(
      () =>
        makeLoader(
          {
            dateFrom: filters.dateFrom && filters.dateFrom > tomorrow ? filters.dateFrom : tomorrow,
            dateTo: filters.dateTo || undefined,
          },
          UPCOMING_LIMIT,
        ),
      [makeLoader, filters.dateFrom, filters.dateTo, tomorrow],
    ),
    { deps: txDeps, cacheKey: `upcoming:${listKey}` },
  );
  // How many past entries match, and what they add up to.
  const summaryQuery = useQuery(
    useMemo(
      () => (db: import('@/db/wasm').DB) =>
        summarizeTransactions(
          db,
          {
            accountId: filters.accountId || undefined,
            categoryId: filters.categoryId || undefined,
            tagId: filters.tagId || undefined,
            kind: filters.kind || undefined,
            dateFrom: filters.dateFrom || undefined,
            dateTo: filters.dateTo && filters.dateTo < today ? filters.dateTo : today,
          },
          debouncedSearch,
          defaultCurrency,
        ),
      [filters.accountId, filters.categoryId, filters.tagId, filters.kind, filters.dateFrom, filters.dateTo, today, debouncedSearch, defaultCurrency],
    ),
    // The totals come after the list they sum up.
    { deps: txDeps, cacheKey: `summary:${listKey}`, priority: 'later' },
  );
  const summary = useMemo(() => {
    let count = 0;
    let spent = 0;
    let received = 0;
    for (const r of summaryQuery.data ?? []) {
      count += r.n;
      if (r.kind === 'expense') spent += toMain(r.total, r.currency);
      if (r.kind === 'income') received += toMain(r.total, r.currency);
    }
    return { count, spent, received };
  }, [summaryQuery.data, toMain]);
  const pastRows = pastQuery.data ?? [];
  const hasMore = pastRows.length > pageLimit;
  const loaded = pastQuery.data !== null && upcomingQuery.data !== null;
  // What Copper expects but isn't an entry yet (EMIs, card instalments, repeating
  // entries): shown unfiltered or for one account, where it's clear what they are.
  // Not card bills: a bill pays for entries already here, so it isn't an entry to
  // come. Cashflow and the card itself show those.
  const allExpected = useExpected(30, 'later').items;
  const expected = useMemo(() => {
    if (filters.categoryId || filters.tagId || filters.kind || filters.dateFrom || filters.dateTo || debouncedSearch.trim())
      return [];
    return (allExpected ?? []).filter(
      (e) =>
        e.amount !== 0 &&
        e.source.kind !== 'card-bill' &&
        // Waiting ones have their own list, with Add and Skip.
        !e.waiting &&
        (!filters.accountId || expectedFor(e, filters.accountId)),
    );
  }, [allExpected, filters, debouncedSearch]);
  // Repeating entries that ask first, due and waiting: always open at the top, like the Dashboard's To do.
  const allWaiting = useWaiting().data;
  const waiting = useMemo(() => {
    if (filters.categoryId || filters.tagId || filters.kind || filters.dateFrom || filters.dateTo || debouncedSearch.trim())
      return [];
    return (allWaiting ?? []).filter((w) => !filters.accountId || w.template.account_id === filters.accountId);
  }, [allWaiting, filters, debouncedSearch]);
  const nothing =
    loaded && pastRows.length === 0 && upcomingQuery.data!.length === 0 && expected.length === 0 && waiting.length === 0;

  const past = useMemo(() => groupByDate(pastRows.slice(0, pageLimit)), [pastRows, pageLimit]);
  const selectedKinds = useMemo(
    () => new Set([...pastRows, ...(upcomingQuery.data ?? [])].filter((t) => selected.has(t.id)).map((t) => t.kind)),
    [pastRows, upcomingQuery.data, selected],
  );
  // Soonest first: "what's coming next" reads top-down.
  const upcoming = useMemo(() => groupByDate(upcomingQuery.data ?? []).reverse(), [upcomingQuery.data]);
  const activeFilters = [
    filters.accountId,
    filters.categoryId,
    filters.tagId,
    filters.kind,
    filters.dateFrom,
    filters.dateTo,
  ].filter(Boolean).length;
  // Filtered to an account (or tag) the list holds single transfer legs.
  const bothLegs = !!filters.accountId || !!filters.tagId;
  // Everything in one account: each day can show the balance it ended on, to
  // tally against a bank or card statement and find the day it goes off.
  const tallying =
    !!filters.accountId && !filters.categoryId && !filters.tagId && !filters.kind && !debouncedSearch.trim();
  const dailyQuery = useQuery(
    useCallback(
      (db: import('@/db/wasm').DB) => (tallying ? getDailyBalances(db, filters.accountId) : Promise.resolve(null)),
      [tallying, filters.accountId],
    ),
    { deps: ['transactions', 'accounts'], cacheKey: `daily:${tallying ? filters.accountId : ''}` },
  );
  const dayBalance = (date: string) => dailyQuery.data?.get(date);
  const flowsQuery = useQuery(
    useCallback(
      (db: import('@/db/wasm').DB) =>
        tallying
          ? getAccountFlows(db, filters.accountId, {
              dateFrom: filters.dateFrom || undefined,
              dateTo: filters.dateTo && filters.dateTo < today ? filters.dateTo : today,
            })
          : Promise.resolve(null),
      [tallying, filters.accountId, filters.dateFrom, filters.dateTo, today],
    ),
    { deps: ['transactions', 'accounts'], cacheKey: `flows:${tallying}:${listKey}` },
  );
  const tallyAccount = tallying ? (accountsQuery.data ?? []).find((a) => a.id === filters.accountId) : undefined;
  const balanceToday = useMemo(() => {
    let latest: number | undefined;
    for (const [day, bal] of dailyQuery.data ?? []) if (day <= today) latest = bal;
    return latest ?? tallyAccount?.opening_balance_minor;
  }, [dailyQuery.data, today, tallyAccount]);
  const upcomingCount = upcoming.reduce((n, [, items]) => n + items.length, 0);
  const upcomingIds = (upcomingQuery.data ?? []).map((t) => t.id);
  // pastRows has one extra row, fetched only to know there's more.
  const shownIds = [...(upcomingOpen ? upcomingIds : []), ...pastRows.slice(0, pageLimit).map((t) => t.id)];
  const selectIds = (ids: string[]) => setSelected((cur) => new Set([...cur, ...ids]));

  // The entries themselves: in a day's group, or (largest first) one flat list
  // where each shows its own date.
  const renderRows = (items: TransactionWithMeta[], showDate: boolean) => (
    <Card className="!p-0">
      <ul className="divide-y divide-slate-800">
        {items.map((t) => {
          const txTags = tagsByTx.get(t.id) ?? [];
          const isSel = selected.has(t.id);
          const route = transferRoute(t);
          // A transfer shows once; its plan sits on the card's side.
          const planLabel = planLabelByTx.get(t.id) ?? (t.transfer_peer_id ? planLabelByTx.get(t.transfer_peer_id) : undefined);
          return (
            <li key={t.id}>
              <button
                onClick={() => (selectMode ? toggleSelected(t.id) : setEditing(t))}
                className={`flex w-full items-center justify-between gap-3 px-4 py-3 text-left hover:bg-slate-800/40 ${
                  isSel ? 'bg-brand-500/10' : ''
                }`}
              >
                <div className="flex min-w-0 items-center gap-3">
                  {selectMode && (
                    <span
                      className={`flex h-5 w-5 shrink-0 items-center justify-center rounded-md border ${
                        isSel ? 'border-brand-400 bg-brand-500 text-white' : 'border-slate-600'
                      }`}
                    >
                      {isSel && <Check className="h-3.5 w-3.5" />}
                    </span>
                  )}
                  {t.kind === 'transfer' ? (
                    <span className="inline-flex h-9 w-9 shrink-0 items-center justify-center rounded-full bg-slate-800 text-slate-400">
                      ↔
                    </span>
                  ) : (
                    <CategoryCoin
                      name={t.category_name ?? 'Uncategorised'}
                      color={t.category_color}
                      icon={t.category_icon}
                      size="sm"
                    />
                  )}
                  <div className="min-w-0">
                    <div className="text-sm font-medium text-slate-50">
                      {t.kind === 'transfer' && isLoanPayment(t)
                        ? 'Loan payment'
                        : (t.category_name ?? (t.kind === 'transfer' ? 'Transfer' : 'Uncategorised'))}
                    </div>
                    <div className="flex min-w-0 items-center gap-1 text-xs text-slate-500">
                      {!route && <AccountGlyph account={{ icon: t.account_icon, type: t.account_type }} size="xs" />}
                      <span className="truncate">
                        {showDate && `${formatRelativeDate(t.occurred_on)} · `}
                        {route ?? t.account_name}
                        {paymentSplit(t) ? ` · ${paymentSplit(t)}` : ''}
                        {t.note ? ` · ${t.note}` : ''}
                      </span>
                    </div>
                    {(txTags.length > 0 || planLabel) && (
                      <div className="mt-1 flex flex-wrap gap-1">
                        {planLabel && (
                          <span className="inline-flex items-center gap-1 rounded-full bg-brand-500/10 px-2 py-0.5 text-[11px] font-medium text-brand-300">
                            <CalendarClock aria-hidden className="h-3 w-3" />
                            {planLabel}
                          </span>
                        )}
                        {txTags.map((tg) => (
                          <TagChip key={tg.id} tag={tg} />
                        ))}
                      </div>
                    )}
                  </div>
                </div>
                {/* Both sides in one row: no sign. One account's own side keeps it. */}
                {route && !bothLegs ? (
                  <TransferAmount t={t} />
                ) : (
                  <div
                    className={`shrink-0 text-sm font-semibold tabular-nums ${
                      t.amount_minor < 0 ? 'text-clay-400' : 'text-mint-400'
                    }`}
                  >
                    {formatMoney(t.amount_minor + (t.interest_minor ?? 0), t.account_currency, { signed: true })}
                  </div>
                )}
              </button>
            </li>
          );
        })}
      </ul>
    </Card>
  );

  // A day's heading and its entries; used for both past and upcoming days.
  const renderDay = ([date, items]: [string, TransactionWithMeta[]]) => {
    // A transfer shown once moves money between accounts; it isn't spending.
    // A loan payment's interest is, though.
    const movesOnly = (t: TransactionWithMeta) => !!transferRoute(t) && !bothLegs;
    const counted = items.filter((t) => !movesOnly(t) || t.interest_minor);
    const dayTotal = counted.reduce((sum, t) => sum + (movesOnly(t) ? 0 : t.amount_minor) + (t.interest_minor ?? 0), 0);
    return (
      <div key={date}>
        <div className="mb-2 flex items-baseline justify-between">
          <h3 className="text-xs font-semibold uppercase tracking-wide text-slate-500">{formatRelativeDate(date)}</h3>
          <span className="text-xs tabular-nums">
            {counted.length > 0 && (
              <span className={dayTotal < 0 ? 'text-clay-400' : 'text-mint-400'}>
                {formatMoney(dayTotal, counted[0].account_currency, { signed: true })}
              </span>
            )}
            {dayBalance(date) != null && (
              <span className="text-slate-400">
                {' · '}balance {formatMoney(dayBalance(date)!, items[0].account_currency)}
              </span>
            )}
          </span>
        </div>
        {renderRows(items, false)}
      </div>
    );
  };

  const viewTabs = (
    <div role="tablist" aria-label="Show" className="flex gap-1 rounded-lg bg-slate-900 p-1 sm:w-fit">
      {(
        [
          ['all', 'All transactions'],
          ['recurring', 'Recurring'],
        ] as const
      ).map(([id, label]) => (
        <button
          key={id}
          type="button"
          role="tab"
          aria-selected={view === id}
          onClick={() => setSearchParams(id === 'all' ? {} : { view: id }, { replace: true })}
          className={`flex-1 rounded-md px-4 py-1.5 text-sm font-medium transition sm:flex-none ${
            view === id ? 'bg-brand-500 text-slate-950 shadow-sm' : 'text-slate-400 hover:text-slate-200'
          }`}
        >
          {label}
        </button>
      ))}
    </div>
  );

  if (view === 'recurring') {
    return (
      <PageShell title="Transactions" subtitle="Rent, salary, subscriptions — anything that repeats">
        {viewTabs}
        <RecurringList />
      </PageShell>
    );
  }

  return (
    <PageShell
      title="Transactions"
      subtitle="All entries with filters and search"
      actions={
        <div className="flex items-center gap-2">
          <Button onClick={() => navigate('/add')}>
            <Plus className="h-4 w-4" /> Add
          </Button>
          <Button
            variant={selectMode ? 'primary' : 'secondary'}
            onClick={() => (selectMode ? exitSelect() : setSelectMode(true))}
          >
            {selectMode ? 'Done' : 'Select'}
          </Button>
          <Button variant="secondary" onClick={() => setShowTransfer(true)}>
            ↔ Transfer
          </Button>
        </div>
      }
    >
      {viewTabs}
      <Card>
        <div className="grid gap-3 md:grid-cols-3 lg:grid-cols-4 xl:grid-cols-7">
          <div className={showFilters ? 'contents' : 'hidden md:contents'}>
            <Combobox
              label="Account"
              value={filters.accountId}
              onChange={(v) => pickFilter({ accountId: v })}
              emptyOption={{ value: '', label: 'All' }}
              options={accountOptions(accountsQuery.data ?? [])}
            />
            <Combobox
              label="Category"
              value={filters.categoryId}
              onChange={(v) => pickFilter({ categoryId: v })}
              emptyOption={{ value: '', label: 'All' }}
              options={categoryPaths(categoriesQuery.data ?? []).map((c) => ({
                value: c.id,
                label: c.path,
                icon: <Glyph icon={c.icon} className="h-4 w-4 text-slate-400" />,
              }))}
            />
            <Combobox
              label="Tag"
              value={filters.tagId}
              onChange={(v) => pickFilter({ tagId: v })}
              emptyOption={{ value: '', label: 'All' }}
              options={(tagsQuery.data ?? []).map((t) => ({
                value: t.id,
                label: t.name,
                icon: <Glyph icon={t.icon} className="h-4 w-4 text-slate-400" />,
              }))}
            />
            <Select
              label="Type"
              value={filters.kind}
              onChange={(e) => pickFilter({ kind: e.target.value as '' | TransactionKind })}
            >
              <option value="">All</option>
              <option value="expense">Expense</option>
              <option value="income">Income</option>
              <option value="transfer">Transfer</option>
            </Select>
            <DateField
              label="From"
              optional
              value={filters.dateFrom}
              onChange={(v) => setFilters((f) => ({ ...f, dateFrom: v }))}
            />
            <DateField
              label="To"
              optional
              value={filters.dateTo}
              onChange={(v) => setFilters((f) => ({ ...f, dateTo: v }))}
            />
          </div>
          <div className="order-first md:order-none">
            <Input
              label="Search"
              labelHint={
                <InfoHint label="How search works" title="Search tips" align="right">
                  <span className="mb-1.5 block">
                    <span className="font-medium text-slate-300">Text</span> — notes, category &amp;
                    account, and it shrugs off typos.{' '}
                    <span className="text-slate-500">“strbcks” finds “Starbucks”.</span>
                  </span>
                  <span className="block">
                    <span className="font-medium text-slate-300">Amount</span> — matches the precision
                    you type. <span className="text-slate-500">“48” → 48.00–48.99, “48.99” exact.</span>
                  </span>
                </InfoHint>
              }
              data-shortcut="search"
              value={filters.search}
              onChange={(e) => setFilters((f) => ({ ...f, search: e.target.value }))}
              placeholder="Note, category, or amount…"
            />
          </div>
        </div>
        <button
          type="button"
          onClick={() => setShowFilters((v) => !v)}
          aria-expanded={showFilters}
          className="mt-3 text-sm font-medium text-brand-400 hover:underline md:hidden"
        >
          {showFilters ? 'Hide filters' : activeFilters > 0 ? `Filters (${activeFilters} on)` : 'Filters'}
        </button>
      </Card>

      {pastQuery.error ? (
        <EmptyState title="Couldn't load transactions" description={pastQuery.error.message} />
      ) : (
        !loaded && <LoadingRows label="Loading transactions…" />
      )}

      {nothing &&
        (activeFilters > 0 || filters.search ? (
          <EmptyState
            title="No matches"
            description="Nothing fits these filters."
            action={
              <Button
                variant="secondary"
                onClick={() => setFilters(NO_FILTERS)}
              >
                Clear filters
              </Button>
            }
          />
        ) : (
          <EmptyState
            title="No transactions yet"
            description="Your expenses and income will show up here."
            action={<Button onClick={() => navigate('/add')}>Add a transaction</Button>}
          />
        ))}

      {tallyAccount && balanceToday != null && (
        <div className="space-y-1 text-sm">
          <p className="text-slate-300">
            {tallyAccount.name} balance today{' '}
            <span className="font-semibold tabular-nums text-slate-50">
              {formatMoney(balanceToday, tallyAccount.currency)}
            </span>
            {!byAmount && (
              <span className="text-slate-500"> · each day shows the balance it ended on, to check against your statement</span>
            )}
            {' · '}
            <Link to={`/add/several?account=${tallyAccount.id}`} className="text-brand-400 hover:text-brand-300">
              Add missing entries
            </Link>
          </p>
          {flowsQuery.data && flowsQuery.data.n > 0 && (
            <p className="text-slate-400">
              {flowsQuery.data.n.toLocaleString()} {flowsQuery.data.n === 1 ? 'entry' : 'entries'}
              {filters.dateFrom || filters.dateTo ? ' in these dates' : ''}
              {' · '}
              <span className="text-clay-400">{formatMoney(flowsQuery.data.out, tallyAccount.currency)} out</span>
              {' · '}
              <span className="text-mint-400">{formatMoney(flowsQuery.data.in, tallyAccount.currency)} in</span>
            </p>
          )}
        </div>
      )}

      {!tallying && (activeFilters > 0 || debouncedSearch.trim()) && summary.count > 0 && (
        <p className="text-sm text-slate-400">
          {summary.count.toLocaleString()} {summary.count === 1 ? 'entry' : 'entries'}
          {summary.spent > 0 && (
            <>
              {' · '}
              <span className="text-clay-400">{formatMoney(summary.spent, defaultCurrency)} spent</span>
            </>
          )}
          {summary.received > 0 && (
            <>
              {' · '}
              <span className="text-mint-400">{formatMoney(summary.received, defaultCurrency)} received</span>
            </>
          )}
        </p>
      )}

      {waiting.length > 0 && (
        <section aria-label="Waiting for you">
          <h3 className="mb-2 text-xs font-semibold uppercase tracking-wide text-slate-500">Waiting for you</h3>
          <Card className="!py-1">
            <ul className="divide-y divide-slate-800">
              {waiting.map((w) => (
                <WaitingRow key={w.rule.id} item={w} accounts={accountsQuery.data ?? []} categories={categoriesQuery.data ?? []} />
              ))}
            </ul>
          </Card>
        </section>
      )}

      {(upcoming.length > 0 || expected.length > 0) && (
        // Scheduled entries (e.g. future loan EMIs) stay folded so the list opens
        // on what actually happened. Open by default when nothing else matches.
        <details
          open={past.length === 0}
          onToggle={(e) => setUpcomingOpen(e.currentTarget.open)}
          className="group rounded-xl border border-slate-800 bg-slate-900/40"
        >
          <summary className="flex cursor-pointer list-none items-center justify-between gap-3 px-4 py-3">
            <span className="text-sm font-medium text-slate-200">Upcoming</span>
            <span className="text-xs text-slate-500">
              {[upcomingCount > 0 && `${upcomingCount} scheduled`, expected.length > 0 && `${expected.length} expected`]
                .filter(Boolean)
                .join(' · ')}{' '}
              · next {formatRelativeDate([upcoming[0]?.[0], expected[0]?.date].filter(Boolean).sort()[0]!)}{' '}
              <span className="font-medium text-brand-400 group-open:hidden">Show</span>
              <span className="hidden font-medium text-brand-400 group-open:inline">Hide</span>
            </span>
          </summary>
          <div className="space-y-6 border-t border-slate-800 p-4">
            {/* In the open list, not the summary, so a tap meant to fold it can't pick them all. */}
            {selectMode && upcomingIds.some((id) => !selected.has(id)) && (
              <button
                type="button"
                onClick={() => selectIds(upcomingIds)}
                className="text-xs font-medium text-brand-400 hover:text-brand-300"
              >
                Select all {upcomingCount} upcoming
              </button>
            )}
            {expected.length > 0 && (
              <div>
                <div className="mb-2 flex items-baseline justify-between gap-3">
                  <h3 className="text-xs font-semibold uppercase tracking-wide text-slate-500">Expected</h3>
                  <span className="text-xs text-slate-500">Next 30 days · added on their dates, or when paid</span>
                </div>
                <ExpectedList items={expected} accounts={accountsQuery.data ?? []} categories={categoriesQuery.data ?? []} />
              </div>
            )}
            {upcoming.map(renderDay)}
          </div>
        </details>
      )}

      {pastRows.length > 0 && (
        // Not one of the filters: it changes the order, not what's shown. Out
        // here it's at hand on phones too, where the filters fold away.
        <div className="-mb-3 flex justify-end">
          <select
            aria-label="Sort"
            value={filters.sort}
            onChange={(e) => setFilters((f) => ({ ...f, sort: e.target.value as '' | 'amount' }))}
            className="rounded-md border border-slate-800 bg-slate-900 px-2 py-1 text-xs text-slate-300 focus:border-brand-500 focus:outline-none"
          >
            <option value="">Newest first</option>
            <option value="amount">Largest first</option>
          </select>
        </div>
      )}
      {byAmount ? (
        renderRows(pastRows.slice(0, pageLimit), true)
      ) : (
        <div className="space-y-6">{past.map(renderDay)}</div>
      )}
      {hasMore && (
        <div className="flex flex-col items-center gap-2">
          {summary.count > 0 && (
            <span className="text-xs text-slate-500">
              Showing {pageLimit.toLocaleString()} of {summary.count.toLocaleString()}
            </span>
          )}
          <Button variant="secondary" onClick={() => setPageLimit((n) => n + PAGE_SIZE)}>
            Load more
          </Button>
        </div>
      )}

      {selectMode && (
        <div className="fixed inset-x-3 bottom-24 z-40 mx-auto flex max-w-3xl flex-wrap items-center gap-x-3 gap-y-2 rounded-2xl border border-slate-700 bg-slate-900 px-4 py-2.5 shadow-2xl lg:bottom-8">
          <span className="whitespace-nowrap text-sm text-slate-300">{selected.size} selected</span>
          {shownIds.some((id) => !selected.has(id)) ? (
            <button
              type="button"
              onClick={() => selectIds(shownIds)}
              className="whitespace-nowrap text-xs font-medium text-brand-400 hover:text-brand-300"
            >
              Select all shown
            </button>
          ) : selected.size > 0 && (
            <button
              type="button"
              onClick={() => setSelected(new Set())}
              className="whitespace-nowrap text-xs font-medium text-brand-400 hover:text-brand-300"
            >
              Clear
            </button>
          )}
          {(tagsQuery.data ?? []).length === 0 ? (
            <span className="flex-1 text-xs text-slate-500">Pick rows, then choose an action</span>
          ) : selected.size === 0 ? (
            <span className="flex-1 text-xs text-slate-500">Pick rows, then tap a tag or action</span>
          ) : (
            <div className="flex min-w-0 flex-1 gap-1.5 overflow-x-auto">
              {(tagsQuery.data ?? []).map((t) => (
                <button
                  key={t.id}
                  type="button"
                  onClick={() => assignSelectedToTag(t.id)}
                  className="inline-flex shrink-0 items-center gap-1.5 rounded-full border border-slate-700 bg-slate-900/60 px-2.5 py-1 text-xs font-medium text-slate-200 transition hover:border-slate-500 hover:text-slate-50 active:scale-95"
                >
                  <span className="h-2 w-2 rounded-full" style={{ backgroundColor: t.color ?? '#94a3b8' }} />
                  <Glyph icon={t.icon} className="h-3 w-3 opacity-80" />
                  {t.name}
                </button>
              ))}
            </div>
          )}
          <div className="ml-auto flex items-center gap-2">
            <Button
              variant="secondary"
              size="sm"
              disabled={selected.size === 0}
              onClick={() => setShowRecat(true)}
            >
              Category
            </Button>
            <Button
              variant="danger"
              size="sm"
              disabled={selected.size === 0}
              onClick={() => setConfirmDelete(true)}
            >
              Delete
            </Button>
            <Button variant="ghost" size="sm" onClick={exitSelect}>
              Cancel
            </Button>
          </div>
        </div>
      )}

      <RecategorizeModal
        open={showRecat}
        count={selected.size}
        categories={(categoriesQuery.data ?? []).filter((c) => selectedKinds.has(c.kind))}
        onApply={recategorizeSelected}
        onClose={() => setShowRecat(false)}
      />
      <Modal open={confirmDelete} onClose={() => setConfirmDelete(false)} title="Delete transactions">
        <div className="space-y-4">
          <p className="text-sm text-slate-300">
            Delete {selected.size} selected {selected.size === 1 ? 'entry' : 'entries'}? Deleting a
            transfer removes both sides. You can undo it straight after.
          </p>
          <div className="flex justify-end gap-2">
            <Button variant="ghost" onClick={() => setConfirmDelete(false)}>
              Cancel
            </Button>
            <Button variant="danger" onClick={deleteSelected}>
              Delete {selected.size}
            </Button>
          </div>
        </div>
      </Modal>

      <EditTransactionModal
        open={editing !== null && editing.kind !== 'transfer' && !isLoanPayment(editing)}
        existing={editing?.kind === 'transfer' || (editing && isLoanPayment(editing)) ? null : editing}
        accounts={accountsQuery.data ?? []}
        categories={categoriesQuery.data ?? []}
        tags={tagsQuery.data ?? []}
        planFirst={planFirst}
        onClose={() => {
          setEditing(null);
          setPlanFirst(false);
        }}
      />
      <TransferModal
        open={showTransfer || (editing?.kind === 'transfer' && !isLoanPayment(editing))}
        transferId={editing?.kind === 'transfer' && !isLoanPayment(editing) ? editing.id : null}
        accounts={accountsQuery.data ?? []}
        planFirst={planFirst}
        onClose={() => {
          setShowTransfer(false);
          setEditing(null);
        }}
      />
      <LoanPaymentModal
        open={!!editing && isLoanPayment(editing)}
        paymentId={editing && isLoanPayment(editing) ? editing.id : null}
        accounts={accountsQuery.data ?? []}
        onClose={() => setEditing(null)}
      />
    </PageShell>
  );
}

function groupByDate(items: TransactionWithMeta[]): [string, TransactionWithMeta[]][] {
  const map = new Map<string, TransactionWithMeta[]>();
  for (const t of items) {
    const list = map.get(t.occurred_on) ?? [];
    list.push(t);
    map.set(t.occurred_on, list);
  }
  return Array.from(map.entries()).sort((a, b) => (a[0] < b[0] ? 1 : -1));
}

interface RecategorizeModalProps {
  open: boolean;
  count: number;
  categories: import('@/db/types').Category[];
  onApply: (categoryId: string) => void;
  onClose: () => void;
}

function RecategorizeModal({ open, count, categories, onApply, onClose }: RecategorizeModalProps) {
  const [categoryId, setCategoryId] = useState('');

  useEffect(() => {
    if (open) setCategoryId('');
  }, [open]);

  return (
    <Modal open={open} onClose={onClose} title="Change category">
      <div className="space-y-4">
        <p className="text-sm text-slate-300">
          Set a category for {count} selected {count === 1 ? 'entry' : 'entries'}. Transfers, and
          entries of the other kind (expense or income), are left unchanged.
        </p>
        <Combobox
          label="Category"
          value={categoryId}
          onChange={setCategoryId}
          placeholder="Choose a category…"
          options={categoryPaths(categories).map((c) => ({
            value: c.id,
            label: c.path,
            icon: <Glyph icon={c.icon} className="h-4 w-4 text-slate-400" />,
          }))}
        />
        <div className="flex justify-end gap-2">
          <Button variant="ghost" onClick={onClose}>
            Cancel
          </Button>
          <Button disabled={!categoryId} onClick={() => onApply(categoryId)}>
            Apply
          </Button>
        </div>
      </div>
    </Modal>
  );
}

interface EditModalProps {
  open: boolean;
  existing: TransactionWithMeta | null;
  accounts: import('@/db/types').Account[];
  categories: import('@/db/types').Category[];
  tags: Tag[];
  /** Open with the instalment plan form showing. */
  planFirst?: boolean;
  onClose: () => void;
}

function EditTransactionModal({ open, existing, accounts, categories, tags, planFirst, onClose }: EditModalProps) {
  const db = useDB();
  const [form, setForm] = useState({
    account_id: '',
    category_id: '',
    amount_input: '',
    kind: 'expense' as TransactionKind,
    occurred_on: toDateString(),
    note: '',
  });
  const [tagIds, setTagIds] = useState<Set<string>>(new Set());
  const [submitting, setSubmitting] = useState(false);
  const planWarning = usePlanDeleteWarning(open ? existing?.id : undefined);
  const [pendingPlan, setPendingPlan] = useState<PendingPlan | null>(null);
  const [planIncomplete, setPlanIncomplete] = useState(false);
  const onPendingPlan = useCallback((p: PendingPlan | null) => {
    setPendingPlan(p);
    setPlanIncomplete(false);
  }, []);
  const pastNotes = usePastNotes(form.kind, open);
  const noteSuggestions = useMemo(() => suggestNotes(pastNotes.data ?? [], form.note), [pastNotes.data, form.note]);

  // Fill the form as the dialog opens for an entry, during render. Keyed on the
  // id: the list hands over a new object whenever it refreshes (after a sync,
  // say), and refilling then would wipe what's being typed.
  const [shownFor, setShownFor] = useState<string | undefined>(undefined);
  const openedFor = open ? existing?.id : undefined;
  if (openedFor !== shownFor) {
    setShownFor(openedFor);
    if (open && existing) {
      setForm({
        account_id: existing.account_id,
        category_id: existing.category_id ?? '',
        amount_input: String(fromMinor(Math.abs(existing.amount_minor), existing.account_currency)),
        kind: existing.kind,
        occurred_on: existing.occurred_on,
        note: existing.note ?? '',
      });
    }
  }
  useEffect(() => {
    if (open && existing) getTagIdsForTransaction(db, existing.id).then((ids) => setTagIds(new Set(ids)));
    // eslint-disable-next-line react-hooks/exhaustive-deps -- once per entry, not per list refresh
  }, [open, existing?.id, db]);

  const toggleTag = (id: string) =>
    setTagIds((cur) => {
      const next = new Set(cur);
      if (next.has(id)) next.delete(id);
      else next.add(id);
      return next;
    });

  if (!existing) {
    return <Modal open={open} onClose={onClose} />;
  }

  // Parse in the currency of the account it's moving to: minor units differ
  // (¥100 is 100, ₹100 is 10000).
  const currency = accounts.find((a) => a.id === form.account_id)?.currency ?? existing.account_currency;
  const amount = parseAmount(form.amount_input, currency);

  const handleSave = async () => {
    if (!amount) return;
    if (pendingPlan && !pendingPlan.valid) {
      setPlanIncomplete(true);
      return;
    }
    setSubmitting(true);
    try {
      await updateTransaction(db, existing.id, {
        account_id: form.account_id,
        category_id: form.category_id || null,
        amount_minor: amount,
        kind: form.kind,
        occurred_on: form.occurred_on,
        note: form.note || null,
      });
      await setTransactionTags(db, existing.id, [...tagIds]);
      await pendingPlan?.save();
      onClose();
    } finally {
      setSubmitting(false);
    }
  };

  const handleDelete = async () => {
    if (planWarning.holdDelete()) return;
    setSubmitting(true);
    try {
      await deleteTransaction(db, existing.id);
      offerUndo(
        `Deleted ${existing.category_name ?? (existing.kind === 'transfer' ? 'transfer' : 'entry')} ${formatMoney(Math.abs(existing.amount_minor), existing.account_currency)}`,
      );
      onClose();
    } finally {
      setSubmitting(false);
    }
  };

  return (
    <Modal open={open} onClose={onClose} title="Edit transaction">
      <div className="space-y-3">
        <Input
          label="Amount"
          inputMode="decimal"
          value={form.amount_input}
          onChange={(e) => setForm((f) => ({ ...f, amount_input: e.target.value }))}
          autoFocus
        />
        <div className="grid grid-cols-2 gap-3">
          <Select
            label="Kind"
            value={form.kind}
            // The category list is per kind, so the old category no longer fits.
            onChange={(e) => setForm((f) => ({ ...f, kind: e.target.value as TransactionKind, category_id: '' }))}
          >
            <option value="expense">Expense</option>
            <option value="income">Income</option>
          </Select>
          <DateField
            label="Date"
            value={form.occurred_on}
            onChange={(v) => setForm((f) => ({ ...f, occurred_on: v }))}
          />
        </div>
        <Combobox
          label="Account"
          value={form.account_id}
          onChange={(v) => setForm((f) => ({ ...f, account_id: v }))}
          options={accountOptions(accounts)}
        />
        <Combobox
          label="Category"
          value={form.category_id}
          onChange={(v) => setForm((f) => ({ ...f, category_id: v }))}
          emptyOption={{ value: '', label: '— None —' }}
          options={categoryPaths(categories)
            .filter((c) => c.kind === form.kind)
            .map((c) => ({
              value: c.id,
              label: c.path,
              icon: <Glyph icon={c.icon} className="h-4 w-4 text-slate-400" />,
            }))}
        />
        <Textarea
          label="Note"
          value={form.note}
          onChange={(e) => setForm((f) => ({ ...f, note: e.target.value }))}
        />
        <NoteSuggestions notes={noteSuggestions} onPick={(note) => setForm((f) => ({ ...f, note }))} />
        {tags.length > 0 && (
          <div className="space-y-1.5">
            <label className="block text-xs font-medium uppercase tracking-wide text-slate-400">Tags</label>
            <TagPicker tags={tags} selected={tagIds} onToggle={toggleTag} />
          </div>
        )}
        {(() => {
          // Saved as a purchase on a card: it can be paid back in instalments.
          const card = accounts.find((a) => a.id === existing.account_id);
          if (card?.type !== 'credit_card' || existing.kind !== 'expense' || existing.amount_minor >= 0) return null;
          return (
            <InstalmentPlanSection
              card={card}
              transactionId={existing.id}
              amount={-existing.amount_minor}
              date={existing.occurred_on}
              startEditing={planFirst}
              onPending={onPendingPlan}
            />
          );
        })()}
        {planWarning.warning}
        {planIncomplete && <PlanIncomplete />}
        <div className="flex items-center justify-between gap-2 pt-2">
          <Button variant="danger" size="sm" onClick={handleDelete} disabled={submitting}>
            {planWarning.confirming ? 'Delete anyway' : 'Delete'}
          </Button>
          <div className="flex items-center gap-2">
            <Button variant="ghost" onClick={onClose}>
              Cancel
            </Button>
            <Button onClick={handleSave} disabled={submitting || !amount}>
              Save
            </Button>
          </div>
        </div>
      </div>

      <details className="mt-4 border-t border-slate-800 pt-3">
        <summary className="cursor-pointer list-none text-xs font-medium text-slate-400 hover:text-slate-200">
          History
        </summary>
        <div className="mt-2">
          <EntityHistory entity="transaction" entityId={existing.id} />
        </div>
      </details>
    </Modal>
  );
}

export type { Transaction };
