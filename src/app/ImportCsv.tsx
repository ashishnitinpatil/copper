import { useMemo, useState } from 'react';
import { Link } from 'react-router-dom';
import { Button } from '@/components/ui/Button';
import { Card } from '@/components/ui/Card';
import { Select } from '@/components/ui/Input';
import { Modal } from '@/components/ui/Modal';
import { useDB } from '@/db/DBProvider';
import { listAccounts } from '@/db/queries/accounts';
import { listCategories } from '@/db/queries/categories';
import type { Account, AccountType, Category } from '@/db/types';
import { localDateOrder, readSheet, type DateOrder, type Existing } from '@/features/bulkAdd/pasteRows';
import { downloadText } from '@/features/export/exportData';
import { missingColumns, planImport, TEMPLATE_CSV } from '@/features/import/planImport';
import { runImport } from '@/features/import/runImport';
import { formatHumanDate } from '@/lib/dates';
import { formatMoney } from '@/lib/money';
import { markSafetyBackup } from '@/sync/household';
import { useSync } from '@/sync/SyncProvider';
import { ACCOUNT_TYPES } from './accountTypes';
import { useAppSettings } from './AppSettingsProvider';
import { safetyNote } from './safetyNote';

const NEW = 'new';
const PREVIEW = 5;
const SHOWN = 20;

/** The columns Copper reads, as the template has them. */
const COLUMNS: { name: string; needed?: boolean; what: string }[] = [
  { name: 'Date', needed: true, what: 'Like 2026-11-08 or 8 Nov 2026.' },
  { name: 'Amount', needed: true, what: 'Or two columns, Money out and Money in.' },
  { name: 'Type', what: 'expense, income or transfer. Without it, a minus means money out.' },
  { name: 'Account', what: 'Where it was paid from or received. Without it, your main account.' },
  { name: 'To account', what: 'For a transfer, where the money went.' },
  { name: 'Category', what: 'New ones are made for you.' },
  { name: 'Note', what: 'What it was.' },
  { name: 'Currency', what: 'Like USD. Without it, the account’s currency.' },
];

const count = (n: number, one: string, many = `${one}s`) => `${n.toLocaleString()} ${n === 1 ? one : many}`;

interface Book {
  accounts: Account[];
  categories: Category[];
  transactions: Existing[];
}
const EMPTY_BOOK: Book = { accounts: [], categories: [], transactions: [] };

export function ImportSection() {
  const db = useDB();
  const { defaultCurrency } = useAppSettings();
  const sync = useSync();
  const [open, setOpen] = useState(false);
  const [file, setFile] = useState<{ name: string; text: string; book: Book } | null>(null);
  const [order, setOrder] = useState<DateOrder>('dmy');
  const [links, setLinks] = useState<Record<string, string | null>>({});
  const [types, setTypes] = useState<Record<string, AccountType>>({});
  const [replace, setReplace] = useState(false);
  const [flip, setFlip] = useState(false);
  const [includeNear, setIncludeNear] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [importing, setImporting] = useState(false);
  const [progress, setProgress] = useState<{ done: number; total: number } | null>(null);
  const [result, setResult] = useState<string | null>(null);

  const reset = () => {
    setFile(null);
    setLinks({});
    setTypes({});
    setReplace(false);
    setFlip(false);
    setIncludeNear(false);
    setError(null);
    setResult(null);
  };

  const sheet = useMemo(() => (file ? readSheet(file.text, order) : null), [file, order]);
  const plan = useMemo(() => {
    if (!file || !sheet) return null;
    const book = replace ? EMPTY_BOOK : file.book;
    const active = book.accounts.filter((a) => !a.archived_at);
    return planImport(sheet.rows, {
      ...book,
      defaultAccount: (active.find((a) => a.is_main) ?? active[0])?.name ?? 'Cash',
      defaultCurrency,
      links: replace ? {} : links,
      flip,
      includeNear,
    });
  }, [file, sheet, replace, links, flip, includeNear, defaultCurrency]);

  const onFile = async (picked: File) => {
    reset();
    try {
      const text = await picked.text();
      const guess = localDateOrder(defaultCurrency);
      const read = readSheet(text, guess);
      const problem = missingColumns(read.rows, read.columns);
      if (problem) {
        setError(problem);
        return;
      }
      const [accounts, categories, transactions] = await Promise.all([
        // Archived ones too, so their rows aren't made into a second copy.
        listAccounts(db, true),
        listCategories(db, true),
        db.execO<Existing>('SELECT id, account_id, occurred_on, amount_minor FROM transactions'),
      ]);
      setOrder(guess);
      setFile({ name: picked.name, text, book: { accounts, categories, transactions } });
    } catch (e) {
      setError((e as Error).message);
    }
  };

  const entries = plan ? plan.transactions.length + plan.transfers.length : 0;

  const onImport = async () => {
    if (!plan) return;
    setImporting(true);
    setProgress(null);
    setError(null);
    try {
      // Back the shared book up before any imported row can reach it — set before
      // the import starts, since a sync could otherwise run mid-import.
      const res = await sync.withSyncPaused(async () => {
        await markSafetyBackup(db, 'before import');
        return runImport(db, plan, { types, replace }, (done, total) => setProgress({ done, total }));
      });
      const made = [
        res.accountsCreated && count(res.accountsCreated, 'new account'),
        res.categoriesCreated && count(res.categoriesCreated, 'new category', 'new categories'),
      ].filter(Boolean);
      reset();
      setResult(
        `Imported ${count(res.transactionsCreated + res.transfersCreated, 'entry', 'entries')}` +
          (made.length > 0 ? `, with ${made.join(' and ')}.` : '.') +
          (res.accountsCreated > 0 ? ' New accounts started from zero: set each one’s starting balance in Accounts.' : '') +
          (sync.bookId
            ? ' A copy of your book from just before goes to Drive as it syncs — find it in Restore from Drive, marked “before import”.'
            : ''),
      );
    } catch (e) {
      setError((e as Error).message);
    } finally {
      setImporting(false);
    }
  };

  const errorBox = error && (
    <div role="alert" className="rounded-lg border border-danger/30 bg-danger/10 p-3 text-sm text-danger">
      {error}
    </div>
  );

  return (
    <Card>
      <div className="flex flex-col gap-3 sm:flex-row sm:items-start sm:justify-between">
        <div>
          <h3 className="mb-1 text-sm font-semibold text-slate-300">Import</h3>
          <div className="text-xs text-slate-500">
            Bring in entries from a spreadsheet, your bank or another app, as a CSV file.
          </div>
        </div>
        <Button variant="secondary" className="self-start sm:shrink-0" onClick={() => setOpen(true)}>
          Import CSV
        </Button>
      </div>

      <Modal
        open={open}
        onClose={() => {
          if (importing) return;
          setOpen(false);
          reset();
        }}
        title="Import a CSV file"
        size="lg"
      >
        {!plan || !file || !sheet ? (
          <div className="space-y-4">
            {result ? (
              <div role="status" className="rounded-lg border border-success/30 bg-success/10 p-3 text-sm text-success">
                {result}
              </div>
            ) : (
              <div>
                <p className="text-sm text-slate-300">Your file needs a date and an amount. The rest is optional.</p>
                <dl className="mt-3 divide-y divide-slate-800 rounded-lg border border-slate-800 text-sm">
                  {COLUMNS.map((c) => (
                    <div key={c.name} className="flex gap-3 px-3 py-2">
                      <dt className="w-24 shrink-0 font-medium text-slate-200">
                        {c.name}
                        {c.needed && <span className="block text-xs font-normal text-brand-400">Needed</span>}
                      </dt>
                      <dd className="min-w-0 text-slate-400">{c.what}</dd>
                    </div>
                  ))}
                </dl>
                <p className="mt-3 text-xs text-slate-500">
                  File looks different? Give it and the template to an AI assistant and ask it to match them. Only a few
                  rows?{' '}
                  <Link to="/add/several" className="underline hover:text-slate-300">
                    Paste them in
                  </Link>{' '}
                  instead.
                </p>
              </div>
            )}
            {errorBox}
            <div className="flex flex-wrap items-center justify-end gap-2">
              {!result && (
                <Button
                  variant="ghost"
                  onClick={() =>
                    downloadText('copper-template.csv', TEMPLATE_CSV.replaceAll('USD', defaultCurrency), 'text/csv')
                  }
                >
                  Download template
                </Button>
              )}
              <label className="inline-flex cursor-pointer items-center justify-center rounded-lg bg-brand-500 px-4 py-2 text-sm font-medium text-white transition focus-within:ring-2 focus-within:ring-brand-400 hover:bg-brand-400">
                <input
                  type="file"
                  accept=".csv,.tsv,.txt,text/csv"
                  className="sr-only"
                  onChange={(e) => {
                    const f = e.target.files?.[0];
                    e.target.value = '';
                    if (f) void onFile(f);
                  }}
                />
                {result ? 'Import another' : 'Choose file'}
              </label>
            </div>
          </div>
        ) : (
          <div className="space-y-5">
            <div>
              <div className="text-sm text-slate-200">
                {entries === 0
                  ? 'Nothing new to import from this file.'
                  : [
                      plan.transactions.length > 0 && count(plan.transactions.length, 'entry', 'entries'),
                      plan.transfers.length > 0 && count(plan.transfers.length, 'transfer'),
                    ]
                      .filter(Boolean)
                      .join(' and ') + ' to import'}
                {entries > 0 && <DateSpan plan={plan} />}
              </div>
              <div className="mt-0.5 truncate text-xs text-slate-500">{file.name}</div>
              {plan.alreadyIn > 0 && (
                <p className="mt-2 text-xs text-slate-400">
                  {count(plan.alreadyIn, 'row is', 'rows are')} already in Copper (same day, account and amount) and will be
                  left out.
                </p>
              )}
              {plan.near.length > 0 && (
                <div className="mt-2 rounded-lg border border-slate-800 px-3 py-2 text-xs text-slate-400">
                  <details>
                    <summary className="cursor-pointer">
                      {count(plan.near.length, 'row looks', 'rows look')} like something you already have
                    </summary>
                    <ul className="mt-2 space-y-1">
                      {plan.near.slice(0, SHOWN).map((n, i) => (
                        <li key={i}>
                          {formatMoney(n.amountMinor, n.currency, { signed: true })} on {formatHumanDate(n.date)}, in Copper on{' '}
                          {formatHumanDate(n.bookDate)} · {n.account}
                        </li>
                      ))}
                      {plan.near.length > SHOWN && <li>And {(plan.near.length - SHOWN).toLocaleString()} more.</li>}
                    </ul>
                  </details>
                  <label className="mt-2 flex items-center gap-2 text-slate-300">
                    <input
                      type="checkbox"
                      checked={includeNear}
                      disabled={importing}
                      onChange={(e) => setIncludeNear(e.target.checked)}
                      className="h-4 w-4 accent-brand-500"
                    />
                    Import them too
                  </label>
                </div>
              )}
              {plan.skipped.length > 0 && (
                <details className="mt-2 rounded-lg border border-warning/30 bg-warning/10 px-3 py-2 text-xs text-warning">
                  <summary className="cursor-pointer">
                    {count(plan.skipped.length, 'row')} can’t be used and will be left out
                  </summary>
                  <ul className="mt-2 space-y-1.5">
                    {plan.skipped.slice(0, SHOWN).map((s, i) => (
                      <li key={i} className="break-words">
                        <span className="text-slate-300">{s.row}</span>: {s.reason}
                      </li>
                    ))}
                    {plan.skipped.length > SHOWN && (
                      <li>And {(plan.skipped.length - SHOWN).toLocaleString()} more.</li>
                    )}
                  </ul>
                </details>
              )}
            </div>

            {plan.transactions.length > 0 && (
              <section>
                <h4 className="mb-2 text-xs font-semibold uppercase text-slate-500">The first few, as Copper reads them</h4>
                <ul className="divide-y divide-slate-800 rounded-lg border border-slate-800 text-sm">
                  {plan.transactions.slice(0, PREVIEW).map((t, i) => {
                    const currency = plan.accounts.find((a) => a.name === t.account)!.currency;
                    const category = plan.categories.find((c) => c.key === t.category)?.name;
                    return (
                      <li key={i} className="flex items-baseline justify-between gap-3 px-3 py-2">
                        <span className="min-w-0">
                          <span className="block truncate text-slate-200">{category ?? 'Uncategorised'}</span>
                          <span className="block truncate text-xs text-slate-500">
                            {[formatHumanDate(t.date), t.account, t.note].filter(Boolean).join(' · ')}
                          </span>
                        </span>
                        <span className={`shrink-0 tabular-nums ${t.kind === 'income' ? 'text-success' : 'text-slate-200'}`}>
                          {formatMoney(t.kind === 'income' ? t.amountMinor : -t.amountMinor, currency, { signed: true })}
                        </span>
                      </li>
                    );
                  })}
                </ul>
              </section>
            )}

            {(flip || plan.transactions.length > 0) && sheet.columns.includes('amount') && (
              <label className="flex items-center gap-2 text-sm text-slate-300">
                <input
                  type="checkbox"
                  checked={flip}
                  disabled={importing}
                  onChange={(e) => setFlip(e.target.checked)}
                  className="h-4 w-4 accent-brand-500"
                />
                Money in and out are the wrong way round
              </label>
            )}
            {sheet.ambiguous && (
              <Select label="Dates in this file are" value={order} onChange={(e) => setOrder(e.target.value as DateOrder)}>
                <option value="dmy">Day first (03/04 is 3 April)</option>
                <option value="mdy">Month first (03/04 is 4 March)</option>
              </Select>
            )}

            <section>
              <h4 className="mb-2 text-xs font-semibold uppercase text-slate-500">Accounts</h4>
              <ul className="divide-y divide-slate-800 rounded-lg border border-slate-800">
                {plan.accounts.map((a) => (
                  <li key={a.name} className="grid gap-2 px-3 py-2 sm:grid-cols-[minmax(0,1fr)_minmax(0,2fr)] sm:items-center">
                    <span className="truncate text-sm text-slate-200">{a.name}</span>
                    <span className="grid grid-cols-2 gap-2">
                      {!replace && (
                        <Select
                          aria-label={`Where ${a.name} goes`}
                          value={a.existingId ?? NEW}
                          onChange={(e) =>
                            setLinks((l) => ({ ...l, [a.name]: e.target.value === NEW ? null : e.target.value }))
                          }
                        >
                          <option value={NEW}>New account</option>
                          {file.book.accounts.map((b) => (
                            <option key={b.id} value={b.id}>
                              {b.name}
                              {b.archived_at ? ' (archived)' : ''}
                            </option>
                          ))}
                        </Select>
                      )}
                      {!a.existingId && (
                        <Select
                          aria-label={`Type of ${a.name}`}
                          value={types[a.name] ?? a.type}
                          onChange={(e) => setTypes((t) => ({ ...t, [a.name]: e.target.value as AccountType }))}
                        >
                          {ACCOUNT_TYPES.map((t) => (
                            <option key={t.value} value={t.value}>
                              {t.label}
                            </option>
                          ))}
                        </Select>
                      )}
                    </span>
                  </li>
                ))}
              </ul>
              {plan.beforeStart.map((b) => (
                <p key={b.name} className="mt-2 text-xs text-slate-400">
                  {count(b.rows, 'entry', 'entries')} for {b.name} {b.rows === 1 ? 'is' : 'are'} from before{' '}
                  {formatHumanDate(b.startsOn)}, the day its balance starts from, so {b.rows === 1 ? 'it' : 'they'} won’t
                  change its balance.
                </p>
              ))}
              {plan.accounts.some((a) => !a.existingId) && (
                <p className="mt-2 text-xs text-slate-400">
                  New accounts start from zero. Set what each one held at the start in Accounts afterwards.
                </p>
              )}
            </section>

            <div className="text-sm text-slate-300">
              <label className="flex items-center gap-2">
                <input
                  type="checkbox"
                  checked={replace}
                  disabled={importing}
                  onChange={(e) => setReplace(e.target.checked)}
                  className="h-4 w-4 accent-brand-500"
                />
                Delete what’s in Copper now, and start from this file
              </label>
              {replace && (
                <p className="mt-1 pl-6 text-xs text-warning">
                  {sync.bookId
                    ? 'Everything in your book is deleted first, on every device that shares it.'
                    : 'Everything on this device is deleted first.'}
                </p>
              )}
              <p className="mt-1 pl-6 text-xs text-slate-500">{safetyNote('before import', !!sync.bookId)}</p>
            </div>

            {errorBox}

            {importing && (
              <div role="status" className="space-y-1.5">
                <div className="flex items-baseline justify-between gap-3 text-sm">
                  <span className="text-slate-200">
                    {!progress
                      ? replace
                        ? 'Clearing your current data…'
                        : 'Starting…'
                      : progress.done < progress.total
                        ? `Importing ${progress.done.toLocaleString()} of ${progress.total.toLocaleString()} entries…`
                        : 'Finishing up…'}
                  </span>
                  <span className="text-xs text-slate-500">Keep this tab open</span>
                </div>
                <div className="h-1.5 overflow-hidden rounded-full bg-slate-800">
                  <div
                    className="h-full rounded-full bg-brand-500 transition-[width]"
                    style={{ width: `${progress ? Math.round((progress.done / progress.total) * 100) : 2}%` }}
                  />
                </div>
              </div>
            )}

            <div className="flex items-center justify-end gap-2">
              <Button variant="ghost" onClick={reset} disabled={importing}>
                Pick another file
              </Button>
              <Button
                variant={replace ? 'danger' : 'primary'}
                onClick={() => void onImport()}
                disabled={importing || entries === 0}
              >
                {importing ? 'Importing…' : replace ? 'Delete and import' : 'Import'}
              </Button>
            </div>
          </div>
        )}
      </Modal>
    </Card>
  );
}

/** ", 3 Jan 2026 to 5 Dec 2026": the quickest sign of dates read the wrong way round. */
function DateSpan({ plan }: { plan: { transactions: { date: string }[]; transfers: { date: string }[] } }) {
  let from = '9999';
  let to = '';
  for (const { date } of [...plan.transactions, ...plan.transfers]) {
    if (date < from) from = date;
    if (date > to) to = date;
  }
  return <span className="text-slate-400">, {from === to ? formatHumanDate(from) : `${formatHumanDate(from)} to ${formatHumanDate(to)}`}</span>;
}
