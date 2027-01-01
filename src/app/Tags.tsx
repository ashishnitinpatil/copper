import { useCallback, useEffect, useMemo, useState, type ReactNode } from 'react';
import { Link, useLocation, useNavigate, useSearchParams } from 'react-router-dom';
import { DateField } from '@/components/ui/DateField';
import { ArrowLeft, Plus } from 'lucide-react';
import { PageShell } from './PageShell';
import { Button } from '@/components/ui/Button';
import { Card, EmptyState } from '@/components/ui/Card';
import { Input } from '@/components/ui/Input';
import { Combobox } from '@/components/ui/Combobox';
import { Modal } from '@/components/ui/Modal';
import { CategoryCoin } from '@/components/ui/CategoryCoin';
import { useDB } from '@/db/DBProvider';
import { useQuery } from '@/db/useQuery';
import {
  listTagsWithSpend,
  getTagCategorySpend,
  listTransactionsForTag,
  listUntaggedInWindow,
  bulkAddTag,
  createTag,
  updateTag,
  archiveTag,
  restoreTag,
  tagNamed,
  type TagWithSpend,
  type TagCategorySpend,
  type TagInput,
} from '@/db/queries/tags';
import type { TransactionWithMeta } from '@/db/queries/transactions';
import { formatMoney, parseAmount, fromMinor, CURRENCY_OPTIONS } from '@/lib/money';
import { ConvertedMark } from '@/components/ConvertedMark';
import { formatHumanDate, formatRelativeDate } from '@/lib/dates';
import { useAppSettings, useDefaultCurrency } from './AppSettingsProvider';
import { Glyph } from '@/components/ui/Glyph';
import { IconPicker } from '@/components/ui/IconPicker';
import { TAG_COLORS } from '@/components/ui/TagPicker';
import { offerUndo } from './Shortcuts';

const PRESET_ICONS = ['🏖️', '✈️', '🏔️', '🎉', '🎁', '🏠', '💼', '🍽️', '🚗', '💍', '🎓', '🩺', '🏕️', '👶', '❤️', '🎯'];

/** Money that goes out (or comes in) anyway, trip or not: left for the person to tick. */
const isRegular = (t: TransactionWithMeta) => t.kind === 'income' || !!t.recurring_id || !!t.payment_of || t.id.startsWith('plan:');

function isDated(t: { starts_on: string | null; ends_on: string | null }): boolean {
  return !!t.starts_on || !!t.ends_on;
}

/** Compact range like "Jun 1 – Jun 10" / "from Jun 1" / "until Jun 10". */
function formatRange(starts: string | null, ends: string | null): string {
  if (starts && ends) return `${formatHumanDate(starts)} – ${formatHumanDate(ends)}`;
  if (starts) return `from ${formatHumanDate(starts)}`;
  if (ends) return `until ${formatHumanDate(ends)}`;
  return '';
}

export function Tags() {
  const { defaultCurrency, fxRates } = useAppSettings();
  const db = useDB();
  const navigate = useNavigate();
  const fromList = (useLocation().state as { fromList?: boolean } | null)?.fromList;
  // The open tag is in the address, so Back returns to the list, and from an
  // entry to its tag.
  const openId = useSearchParams()[0].get('tag');
  const openTag = (id: string) => navigate(`/tags?tag=${encodeURIComponent(id)}`, { state: { fromList: true } });
  const closeTag = () => (fromList ? navigate(-1) : navigate('/tags', { replace: true }));
  const [nameTaken, setNameTaken] = useState<string | null>(null);
  const [creating, setCreating] = useState(false);
  const [editing, setEditing] = useState<TagWithSpend | null>(null);

  const tagsState = useQuery<TagWithSpend[]>(
    useCallback((d) => listTagsWithSpend(d, defaultCurrency, fxRates, true), [defaultCurrency, fxRates]),
    { deps: ['tags', 'transaction_tags', 'transactions', 'accounts'] },
  );

  const { tags, archived } = useMemo(() => {
    const all = tagsState.data ?? [];
    return { tags: all.filter((t) => !t.archived_at), archived: all.filter((t) => t.archived_at) };
  }, [tagsState.data]);
  const open = tags.find((t) => t.id === openId) ?? null;

  const { trips, labels } = useMemo(() => {
    const trips: TagWithSpend[] = [];
    const labels: TagWithSpend[] = [];
    for (const t of tags) (isDated(t) ? trips : labels).push(t);
    return { trips, labels };
  }, [tags]);

  const restore = async (t: TagWithSpend) => {
    setNameTaken(null);
    if (tagNamed(tags, t.name)) setNameTaken(t.name);
    else await restoreTag(db, t.id);
  };

  if (open) {
    return (
      <TagDetail
        key={open.id}
        tag={open}
        onBack={closeTag}
        onEdit={() => setEditing(open)}
        formModal={
          <TagFormModal
            open={editing?.id === open.id}
            existing={editing}
            tags={tags}
            onClose={() => setEditing(null)}
            onArchived={closeTag}
          />
        }
      />
    );
  }

  return (
    <PageShell
      title="Tags"
      subtitle="See what a trip, an event or a project cost, across categories"
      actions={
        tags.length > 0 ? (
          <Button onClick={() => setCreating(true)}><Plus className="h-4 w-4" /> New tag</Button>
        ) : undefined
      }
    >
      {tags.length === 0 && !tagsState.loading && (
        <EmptyState
          title="No tags yet"
          description="A trip is hotels, food and taxis. Give them one tag, like “Goa trip”, and see what it all came to. You can set a budget for it too."
          action={<Button onClick={() => setCreating(true)}><Plus className="h-4 w-4" /> New tag</Button>}
        />
      )}

      {trips.length > 0 && (
        <section className="space-y-3">
          {labels.length > 0 && (
            <h2 className="text-xs font-semibold uppercase tracking-wide text-slate-500">Trips &amp; events</h2>
          )}
          <div className="grid gap-3 sm:grid-cols-2 lg:grid-cols-3">
            {trips.map((t) => (
              <TagCard key={t.id} tag={t} onOpen={() => openTag(t.id)} />
            ))}
          </div>
        </section>
      )}

      {labels.length > 0 && (
        <section className="space-y-3">
          {trips.length > 0 && (
            <h2 className="text-xs font-semibold uppercase tracking-wide text-slate-500">Other tags</h2>
          )}
          <div className="grid gap-3 sm:grid-cols-2 lg:grid-cols-3">
            {labels.map((t) => (
              <TagCard key={t.id} tag={t} onOpen={() => openTag(t.id)} />
            ))}
          </div>
        </section>
      )}

      {archived.length > 0 && (
        <Card>
          <h2 className="mb-3 text-sm font-semibold text-slate-300">Archived</h2>
          <ul className="space-y-2 text-sm text-slate-400">
            {archived.map((t) => (
              <li key={t.id} className="flex items-center justify-between gap-3">
                <span className="flex min-w-0 items-center gap-2">
                  <Glyph icon={t.icon} className="h-4 w-4 shrink-0" />
                  <span className="truncate">{t.name}</span>
                </span>
                <span className="flex shrink-0 items-center gap-3">
                  <span className="text-xs tabular-nums text-slate-500">{formatMoney(t.expense_minor, t.currency)}</span>
                  <button
                    type="button"
                    aria-label={`Restore ${t.name}`}
                    onClick={() => void restore(t)}
                    className="text-xs text-brand-400 hover:underline"
                  >
                    Restore
                  </button>
                </span>
              </li>
            ))}
          </ul>
          {nameTaken && (
            <p role="alert" className="mt-3 text-xs text-danger">
              You already have a tag called {nameTaken}. Rename that one first, then restore this.
            </p>
          )}
        </Card>
      )}

      <TagFormModal open={creating} tags={tags} onClose={() => setCreating(false)} />
    </PageShell>
  );
}

const countEntries = (n: number) => `${n} ${n === 1 ? 'entry' : 'entries'}`;

function TagCard({ tag, onOpen }: { tag: TagWithSpend; onOpen: () => void }) {
  const color = tag.color ?? '#94a3b8';
  const dated = isDated(tag);
  const hasBudget = tag.budget_minor != null && tag.budget_minor > 0;
  const pct = hasBudget ? Math.min((tag.expense_minor / tag.budget_minor!) * 100, 100) : 0;
  const over = hasBudget && tag.expense_minor > tag.budget_minor!;
  const barColor = over ? 'bg-clay-500' : pct > 80 ? 'bg-warning' : 'bg-mint-500';

  return (
    <button
      onClick={onOpen}
      className="rounded-xl border border-slate-800 bg-slate-900/40 p-4 text-left transition hover:-translate-y-0.5 hover:border-brand-500"
    >
      <div className="flex items-center gap-2">
        <span className="h-2.5 w-2.5 shrink-0 rounded-full" style={{ backgroundColor: color }} />
        <span className="flex min-w-0 items-center gap-1.5 text-sm font-medium text-slate-50">
          <Glyph icon={tag.icon} className="h-3.5 w-3.5 text-slate-400" />
          <span className="truncate">{tag.name}</span>
        </span>
      </div>
      {dated && (
        <div className="mt-1 text-xs text-slate-500">{formatRange(tag.starts_on, tag.ends_on)}</div>
      )}
      <div className="mt-3 flex items-baseline justify-between">
        <span className={`${hasBudget ? 'text-lg' : 'font-display text-2xl'} font-semibold tabular-nums ${over ? 'text-clay-400' : 'text-slate-50'}`}>
          {tag.converted_from.length > 0 && (
            <span title={`Includes amounts in ${tag.converted_from.join(' and ')}, converted`}>≈ </span>
          )}
          {!hasBudget
            ? formatMoney(tag.expense_minor, tag.currency)
            : over
              ? `Over by ${formatMoney(tag.expense_minor - tag.budget_minor!, tag.currency)}`
              : `${formatMoney(tag.budget_minor! - tag.expense_minor, tag.currency)} left`}
        </span>
        {!hasBudget && <span className="text-xs text-slate-500">{countEntries(tag.tx_count)}</span>}
      </div>
      {hasBudget && (
        <>
          <div className="mt-2 h-1.5 rounded-full bg-slate-800">
            <div className={`h-full rounded-full transition-all ${barColor}`} style={{ width: `${pct}%` }} />
          </div>
          <div className="mt-1.5 text-xs tabular-nums text-slate-500">
            {formatMoney(tag.expense_minor, tag.currency)} spent of {formatMoney(tag.budget_minor!, tag.currency)}
          </div>
        </>
      )}
    </button>
  );
}

interface TagDetailProps {
  tag: TagWithSpend;
  onBack: () => void;
  onEdit: () => void;
  formModal: ReactNode;
}

function TagDetail({ tag, onBack, onEdit, formModal }: TagDetailProps) {
  const { defaultCurrency, fxRates } = useAppSettings();
  const color = tag.color ?? '#94a3b8';
  const hasBudget = tag.budget_minor != null && tag.budget_minor > 0;
  const net = tag.income_minor - tag.expense_minor;

  const catState = useQuery<TagCategorySpend[]>(
    useCallback((d) => getTagCategorySpend(d, tag.id, tag.currency, defaultCurrency, fxRates),
      [tag.id, tag.currency, defaultCurrency, fxRates]),
    { deps: ['transaction_tags', 'transactions', 'accounts', 'categories'] },
  );
  const txState = useQuery<TransactionWithMeta[]>(
    useCallback((d) => listTransactionsForTag(d, tag.id), [tag.id]),
    { deps: ['transaction_tags', 'transactions', 'accounts', 'categories'] },
  );
  const windowComplete = !!tag.starts_on && !!tag.ends_on;
  const suggState = useQuery<TransactionWithMeta[]>(
    useCallback(
      (d) => (windowComplete ? listUntaggedInWindow(d, tag.id, tag.starts_on!, tag.ends_on!) : Promise.resolve([])),
      [tag.id, tag.starts_on, tag.ends_on, windowComplete],
    ),
    { deps: ['transaction_tags', 'transactions', 'accounts'] },
  );

  const cats = catState.data ?? [];
  const grandTotal = cats.reduce((s, c) => s + c.total, 0);
  const suggestions = suggState.data ?? [];

  const pct = hasBudget ? Math.min((tag.expense_minor / tag.budget_minor!) * 100, 100) : 0;
  const over = hasBudget && tag.expense_minor > tag.budget_minor!;
  const barColor = over ? 'bg-clay-500' : pct > 80 ? 'bg-warning' : 'bg-mint-500';

  const likely = suggestions.filter((t) => !isRegular(t)).length;
  const [choosing, setChoosing] = useState(false);

  return (
    <PageShell
      title={tag.name}
      subtitle={isDated(tag) ? formatRange(tag.starts_on, tag.ends_on) : countEntries(tag.tx_count)}
      actions={
        <div className="flex items-center gap-2">
          <Button variant="ghost" onClick={onBack}><ArrowLeft className="h-4 w-4" /> Back</Button>
          <Button variant="secondary" onClick={onEdit}>Edit</Button>
        </div>
      }
    >
      <Card>
        <div className="flex items-center gap-2 text-xs uppercase tracking-wide text-slate-500">
          <span className="h-2 w-2 rounded-full" style={{ backgroundColor: color }} />
          Total spent
        </div>
        <div className={`mt-1 font-display text-4xl font-semibold tabular-nums sm:text-5xl ${over ? 'text-clay-400' : 'text-slate-50'}`}>
          <ConvertedMark currencies={tag.converted_from} target={tag.currency} /> {formatMoney(tag.expense_minor, tag.currency)}
        </div>
        {hasBudget && (
          <>
            <div className="mt-3 h-2 rounded-full bg-slate-800">
              <div className={`h-full rounded-full transition-all ${barColor}`} style={{ width: `${pct}%` }} />
            </div>
            <div className="mt-1 text-sm text-slate-400">
              {over ? (
                <span className="text-clay-400">
                  Over by {formatMoney(tag.expense_minor - tag.budget_minor!, tag.currency)}
                </span>
              ) : (
                <>{formatMoney(tag.budget_minor! - tag.expense_minor, tag.currency)} left of {formatMoney(tag.budget_minor!, tag.currency)}</>
              )}
            </div>
          </>
        )}
        {tag.income_minor > 0 && (
          <div className="mt-2 text-sm text-slate-400">
            +{formatMoney(tag.income_minor, tag.currency)} income tagged · net{' '}
            <span className={net >= 0 ? 'text-mint-400' : 'text-clay-400'}>
              {formatMoney(net, tag.currency, { signed: true })}
            </span>
          </div>
        )}
        {tag.later_count > 0 && (
          <div className="mt-2 text-sm text-slate-400">{countEntries(tag.later_count)} dated after today, not counted yet</div>
        )}
      </Card>

      {windowComplete && likely > 0 && (
        <Card className="border-brand-500/30">
          <div className="flex items-center justify-between gap-3">
            <div className="text-sm text-slate-300">
              {countEntries(likely)} from these dates {likely === 1 ? 'doesn’t' : 'don’t'} have this tag.
            </div>
            <Button size="sm" variant="secondary" className="shrink-0" onClick={() => setChoosing(true)}>Choose</Button>
          </div>
        </Card>
      )}

      {cats.length > 0 && (
        <Card className="space-y-3">
          <h2 className="text-xs font-semibold uppercase tracking-wide text-slate-500">By category</h2>
          {cats.map((c) => {
            const p = grandTotal > 0 ? (c.total / grandTotal) * 100 : 0;
            return (
              <div key={c.category_id ?? '__none'}>
                <div className="mb-1 flex items-center justify-between text-sm">
                  <span className="flex items-center gap-1.5 text-slate-50">
                    <Glyph icon={c.category_icon} className="h-3.5 w-3.5 text-slate-400" /> {c.category_name ?? 'Uncategorised'}
                  </span>
                  <span className="tabular-nums text-slate-300">
                    {formatMoney(c.total, tag.currency)} <span className="text-slate-500">({p.toFixed(1)}%)</span>
                  </span>
                </div>
                <div className="h-2 rounded-full bg-slate-800">
                  <div className="h-full rounded-full bg-brand-500 transition-all" style={{ width: `${p}%` }} />
                </div>
              </div>
            );
          })}
        </Card>
      )}

      {(txState.data?.length ?? 0) > 0 && (
        <div>
          <h2 className="mb-2 text-xs font-semibold uppercase tracking-wide text-slate-500">Tagged transactions</h2>
          <Card className="!p-0">
            <ul className="divide-y divide-slate-800">
              {(txState.data ?? []).map((t) => (
                <li key={t.id}>
                  <Link
                    to={`/transactions?tag=${encodeURIComponent(tag.id)}&entry=${encodeURIComponent(t.payment_of || t.id)}`}
                    className="flex items-center justify-between gap-3 px-4 py-3 hover:bg-slate-900/50"
                  >
                    <div className="flex min-w-0 items-center gap-3">
                      {t.kind === 'transfer' ? (
                        <span className="inline-flex h-9 w-9 shrink-0 items-center justify-center rounded-full bg-slate-800 text-slate-400">↔</span>
                      ) : (
                        <CategoryCoin name={t.category_name ?? 'Uncategorised'} color={t.category_color} icon={t.category_icon} size="sm" />
                      )}
                      <div>
                        <div className="text-sm font-medium text-slate-50">
                          {t.category_name ?? (t.kind === 'transfer' ? 'Transfer' : 'Uncategorised')}
                        </div>
                        <div className="text-xs text-slate-500">
                          {formatRelativeDate(t.occurred_on)} · {t.account_name}{t.note ? ` · ${t.note}` : ''}
                        </div>
                      </div>
                    </div>
                    <div className={`shrink-0 text-sm font-semibold tabular-nums ${t.amount_minor < 0 ? 'text-clay-400' : 'text-mint-400'}`}>
                      {formatMoney(t.amount_minor, t.account_currency, { signed: true })}
                    </div>
                  </Link>
                </li>
              ))}
            </ul>
          </Card>
        </div>
      )}

      {tag.tx_count === 0 && (
        <EmptyState
          title="Nothing tagged yet"
          description="Pick this tag when you add an expense. For ones already in Copper, tap Select on the Transactions page, pick them, then tap the tag."
        />
      )}

      {formModal}
      {choosing && <ChooseEntries tag={tag} entries={suggestions} onClose={() => setChoosing(false)} />}
    </PageShell>
  );
}

/** Entries from a trip's dates, to tick the ones that were part of it. */
function ChooseEntries({ tag, entries, onClose }: { tag: TagWithSpend; entries: TransactionWithMeta[]; onClose: () => void }) {
  const db = useDB();
  // What's been flipped from how it starts, so a sync bringing more in doesn't undo any of it.
  const [flipped, setFlipped] = useState<Set<string>>(new Set());
  const [saving, setSaving] = useState(false);
  const ticked = entries.filter((t) => flipped.has(t.id) === isRegular(t));

  const save = async () => {
    setSaving(true);
    try {
      await bulkAddTag(db, ticked.map((t) => t.id), tag.id);
      offerUndo(`Tagged ${countEntries(ticked.length)} with ${tag.name}`);
      onClose();
    } finally {
      setSaving(false);
    }
  };

  return (
    <Modal open onClose={onClose} title={`Which were part of ${tag.name}?`}>
      <p className="text-sm text-slate-400">
        From {formatRange(tag.starts_on, tag.ends_on)}. Income, repeating entries, and loan and instalment charges start unticked.
      </p>
      <ul className="mt-3 max-h-[50vh] divide-y divide-slate-800 overflow-y-auto">
        {entries.map((t) => (
          <li key={t.id}>
            <label className="flex cursor-pointer items-center gap-3 py-2.5">
              <input
                type="checkbox"
                checked={ticked.includes(t)}
                onChange={() =>
                  setFlipped((cur) => {
                    const next = new Set(cur);
                    if (!next.delete(t.id)) next.add(t.id);
                    return next;
                  })
                }
                className="h-4 w-4 shrink-0 rounded border-slate-600 bg-slate-900 text-brand-500 focus:ring-brand-400"
              />
              <span className="min-w-0 flex-1">
                <span className="block truncate text-sm text-slate-50">
                  {t.category_name ?? 'Uncategorised'}
                  {t.note && <span className="text-slate-500"> · {t.note}</span>}
                </span>
                <span className="block text-xs text-slate-500">
                  {formatRelativeDate(t.occurred_on)} · {t.account_name}
                </span>
              </span>
              <span className={`shrink-0 text-sm font-semibold tabular-nums ${t.amount_minor < 0 ? 'text-clay-400' : 'text-mint-400'}`}>
                {formatMoney(t.amount_minor, t.account_currency, { signed: true })}
              </span>
            </label>
          </li>
        ))}
      </ul>
      <div className="flex justify-end gap-2 pt-4">
        <Button variant="ghost" onClick={onClose}>Cancel</Button>
        <Button onClick={save} disabled={saving || ticked.length === 0}>Tag {countEntries(ticked.length)}</Button>
      </div>
    </Modal>
  );
}

interface TagFormModalProps {
  open: boolean;
  existing?: TagWithSpend | null;
  /** The ones in use, whose names are taken. */
  tags: TagWithSpend[];
  onClose: () => void;
  onArchived?: () => void;
}

function TagFormModal({ open, existing, tags, onClose, onArchived }: TagFormModalProps) {
  const db = useDB();
  const defaultCurrency = useDefaultCurrency();
  const [name, setName] = useState('');
  const [icon, setIcon] = useState<string | null>(null);
  const [color, setColor] = useState(TAG_COLORS[8]);
  const [startsOn, setStartsOn] = useState('');
  const [endsOn, setEndsOn] = useState('');
  const [budgetInput, setBudgetInput] = useState('');
  const [currency, setCurrency] = useState(defaultCurrency);
  const [submitting, setSubmitting] = useState(false);

  useEffect(() => {
    if (!open) return;
    setName(existing?.name ?? '');
    setIcon(existing?.icon ?? null);
    setColor(existing?.color ?? TAG_COLORS[8]);
    setStartsOn(existing?.starts_on ?? '');
    setEndsOn(existing?.ends_on ?? '');
    setBudgetInput(
      existing?.budget_minor != null ? String(fromMinor(existing.budget_minor, existing.currency)) : '',
    );
    setCurrency(existing?.currency ?? defaultCurrency);
  }, [open, existing, defaultCurrency]);

  const budgetMinor = budgetInput.trim() ? parseAmount(budgetInput, currency) : null;
  const problem = tagNamed(tags.filter((t) => t.id !== existing?.id), name)
    ? `You already have a tag called ${name.trim()}.`
    : startsOn && endsOn && endsOn < startsOn
      ? 'The end date is before the start date.'
      : budgetInput.trim() && !(budgetMinor && budgetMinor > 0)
        ? 'The budget needs to be an amount more than 0.'
        : null;

  const handleSubmit = async () => {
    if (!name.trim() || problem || submitting) return;
    setSubmitting(true);
    try {
      const input: TagInput = {
        name: name.trim(),
        icon: icon || null,
        color,
        starts_on: startsOn || null,
        ends_on: endsOn || null,
        budget_minor: budgetMinor,
        currency,
      };
      if (existing) await updateTag(db, existing.id, input);
      else await createTag(db, input);
      onClose();
    } finally {
      setSubmitting(false);
    }
  };

  const handleArchive = async () => {
    if (!existing) return;
    await archiveTag(db, existing.id);
    offerUndo(`Archived ${existing.name}`);
    onClose();
    onArchived?.();
  };

  return (
    <Modal open={open} onClose={onClose} title={existing ? 'Edit tag' : 'New tag'}>
      <div className="space-y-4">
        <Input label="Name" value={name} onChange={(e) => setName(e.target.value)} placeholder="Goa trip" autoFocus />

        <IconPicker
          value={icon ?? ''}
          onChange={(v) => setIcon(v || null)}
          groups={[{ label: 'For trips, events and projects', icons: PRESET_ICONS }]}
          suggestFrom={name}
          defaultOption={<span className="text-xs">None</span>}
        />

        <div>
          <label className="block text-xs font-medium uppercase tracking-wide text-slate-400">Color</label>
          <div className="mt-2 flex flex-wrap gap-1.5">
            {TAG_COLORS.map((c) => (
              <button
                key={c}
                type="button"
                onClick={() => setColor(c)}
                className={`h-7 w-7 rounded-md ${
                  color.toLowerCase() === c ? 'ring-2 ring-white ring-offset-2 ring-offset-slate-900' : ''
                }`}
                style={{ backgroundColor: c }}
              />
            ))}
          </div>
        </div>

        <div className="rounded-lg border border-slate-800 bg-slate-900/40 p-3">
          <div className="grid grid-cols-2 gap-3">
            <DateField label="From" optional placeholder="No start" value={startsOn} onChange={setStartsOn} />
            <DateField label="To" optional placeholder="No end" value={endsOn} onChange={setEndsOn} />
          </div>
          <div className="mt-3 grid grid-cols-2 gap-3">
            <Input
              label="Budget"
              inputMode="decimal"
              value={budgetInput}
              onChange={(e) => setBudgetInput(e.target.value)}
              placeholder="Optional"
            />
            <Combobox
              label="Currency"
              value={currency}
              onChange={setCurrency}
              options={CURRENCY_OPTIONS}
            />
          </div>
          <p className="mt-3 text-xs text-slate-400">
            All optional. With dates, like a trip’s, Copper can show you what was spent on those days to tag.
          </p>
        </div>

        {problem && <p role="alert" className="text-sm text-danger">{problem}</p>}
        <div className="flex items-center justify-between gap-2 pt-1">
          {existing ? (
            <Button variant="danger" size="sm" onClick={handleArchive}>Archive</Button>
          ) : (
            <span />
          )}
          <div className="flex items-center gap-2">
            <Button variant="ghost" onClick={onClose}>Cancel</Button>
            <Button onClick={handleSubmit} disabled={submitting || !name.trim() || !!problem}>
              {existing ? 'Save' : 'Create'}
            </Button>
          </div>
        </div>
      </div>
    </Modal>
  );
}
