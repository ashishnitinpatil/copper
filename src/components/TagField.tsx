import { useCallback, useRef, useState, type Dispatch, type SetStateAction } from 'react';
import { Plus, Tag as TagIcon } from 'lucide-react';
import { useDB } from '@/db/DBProvider';
import { useQuery } from '@/db/useQuery';
import { createTag, listTags, tagNamed } from '@/db/queries/tags';
import { uuid } from '@/db/uuid';
import type { Tag } from '@/db/types';
import { useDefaultCurrency } from '@/app/AppSettingsProvider';
import { TAG_COLORS, TagPicker } from '@/components/ui/TagPicker';

const CHIP =
  'inline-flex items-center gap-1 rounded-full border border-dashed border-slate-600 px-2.5 py-1 text-xs font-medium text-slate-400 hover:border-slate-500 hover:text-slate-100';

/**
 * An entry's tags, on every form that adds or edits one, with a way to make a
 * new tag by name right there (dates and a budget are added on the Tags page).
 * `compact`, for the keypad screen: a button naming what's chosen, beside
 * another field in a wrapping row, with the list under them once opened.
 */
export function TagField({
  selected,
  onChange,
  compact,
}: {
  selected: Set<string>;
  onChange: Dispatch<SetStateAction<Set<string>>>;
  compact?: boolean;
}) {
  const db = useDB();
  const currency = useDefaultCurrency();
  const tags = useQuery<Tag[]>(useCallback((d) => listTags(d), []), { deps: ['tags'], cacheKey: 'tags' }).data ?? [];
  const [open, setOpen] = useState(false);
  /** The new tag's name; null while not making one. */
  const [name, setName] = useState<string | null>(null);
  // Enter, leaving the box and its disappearing can all come at once: the first takes the name.
  const typed = useRef('');
  const write = (value: string | null) => {
    typed.current = value ?? '';
    setName(value);
  };

  const toggle = (id: string) => {
    onChange((cur) => {
      const next = new Set(cur);
      if (!next.delete(id)) next.add(id);
      return next;
    });
    setOpen(false);
  };

  // Chosen before it's saved, so an entry saved right after typing it has it too.
  const make = () => {
    const wanted = typed.current.trim();
    write(null);
    if (!wanted) return;
    const same = tagNamed(tags, wanted);
    const id = same?.id ?? uuid();
    onChange((cur) => new Set(cur).add(id));
    if (!same) void createTag(db, { name: wanted, color: TAG_COLORS[tags.length % TAG_COLORS.length], currency }, id);
  };
  const makeAndClose = () => {
    make();
    setOpen(false);
  };

  const newTag =
    name === null ? (
      <button type="button" className={CHIP} onClick={() => write('')}>
        <Plus className="h-3 w-3" aria-hidden /> New tag
      </button>
    ) : (
      <span className="inline-flex items-center gap-1.5">
        <input
          autoFocus
          aria-label="New tag’s name"
          placeholder="Goa trip"
          value={name}
          onChange={(e) => write(e.target.value)}
          onBlur={make}
          onKeyDown={(e) => {
            if (e.nativeEvent.isComposing) return;
            if (e.key === 'Enter') makeAndClose();
            // Leaves the name, not the dialog this is in.
            else if (e.key === 'Escape') write(null);
            else return;
            e.preventDefault();
            e.stopPropagation();
          }}
          className="w-36 rounded-full border border-slate-700 bg-slate-900 px-3 py-1 text-base text-slate-50 placeholder:text-slate-500 focus:border-brand-400 focus:outline-none sm:text-xs"
        />
        <button type="button" onMouseDown={(e) => e.preventDefault()} onClick={makeAndClose} disabled={!name.trim()} className="px-1 text-xs font-medium text-brand-400 disabled:opacity-50">
          Add tag
        </button>
      </span>
    );

  const picker = (
    <TagPicker tags={tags} selected={selected} onToggle={toggle}>
      {newTag}
    </TagPicker>
  );

  if (compact) {
    const chosen = tags.filter((t) => selected.has(t.id));
    const names = chosen.map((t) => t.name).join(', ');
    return (
      <div role="group" aria-label="Tags" className="contents">
        <button
          type="button"
          aria-label={names ? `Tags: ${names}` : 'Tag'}
          aria-expanded={open}
          onClick={() => {
            setOpen(!open);
            write(!open && tags.length === 0 ? '' : null);
          }}
          className={`inline-flex max-w-[45%] items-center gap-1.5 rounded-lg border px-3 py-2 text-sm ${
            names ? 'border-brand-500/50 text-slate-50' : 'border-slate-700 text-slate-400 hover:text-slate-100'
          }`}
        >
          <TagIcon className={`h-4 w-4 shrink-0 ${names ? 'text-brand-400' : 'text-slate-500'}`} aria-hidden />
          <span className="truncate">{chosen.length > 1 ? `${chosen.length} tags` : names || 'Tag'}</span>
        </button>
        {open && <div className="basis-full">{picker}</div>}
      </div>
    );
  }
  return (
    <div role="group" aria-label="Tags" className="space-y-1.5">
      <div className="text-xs font-medium uppercase tracking-wide text-slate-400">Tags</div>
      {picker}
    </div>
  );
}
