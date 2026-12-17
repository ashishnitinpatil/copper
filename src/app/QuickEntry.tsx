import { Fragment, useCallback, useEffect, useLayoutEffect, useMemo, useRef, useState } from 'react';
import { useNavigate } from 'react-router-dom';
import { Notice, NOTICE_ACTION, NOTICE_DOCK } from '@/components/ui/Notice';
import { ArrowDownUp, Check, Repeat } from 'lucide-react';
import { PageShell } from './PageShell';
import { CategoryCoin } from '@/components/ui/CategoryCoin';
import { Combobox } from '@/components/ui/Combobox';
import { DateField, friendlyDate } from '@/components/ui/DateField';
import { Button } from '@/components/ui/Button';
import { AccountGlyph, accountOptions, useAccountBalances } from '@/components/accountOptions';
import { useDB } from '@/db/DBProvider';
import { prefetchQuery, useQuery } from '@/db/useQuery';
import type { DB } from '@/db/wasm';
import { getAccountBalances, listAccounts } from '@/db/queries/accounts';
import { categoryUsage, listCategories, recentCategories } from '@/db/queries/categories';
import { createTransaction, createTransfer, deleteTransaction, listPastNotes } from '@/db/queries/transactions';
import { suggestNotes } from '@/lib/noteSuggestions';
import { fuzzyScore } from '@/lib/fuzzy';
import { evaluate, hasOperator, isOperator } from '@/lib/calc';
import { NoteSuggestions, usePastNotes } from '@/components/NoteSuggestions';
import { Modal } from '@/components/ui/Modal';
import { archiveRecurringRule, createRecurringRule, occurrenceId, settleWaiting } from '@/db/queries/recurring';
import { AskFirstField } from '@/components/AskFirstField';
import { listTags, setTransactionTags } from '@/db/queries/tags';
import { TagPicker } from '@/components/ui/TagPicker';
import type { Account, Category, CategoryKind, Tag } from '@/db/types';
import { formatMoney, fromMinor, getCurrency, parseAmount } from '@/lib/money';
import { addDays, toDateString } from '@/lib/dates';
import { FREQUENCY_OPTIONS, ruleStarting } from '@/features/recurring/frequencies';
import { useAppSettings, useConvert, useDefaultCurrency } from './AppSettingsProvider';
import { describeSource } from '@/components/ConvertedMark';
import { UNDO_EVENT } from './Shortcuts';

type Mode = CategoryKind | 'transfer';

interface Saved {
  label: string;
  txId: string | null;
  ruleId: string | null;
}

type CategoryOrder = 'az' | 'used';
const CATEGORY_ORDER_KEY = 'copper-category-order';
// "Most used" counts the last half year, so old habits fade.
const USAGE_DAYS = 182;

/** A category tile; a subcategory shown on its own says what it's under. */
type Tile = Category & { under?: string };

const usageSince = () => toDateString(addDays(new Date(), -USAGE_DAYS));
// "Used last" looks at entries dated in the last three months.
const recentSince = () => toDateString(addDays(new Date(), -90));

/**
 * Read what this page shows into the query cache (same keys as below), so the
 * first visit after opening the app finds its lists ready. Run in the background
 * once the app is up: Add is the page people open most.
 */
export function warmAddPage(db: DB) {
  prefetchQuery(db, 'accounts', (d) => listAccounts(d));
  prefetchQuery(db, 'account-balances', (d) => getAccountBalances(d));
  prefetchQuery(db, 'categories', (d) => listCategories(d));
  prefetchQuery(db, 'category-usage', (d) => categoryUsage(d, usageSince()));
  prefetchQuery(db, 'recent-categories', (d) => recentCategories(d, recentSince()));
  prefetchQuery(db, 'tags', (d) => listTags(d));
  prefetchQuery(db, 'past-notes:expense', (d) => listPastNotes(d, 'expense'));
}

function readCategoryOrder(): CategoryOrder {
  try {
    return localStorage.getItem(CATEGORY_ORDER_KEY) === 'used' ? 'used' : 'az';
  } catch {
    return 'az';
  }
}

export function QuickEntry() {
  const db = useDB();
  const navigate = useNavigate();
  const defaultCurrency = useDefaultCurrency();
  const { fxRates, rateInfo } = useAppSettings();
  const convert = useConvert();
  const balances = useAccountBalances();

  const [mode, setMode] = useState<Mode>('expense');
  const [raw, setRaw] = useState('0');
  const [accountId, setAccountId] = useState<string | null>(null);
  const [toId, setToId] = useState<string | null>(null);
  const [receivedInput, setReceivedInput] = useState('');
  // Once the person types what actually arrived, stop overwriting it with the estimate.
  const [receivedTouched, setReceivedTouched] = useState(false);
  const [note, setNote] = useState('');
  const [repeat, setRepeat] = useState('');
  // Spending on a card the bank turns into monthly instalments: after saving,
  // the entry opens with its plan form.
  const [instalments, setInstalments] = useState(false);
  const [askFirst, setAskFirst] = useState(false);
  // Selected tags persist across saves — tagging many entries on the same trip
  // shouldn't mean re-picking the tag every time.
  const [selectedTags, setSelectedTags] = useState<Set<string>>(new Set());
  const [occurredOn, setOccurredOn] = useState<string>(toDateString());
  const [committing, setCommitting] = useState(false);
  // Phones: the category sheet is open.
  const [picking, setPicking] = useState(false);
  // Computers: narrows the category tiles beside the keypad.
  const [search, setSearch] = useState('');
  const [flash, setFlash] = useState<Saved | null>(null);
  const [savedId, setSavedId] = useState<string | null>(null);
  // A category with subcategories, opened to pick one of them.
  const [openParent, setOpenParent] = useState<string | null>(null);
  // Times the amount was tapped: each one lights the keypad up, since the
  // amount itself takes no typing.
  const [nudge, setNudge] = useState(0);
  const flashTimer = useRef<number | null>(null);
  const savedTimer = useRef<number | null>(null);

  // Clear pending dismiss timers on unmount so they can't fire into a gone component.
  useEffect(() => () => {
    if (flashTimer.current) window.clearTimeout(flashTimer.current);
    if (savedTimer.current) window.clearTimeout(savedTimer.current);
  }, []);

  const accountsState = useQuery<Account[]>(
    useCallback((d) => listAccounts(d), []),
    // Remembered across visits (and shared with the Dashboard), so the page
    // opens with its lists in place; each still refreshes, and re-runs on any
    // change, sync included.
    { deps: ['accounts'], cacheKey: 'accounts' },
  );
  const categoriesState = useQuery<Category[]>(
    useCallback((d) => listCategories(d), []),
    { deps: ['categories'], cacheKey: 'categories' },
  );
  // Categories A–Z, or the ones used most lately first; the choice stays on this device.
  const [order, setOrder] = useState<CategoryOrder>(readCategoryOrder);
  const chooseOrder = (next: CategoryOrder) => {
    setOrder(next);
    try {
      localStorage.setItem(CATEGORY_ORDER_KEY, next);
    } catch {
      // Not remembered (private window, say); still applies now.
    }
  };
  const usageState = useQuery<Map<string, number>>(
    useCallback((d) => categoryUsage(d, usageSince()), []),
    { deps: ['transactions'], cacheKey: 'category-usage' },
  );
  const recentState = useQuery<string[]>(
    useCallback((d) => recentCategories(d, recentSince()), []),
    { deps: ['transactions'], cacheKey: 'recent-categories' },
  );
  const tagsState = useQuery<Tag[]>(
    useCallback((d) => listTags(d), []),
    { deps: ['tags'], cacheKey: 'tags' },
  );
  const pastNotes = usePastNotes(mode);
  const noteSuggestions = useMemo(() => suggestNotes(pastNotes.data ?? [], note), [pastNotes.data, note]);
  // A note used before points at the category it went with last time.
  const lastCategoryId = useMemo(() => {
    const typed = note.trim().toLowerCase();
    return typed ? (pastNotes.data?.find((p) => p.note.toLowerCase() === typed)?.category_id ?? null) : null;
  }, [pastNotes.data, note]);

  const accounts = accountsState.data ?? [];
  const allCategories = categoriesState.data ?? [];
  const tags = tagsState.data ?? [];

  const toggleTag = (id: string) =>
    setSelectedTags((cur) => {
      const next = new Set(cur);
      if (next.has(id)) next.delete(id);
      else next.add(id);
      return next;
    });

  useEffect(() => {
    if (accountId) return;
    const main = accounts.find((a) => a.is_main) ?? accounts[0];
    if (main) setAccountId(main.id);
  }, [accounts, accountId]);

  // A transfer needs somewhere to go: default to the first other account.
  useEffect(() => {
    if (toId && toId !== accountId) return;
    setToId(accounts.find((a) => a.id !== accountId)?.id ?? null);
  }, [accounts, accountId, toId]);

  const account = accounts.find((a) => a.id === accountId) ?? null;
  // Like the edit dialogs: a card purchase, or money out of a card (cash, a loan on the card).
  const offerInstalments =
    (mode === 'expense' && !repeat) || mode === 'transfer' ? account?.type === 'credit_card' : false;
  const toAccount = accounts.find((a) => a.id === toId) ?? null;
  const currency = account?.currency ?? defaultCurrency;
  const meta = getCurrency(currency);
  const options = useMemo(() => accountOptions(accounts, balances, 'md'), [accounts, balances]);

  const byId = useMemo(() => new Map(allCategories.map((c) => [c.id, c])), [allCategories]);
  // A subcategory whose parent was archived stands on its own.
  const topLevel = useMemo(
    () => allCategories.filter((c) => !c.parent_id || !byId.has(c.parent_id)),
    [allCategories, byId],
  );
  const childrenOf = useMemo(() => {
    const map = new Map<string, Category[]>();
    for (const c of allCategories) {
      if (c.parent_id && byId.has(c.parent_id)) map.set(c.parent_id, [...(map.get(c.parent_id) ?? []), c]);
    }
    return map;
  }, [allCategories, byId]);
  // Everything under a category, A–Z, each named with the levels between ("Food › Snacks").
  const subcategoriesOf = useCallback(
    (id: string): Tile[] => {
      const out: Tile[] = [];
      const walk = (parentId: string, prefix: string) => {
        for (const c of [...(childrenOf.get(parentId) ?? [])].sort((a, b) => a.name.localeCompare(b.name))) {
          out.push({ ...c, under: prefix || undefined });
          walk(c.id, prefix ? `${prefix} › ${c.name}` : c.name);
        }
      };
      walk(id, '');
      return out;
    },
    [childrenOf],
  );
  const underName = useCallback(
    (c: Category) => {
      const names: string[] = [];
      for (let p = c.parent_id && byId.get(c.parent_id); p && names.length < 64; p = p.parent_id && byId.get(p.parent_id)) {
        names.unshift(p.name);
      }
      return names.join(' › ') || undefined;
    },
    [byId],
  );
  // The category of the last entry added by hand, first in either order, so
  // the same again is one tap.
  const lastUsedId = useMemo(
    () => (recentState.data ?? []).find((id) => byId.get(id)?.kind === mode) ?? null,
    [recentState.data, byId, mode],
  );
  const filteredCategories = useMemo((): Tile[] => {
    const byName = (a: Category, b: Category) => a.name.localeCompare(b.name);
    const shown: Tile[] = topLevel.filter((c) => c.kind === mode).sort(byName);
    if (order === 'used') {
      // A subcategory's entries count towards the tile it sits under.
      const topOf = (id: string) => {
        let c = byId.get(id);
        for (let n = 0; c?.parent_id && byId.has(c.parent_id) && n < 64; n++) c = byId.get(c.parent_id);
        return c?.id ?? id;
      };
      const uses = new Map<string, number>();
      for (const [id, n] of usageState.data ?? []) {
        const top = topOf(id);
        uses.set(top, (uses.get(top) ?? 0) + n);
      }
      shown.sort((a, b) => (uses.get(b.id) ?? 0) - (uses.get(a.id) ?? 0) || byName(a, b));
    }
    // The category this note went with last time, then the last one used, up
    // front. A subcategory gets its own tile there; its parent keeps its place.
    const first: Tile[] = [];
    for (const id of new Set([lastCategoryId, lastUsedId])) {
      const c = id ? byId.get(id) : undefined;
      if (!c || c.kind !== mode) continue;
      const at = shown.findIndex((t) => t.id === c.id);
      first.push(at >= 0 ? shown.splice(at, 1)[0] : { ...c, under: underName(c) });
    }
    return [...first, ...shown];
  }, [topLevel, byId, mode, order, usageState.data, lastCategoryId, lastUsedId, underName]);
  const searched = useMemo((): Tile[] => {
    const q = search.trim();
    if (!q) return filteredCategories;
    // Subcategories are found by name too.
    const seen = new Set(filteredCategories.map((c) => c.id));
    const subs = allCategories
      .filter((c) => c.kind === mode && !seen.has(c.id))
      .map((c): Tile => ({ ...c, under: underName(c) }));
    return [...filteredCategories, ...subs]
      .map((c) => ({ c, score: fuzzyScore(q, c.name) }))
      .filter((m) => m.score > 0)
      .sort((a, b) => b.score - a.score)
      .map((m) => m.c);
  }, [filteredCategories, allCategories, mode, underName, search]);
  // Reserve grid space for whichever mode has more categories so switching
  // expense/income never grows or shrinks the panel — no layout shift.
  const reserveCount = useMemo(() => {
    const expense = topLevel.filter((c) => c.kind === 'expense').length;
    const income = topLevel.filter((c) => c.kind === 'income').length;
    // Two more for "Last time" and "Last used" subcategories' tiles.
    return Math.max(expense, income) + 2;
  }, [topLevel]);

  // The keypad can do sums ("120+35"); the amount is the answer, to the currency's decimals.
  const sum = hasOperator(raw);
  const value = sum ? evaluate(raw) : null;
  const minor = sum ? (value != null ? parseAmount(value.toFixed(meta.decimals), currency) : null) : parseAmount(raw, currency);
  const canCommit = minor !== null && minor > 0 && !!account && !committing;

  // --- Transfers between currencies: what arrives, estimated until typed ----
  const toCurrency = toAccount?.currency ?? currency;
  const crossCurrency = mode === 'transfer' && !!toAccount && toCurrency !== currency;
  const hasRate = (c: string) => c === defaultCurrency || !!fxRates[c];
  useEffect(() => {
    if (!crossCurrency || receivedTouched) return;
    if (!minor || minor <= 0 || !hasRate(currency) || !hasRate(toCurrency)) {
      setReceivedInput('');
      return;
    }
    setReceivedInput(String(fromMinor(convert(minor, currency, toCurrency), toCurrency)));
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [crossCurrency, receivedTouched, minor, currency, toCurrency, convert, fxRates]);
  const received = crossCurrency ? parseAmount(receivedInput, toCurrency) : minor;
  const estimateSource = [currency, toCurrency].map((c) => rateInfo[c]).find(Boolean)?.source;
  const canTransfer =
    canCommit && !!toAccount && toAccount.id !== account?.id && !!received && received > 0;

  const press = (ch: string) => {
    setRaw((cur) => {
      if (ch === 'C') return '0';
      if (ch === '⌫') return cur.length <= 1 ? '0' : cur.slice(0, -1);
      const last = cur[cur.length - 1];
      if (isOperator(ch)) {
        if (cur === '0') return cur;
        // A second operator in a row replaces the first.
        return isOperator(last) ? cur.slice(0, -1) + ch : cur + ch;
      }
      // Limits apply to the number being typed, after the last operator.
      const number = cur.split(/[+−×÷]/).pop()!;
      if (ch === '.') {
        if (meta.decimals === 0 || number.includes('.')) return cur;
        return cur + (number === '' ? '0.' : '.');
      }
      if (cur === '0') return ch;
      if (number === '0') return cur.slice(0, -1) + ch;
      const decIdx = number.indexOf('.');
      if (decIdx >= 0 && number.length - decIdx - 1 >= meta.decimals) return cur;
      if (number.replace('.', '').length >= 12) return cur;
      return cur + ch;
    });
  };

  const showSaved = (saved: Saved, tileId: string) => {
    if (flashTimer.current) window.clearTimeout(flashTimer.current);
    if (savedTimer.current) window.clearTimeout(savedTimer.current);
    setFlash(saved);
    setSavedId(tileId);
    setRaw('0');
    setNote('');
    setSearch('');
    setOpenParent(null);
    setReceivedInput('');
    setReceivedTouched(false);
    // Long enough to notice and reach for Undo on a phone.
    flashTimer.current = window.setTimeout(() => setFlash(null), 8000);
    savedTimer.current = window.setTimeout(() => setSavedId(null), 900);
  };

  const commitTransfer = async () => {
    if (!canTransfer || !account || !toAccount) return;
    setCommitting(true);
    try {
      const [fromLegId] = await createTransfer(db, {
        from_account_id: account.id,
        to_account_id: toAccount.id,
        amount_minor: minor!,
        to_amount_minor: received!,
        occurred_on: occurredOn,
        note: note.trim() || null,
      });
      // Deleting either leg removes both, so Undo works on the from leg.
      if (offerInstalments && instalments) {
        navigate(`/transactions?entry=${encodeURIComponent(fromLegId)}&plan=1`);
        return;
      }
      showSaved(
        { label: `${formatMoney(minor!, currency)} to ${toAccount.name}`, txId: fromLegId, ruleId: null },
        'transfer',
      );
    } finally {
      setCommitting(false);
    }
  };

  const commit = async (categoryId: string) => {
    if (!canCommit || !account || mode === 'transfer') return;
    setCommitting(true);
    try {
      const cat = byId.get(categoryId);
      const amountLabel = `${cat?.name ?? 'Saved'}  ${formatMoney(minor!, currency)}`;
      if (repeat) {
        // A repeating entry is a recurring rule starting on the chosen date;
        // creating it adds that first occurrence too when it's already due.
        const ruleId = await createRecurringRule(db, {
          template: {
            account_id: account.id,
            category_id: categoryId,
            amount_minor: minor!,
            kind: mode,
            note: note.trim() || null,
            ...(askFirst ? { ask: true } : {}),
          },
          rrule: ruleStarting(occurredOn, repeat),
          next_run_on: occurredOn,
        });
        const due = occurredOn <= toDateString();
        // Asks first from the next date on: this one's amount was just typed.
        if (askFirst && due) await settleWaiting(db, ruleId, occurredOn, { amountMinor: minor! });
        const txId = due ? occurrenceId(ruleId, occurredOn) : null;
        if (txId && selectedTags.size > 0) await setTransactionTags(db, txId, [...selectedTags]);
        const freq = FREQUENCY_OPTIONS.find((f) => f.rrule === repeat)?.label.toLowerCase() ?? 'repeating';
        showSaved(
          { label: `${amountLabel}, ${freq}${due ? '' : ` from ${friendlyDate(occurredOn)}`}`, txId, ruleId },
          categoryId,
        );
        return;
      }
      const txId = await createTransaction(db, {
        account_id: account.id,
        category_id: categoryId,
        amount_minor: minor!,
        kind: mode,
        occurred_on: occurredOn,
        note: note.trim() || null,
      });
      if (selectedTags.size > 0) {
        await setTransactionTags(db, txId, [...selectedTags]);
      }
      if (offerInstalments && instalments) {
        navigate(`/transactions?entry=${encodeURIComponent(txId)}&plan=1`);
        return;
      }
      showSaved({ label: amountLabel, txId, ruleId: null }, categoryId);
    } finally {
      setPicking(false);
      setCommitting(false);
    }
  };

  const undoLast = async () => {
    if (!flash) return;
    if (flashTimer.current) window.clearTimeout(flashTimer.current);
    if (flash.ruleId) await archiveRecurringRule(db, flash.ruleId);
    if (flash.txId) await deleteTransaction(db, flash.txId);
    setFlash(null);
  };

  // After Ctrl+Z, the "saved" notice may describe something already undone.
  useEffect(() => {
    const clear = () => setFlash(null);
    window.addEventListener(UNDO_EVENT, clear);
    return () => window.removeEventListener(UNDO_EVENT, clear);
  }, []);

  // Typing works without the keypad on a computer: digits, Backspace, Escape to
  // clear, and Enter to finish a transfer. Attached before the page is painted,
  // so a key pressed the moment it appears isn't lost.
  useLayoutEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      if (e.metaKey || e.ctrlKey || e.altKey) return;
      const t = e.target as HTMLElement | null;
      if (t && (t.tagName === 'INPUT' || t.tagName === 'TEXTAREA' || t.tagName === 'SELECT' || t.isContentEditable)) return;
      // Typing in a dialog (say, a new category) isn't meant for the amount.
      if (document.querySelector('[aria-modal="true"]')) return;
      if (/^[0-9]$/.test(e.key)) press(e.key);
      else if (e.key === '.' || e.key === ',') press('.');
      else if (e.key === '+') press('+');
      else if (e.key === '-') press('−');
      else if (e.key === '*' || e.key === 'x') press('×');
      else if (e.key === '/' && raw !== '0') {
        // Divides once an amount is typed; before that it's the app's "search transactions" key.
        e.preventDefault();
        press('÷');
      }
      else if (e.key === 'Backspace') press('⌫');
      else if (e.key === 'Escape') press('C');
      else if (e.key === 'Enter' && mode === 'transfer' && t?.tagName !== 'BUTTON') void commitTransfer();
    };
    // Ahead of the app-wide shortcuts, so "/" can divide here rather than open search.
    window.addEventListener('keydown', onKey, true);
    return () => window.removeEventListener('keydown', onKey, true);
  });

  // The category tiles: beside the keypad on a computer (smaller, more to a
  // row, narrowed by the search box), in a sheet on phones. On a computer the
  // panel keeps its height steady between expense and income, until a search
  // narrows it.
  const categoryGrid = (desktop: boolean) => {
    const parent = openParent ? byId.get(openParent) : undefined;
    const shown: Tile[] = parent
      ? [{ ...parent, under: undefined }, ...subcategoriesOf(parent.id)]
      : desktop
        ? searched
        : filteredCategories;
    const grid = desktop ? 'grid grid-cols-5 gap-2 xl:grid-cols-6' : 'grid grid-cols-3 gap-3 sm:grid-cols-4';
    return categoriesState.data === null && !categoriesState.error ? (
      // Still opening the book: placeholders, not "no categories yet".
      <div role="status" className={`${grid} motion-safe:animate-pulse`}>
        <span className="sr-only">Loading categories…</span>
        {Array.from({ length: 8 }, (_, i) => (
          <div key={i} className={`${desktop ? 'aspect-square' : 'h-28'} rounded-2xl bg-slate-800/60`} />
        ))}
      </div>
    ) : filteredCategories.length === 0 ? (
      <div className="rounded-xl border border-dashed border-slate-700 p-8 text-center text-sm text-slate-500">
        No {mode} categories yet. Add some on the Categories page.
      </div>
    ) : (
      <>
      {parent ? (
        <div className="flex items-center justify-between gap-2 text-xs">
          <button
            type="button"
            onClick={() => setOpenParent(null)}
            className="rounded-full px-2.5 py-1 font-medium text-slate-400 hover:text-slate-100"
          >
            ‹ All categories
          </button>
          <span className="text-slate-500">{parent.name}, or one under it</span>
        </div>
      ) : (
      <div role="radiogroup" aria-label="Order categories" className="flex justify-end gap-1 text-xs">
        {(
          [
            ['az', 'A–Z'],
            ['used', 'Most used'],
          ] as const
        ).map(([value, label], i) => (
          <Fragment key={value}>
          {i > 0 && (
            <span aria-hidden className="self-center text-slate-700">
              |
            </span>
          )}
          <button
            type="button"
            role="radio"
            aria-checked={order === value}
            onClick={() => chooseOrder(value)}
            className={`rounded-full px-2.5 py-1 font-medium ${
              order === value ? 'bg-brand-500/15 text-brand-300' : 'text-slate-500 hover:text-slate-300'
            }`}
          >
            {label}
          </button>
          </Fragment>
        ))}
      </div>
      )}
      <div className={grid}>
        {shown.length === 0 && (
          <div className="col-span-full rounded-xl border border-dashed border-slate-700 p-6 text-center text-sm text-slate-500">
            No {mode} category matches &ldquo;{search.trim()}&rdquo;.
          </div>
        )}
        {shown.map((c) => {
          const saved = savedId === c.id;
          // Keep the just-saved tile bright through its confirmation flash,
          // even though the amount has reset to 0 (which dims the rest).
          const dim = !canCommit && !saved;
          const usual = c.id === lastCategoryId && !saved;
          const last = !parent && c.id === lastUsedId && !saved && !usual;
          // A tile with subcategories opens them; inside, every tile saves.
          const subs = !parent && (childrenOf.get(c.id)?.length ?? 0) > 0;
          return (
            <button
              key={c.id}
              type="button"
              disabled={!canCommit}
              onClick={() => (subs ? setOpenParent(c.id) : commit(c.id))}
              aria-description={
                usual ? 'Used with this note last time' : last ? 'Used last' : subs ? 'Has subcategories' : undefined
              }
              className={`group relative flex aspect-square flex-col items-center justify-center gap-2 rounded-2xl border p-2 text-center transition active:scale-[0.97] enabled:hover:-translate-y-0.5 enabled:hover:bg-slate-800 disabled:cursor-not-allowed ${
                saved
                  ? 'border-mint-400 bg-mint-500/10 ring-2 ring-mint-400/50'
                  : usual
                    ? 'border-brand-400 bg-slate-900/60 ring-1 ring-brand-400/40'
                    : 'border-slate-800 bg-slate-900/60 enabled:hover:border-slate-700'
              } ${dim ? 'opacity-40' : 'opacity-100'}`}
            >
              {usual && (
                <span className="absolute inset-x-0 top-1.5 text-[10px] font-medium text-brand-400">Last time</span>
              )}
              {last && <span className="absolute inset-x-0 top-1.5 text-[10px] font-medium text-slate-500">Last used</span>}
              {saved && (
                <span className="absolute right-1.5 top-1.5 flex h-5 w-5 items-center justify-center rounded-full bg-mint-500 text-xs font-bold text-slate-950">
                  ✓
                </span>
              )}
              <CategoryCoin
                name={c.name}
                color={c.color}
                icon={c.icon}
                size={desktop ? 'md' : 'lg'}
                className={`transition group-hover:scale-105 ${saved ? 'motion-safe:animate-coin-pop' : ''}`}
              />
              <div className="line-clamp-2 text-xs font-medium text-slate-200">
                {c.name}
                {subs && <span className="text-slate-500"> ›</span>}
              </div>
              {c.under && <div className="-mt-1.5 line-clamp-1 text-[10px] text-slate-500">{c.under}</div>}
            </button>
          );
        })}
        {desktop &&
          !search.trim() &&
          Array.from({ length: Math.max(0, reserveCount - shown.length) }).map((_, i) => (
            <div key={`reserve-${i}`} aria-hidden className="aspect-square" />
          ))}
      </div>
      </>
    );
  };

  const tone =
    mode === 'expense'
      ? { border: 'border-clay-500/30', text: 'text-clay-400', tab: 'bg-clay-500' }
      : mode === 'income'
        ? { border: 'border-mint-500/30', text: 'text-mint-400', tab: 'bg-mint-500' }
        : { border: 'border-brand-500/30', text: 'text-brand-400', tab: 'bg-brand-500' };

  return (
    <PageShell
      title="Add transaction"
      subtitle={
        mode === 'transfer'
          ? 'Move money between your accounts'
          : 'Note what you spent or earned'
      }
      actions={
        <>
          <button
            type="button"
            onClick={() => navigate('/add/several')}
            className="text-sm text-slate-400 hover:text-slate-50"
          >
            Add several
          </button>
          <span aria-hidden className="text-sm text-slate-700">
            |
          </span>
          <button
            type="button"
            onClick={() => navigate('/transactions')}
            className="text-sm text-slate-400 hover:text-slate-50"
          >
            View all →
          </button>
        </>
      }
    >
      <div className="grid gap-6 lg:grid-cols-[minmax(0,1fr)_minmax(0,1.3fr)]">
        <section className="space-y-3 sm:space-y-4">
          <div className="flex gap-1 rounded-lg bg-slate-900 p-1" role="tablist" aria-label="Type">
            {(['expense', 'income', 'transfer'] as const).map((m) => (
              <button
                key={m}
                type="button"
                role="tab"
                aria-selected={mode === m}
                onClick={() => {
                  setMode(m);
                  setOpenParent(null);
                }}
                className={`flex-1 rounded-md py-1.5 text-sm font-medium transition ${
                  mode === m ? `${tone.tab} text-slate-950 shadow-sm` : 'text-slate-400 hover:text-slate-200'
                }`}
              >
                {m === 'expense' ? 'Expense' : m === 'income' ? 'Income' : 'Transfer'}
              </button>
            ))}
          </div>

          {mode === 'transfer' ? (
            <div className="relative space-y-2">
              <Combobox
                size="lg"
                caption="From"
                ariaLabel="From account"
                value={accountId ?? ''}
                onChange={(v) => {
                  if (v === toId) setToId(accountId);
                  setAccountId(v);
                }}
                options={options}
              />
              <button
                type="button"
                aria-label="Swap accounts"
                title="Swap"
                onClick={() => {
                  setAccountId(toId);
                  setToId(accountId);
                }}
                className="absolute right-12 top-1/2 z-10 -translate-y-1/2 rounded-full border border-slate-700 bg-slate-900 p-1.5 text-brand-300 shadow hover:border-brand-400"
              >
                <ArrowDownUp className="h-4 w-4" />
              </button>
              <Combobox
                size="lg"
                caption="To"
                ariaLabel="To account"
                value={toId ?? ''}
                onChange={setToId}
                placeholder="Choose an account"
                options={options.filter((o) => o.value !== accountId)}
              />
            </div>
          ) : (
            <Combobox
              size="lg"
              caption={mode === 'expense' ? 'Paid from' : 'Received into'}
              ariaLabel={mode === 'expense' ? 'Paid from account' : 'Received into account'}
              value={accountId ?? ''}
              onChange={setAccountId}
              placeholder={accountsState.data ? undefined : 'Loading…'}
              options={options}
            />
          )}

          {/* The account is picked just above; the amount box shows only the amount. */}
          <div
            onClick={() => setNudge((n) => n + 1)}
            className={`cursor-pointer rounded-2xl border bg-slate-900/70 px-5 py-3 text-right sm:p-5 shadow-inner ${tone.border}`}
          >
            <div
              className={`flex items-baseline justify-end font-display font-semibold tabular-nums ${
                raw.length > 9 ? 'text-3xl sm:text-4xl' : 'text-5xl sm:text-6xl'
              }`}
            >
              <span className="mr-1 text-[0.4em] text-slate-500">{meta.symbol}</span>
              <span
                key={raw}
                className={`break-all motion-safe:animate-amount-pop ${raw === '0' ? 'text-slate-600' : tone.text}`}
              >
                {raw}
              </span>
            </div>
            {sum && (
              <div aria-live="polite" className="text-sm tabular-nums text-slate-400">
                {minor == null
                  ? 'Can’t work that out'
                  : `= ${formatMoney(minor, currency)}${minor > 0 ? '' : ' (needs to be more than 0)'}`}
              </div>
            )}
          </div>

          <input
            type="text"
            value={note}
            onChange={(e) => setNote(e.target.value)}
            placeholder="Note (optional)"
            aria-label="Note"
            className="w-full rounded-lg border border-slate-700 bg-slate-900 px-3 py-2.5 text-base text-slate-50 placeholder:text-slate-500 focus:border-brand-500 focus:outline-none"
          />
          <NoteSuggestions notes={noteSuggestions} onPick={setNote} />

          <div className="grid grid-cols-2 gap-2">
            <DateField value={occurredOn} onChange={setOccurredOn} />
            {mode !== 'transfer' && (
              <label className="relative flex items-center">
                <Repeat
                  aria-hidden
                  className={`pointer-events-none absolute left-3 h-4 w-4 ${repeat ? 'text-brand-400' : 'text-slate-500'}`}
                />
                <select
                  aria-label="Repeat"
                  value={repeat}
                  onChange={(e) => setRepeat(e.target.value)}
                  className={`w-full appearance-none rounded-lg border bg-slate-900/60 py-2 pl-9 pr-3 text-sm focus:border-brand-400 focus:outline-none focus:ring-2 focus:ring-brand-400/30 ${
                    repeat ? 'border-brand-500/50 text-slate-50' : 'border-slate-700 text-slate-400'
                  }`}
                >
                  <option value="">Doesn&rsquo;t repeat</option>
                  {FREQUENCY_OPTIONS.map((f) => (
                    <option key={f.rrule} value={f.rrule}>
                      Repeats {f.label.toLowerCase()}
                    </option>
                  ))}
                </select>
              </label>
            )}
          </div>
          {repeat && mode !== 'transfer' && <AskFirstField checked={askFirst} onChange={setAskFirst} compact />}
          {/* A transfer in another currency finishes in the transfer dialog, which offers it there. */}
          {offerInstalments && !crossCurrency && (
            <label className="flex items-center gap-2 text-sm text-slate-300">
              <input
                type="checkbox"
                checked={instalments}
                onChange={(e) => setInstalments(e.target.checked)}
                className="h-4 w-4 rounded border-slate-600 bg-slate-900 text-brand-500 focus:ring-brand-400"
              />
              Pay in instalments (you’ll set up the plan next)
            </label>
          )}
          <div className="grid grid-cols-4 gap-2">
            {KEYS.map((k, i) => (
              <button
                key={`${k}-${nudge}`}
                type="button"
                onClick={() => press(k)}
                aria-label={OPERATOR_NAMES[k]}
                // A quick ripple across the keys, row by row.
                style={nudge ? { animationDelay: `${Math.floor(i / 4) * 40 + (i % 4) * 20}ms` } : undefined}
                className={`${nudge ? 'motion-safe:animate-key-nudge' : ''} select-none rounded-xl py-2.5 text-xl font-medium sm:py-4 transition-[transform,background-color] duration-100 active:scale-90 ${
                  isOperator(k)
                    ? 'bg-slate-800 font-semibold text-brand-400 hover:bg-slate-700 active:bg-slate-700'
                    : `bg-slate-800 hover:bg-slate-700 active:bg-slate-700 ${k === '.' || k === '⌫' ? 'text-slate-400' : 'text-slate-50'}`
                }`}
              >
                {k}
              </button>
            ))}
          </div>

          {/* Phones and tablets: categories open in a sheet from right under the
              keypad (Monefy's flow), not a grid further down that needs
              scrolling to. */}
          {mode !== 'transfer' && (
            <div className="lg:hidden">
              <Button className="w-full py-3.5 text-base shadow-lg" onClick={() => setPicking(true)} disabled={!canCommit}>
                {canCommit ? 'Choose category' : 'Type an amount'}
              </Button>
            </div>
          )}

          {tags.length > 0 && mode !== 'transfer' && (
            <div className="space-y-1.5">
              <div className="text-xs uppercase tracking-wider text-slate-500">Tags (optional)</div>
              <TagPicker tags={tags} selected={selectedTags} onToggle={toggleTag} />
            </div>
          )}
        </section>

        {mode === 'transfer' ? (
          <section className="space-y-3">
            {accounts.length < 2 ? (
              <div className="rounded-xl border border-dashed border-slate-700 p-8 text-center text-sm text-slate-500">
                You need two accounts to move money between them.{' '}
                <button type="button" onClick={() => navigate('/accounts')} className="text-brand-300 underline">
                  Add an account
                </button>
              </div>
            ) : (
              <div className="space-y-4 rounded-2xl border border-slate-800 bg-slate-900/40 p-5">
                <div className="flex items-center gap-3">
                  {account && <AccountGlyph account={account} size="md" />}
                  <div className="h-px flex-1 border-t border-dashed border-brand-500/50" />
                  <span className="text-sm font-semibold tabular-nums text-brand-300">
                    {minor ? formatMoney(minor, currency) : '—'}
                  </span>
                  <div className="h-px flex-1 border-t border-dashed border-brand-500/50" />
                  {toAccount && <AccountGlyph account={toAccount} size="md" />}
                </div>
                <p className="text-center text-sm text-slate-300">
                  {account?.name ?? '—'} <span className="text-slate-500">→</span> {toAccount?.name ?? '—'}
                </p>

                {crossCurrency && (
                  <div className="space-y-1">
                    <label htmlFor="received" className="block text-xs font-medium uppercase tracking-wide text-slate-400">
                      Amount received in {toAccount?.name} ({toCurrency})
                    </label>
                    <input
                      id="received"
                      inputMode="decimal"
                      value={receivedInput}
                      onChange={(e) => {
                        setReceivedInput(e.target.value);
                        setReceivedTouched(true);
                      }}
                      placeholder="0.00"
                      className="w-full rounded-lg border border-slate-700 bg-slate-900/60 px-3 py-2 text-sm tabular-nums text-slate-50 focus:border-brand-400 focus:outline-none focus:ring-2 focus:ring-brand-400/30"
                    />
                    <p className="text-xs text-slate-500">
                      {receivedTouched
                        ? 'As you entered it.'
                        : estimateSource
                          ? `Estimated using ${describeSource(estimateSource)}. Enter what actually arrived if it differs.`
                          : 'Enter what arrived.'}
                    </p>
                  </div>
                )}

                <Button className="w-full py-3 text-base" onClick={commitTransfer} disabled={!canTransfer}>
                  {minor ? `Transfer ${formatMoney(minor, currency)}` : 'Type an amount to transfer'}
                </Button>
              </div>
            )}
          </section>
        ) : (
          <section className="hidden space-y-3 lg:block">
            <div className="flex items-center justify-between">
              <div className="text-sm font-medium text-slate-300">
                {canCommit ? `Tap a category to save` : `Type an amount, then tap a category`}
              </div>
              {repeat && (
                <span className="flex items-center gap-1 text-xs text-brand-300">
                  <Repeat className="h-3.5 w-3.5" />
                  {FREQUENCY_OPTIONS.find((f) => f.rrule === repeat)?.label}
                </span>
              )}
            </div>

            <input
              type="search"
              value={search}
              onChange={(e) => {
                setSearch(e.target.value);
                setOpenParent(null);
              }}
              onKeyDown={(e) => {
                // Enter saves to the best match, so an entry needs no mouse at all.
                if (e.key === 'Enter' && search.trim() && searched[0]) void commit(searched[0].id);
                else if (e.key === 'Escape') setSearch('');
              }}
              placeholder="Search categories"
              aria-label="Search categories"
              className="w-full rounded-lg border border-slate-700 bg-slate-900 px-3 py-2 text-sm text-slate-50 placeholder:text-slate-500 focus:border-brand-500 focus:outline-none"
            />
            {categoryGrid(true)}
          </section>
        )}
      </div>

      <Modal
        open={picking && mode !== 'transfer'}
        onClose={() => {
          setPicking(false);
          setOpenParent(null);
        }}
        title={minor ? `${formatMoney(minor, currency)} · choose a category` : 'Choose a category'}
      >
        {categoryGrid(false)}
      </Modal>

      {flash && (
        <div className={NOTICE_DOCK}>
          <Notice
            tone="done"
            role={null}
            icon={<Check className="h-4 w-4 shrink-0 text-mint-400" />}
            controls={
              <button type="button" onClick={undoLast} className={NOTICE_ACTION}>
                Undo
              </button>
            }
          >
            {/* The check says "saved" to the eye; this says it to a screen reader. */}
            <span className="block truncate">
              <span className="sr-only">Saved: </span>
              {flash.label}
            </span>
          </Notice>
        </div>
      )}
    </PageShell>
  );
}

// Three digits and an operator a row, like a calculator.
const KEYS = ['7', '8', '9', '÷', '4', '5', '6', '×', '1', '2', '3', '−', '.', '0', '⌫', '+'];
const OPERATOR_NAMES: Record<string, string> = { '÷': 'Divide', '×': 'Multiply', '−': 'Minus', '+': 'Plus' };
