import { useId } from 'react';

/**
 * "Ask me first" for a repeating entry, on every form that sets one up (the
 * Add page's Repeats and the repeating-entry form), so the two can't drift.
 * `compact`: one line of help, for the Add page's keypad screen.
 */
export function AskFirstField({
  checked,
  onChange,
  compact,
}: {
  checked: boolean;
  onChange: (checked: boolean) => void;
  compact?: boolean;
}) {
  const id = useId();
  return (
    <div className="flex items-start gap-2.5">
      <input
        id={id}
        type="checkbox"
        checked={checked}
        onChange={(e) => onChange(e.target.checked)}
        aria-describedby={`${id}-help`}
        className="mt-0.5 h-4 w-4 rounded border-slate-600 bg-slate-900 text-brand-500 focus:ring-brand-400"
      />
      <div className="text-sm">
        <label htmlFor={id} className="text-slate-200">
          Ask me first
        </label>
        <p id={`${id}-help`} className="text-xs text-slate-400">
          {compact
            ? 'Use this when the amount changes each time, like a bill. Each date waits in To do until you enter the real amount and add it, or skip it.'
            : 'For amounts that change, like a salary or a cook’s pay. On each date Copper asks you for the actual amount, or lets you skip that one, instead of adding it by itself. Until you do, Cashflow still counts it.'}
        </p>
      </div>
    </div>
  );
}
