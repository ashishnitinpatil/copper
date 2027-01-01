import { hasOwnBook, leaveDemo } from './demo';

/** Across the top of every page of the sample: what this is, and the way out. */
export function DemoBar() {
  return (
    <div
      role="region"
      aria-label="Sample data"
      className="mb-4 flex items-center justify-between gap-3 rounded-xl border border-brand-500/30 bg-brand-500/10 px-3 py-2 sm:px-4"
    >
      <p className="min-w-0 text-xs text-slate-300 sm:text-sm">
        <span className="font-semibold text-slate-100">Sample data.</span> Nothing here is saved.
      </p>
      <button
        type="button"
        onClick={() => leaveDemo(hasOwnBook ? '/dashboard' : '/welcome')}
        className="shrink-0 rounded-lg bg-brand-500 px-3 py-1.5 text-xs sm:text-sm font-medium text-white transition hover:bg-brand-400"
      >
        {hasOwnBook ? 'Back to my own' : 'Start my own'}
      </button>
    </div>
  );
}

/** In place of the settings that only mean something for a book of your own. */
export function NotInDemo() {
  return (
    <div className="rounded-xl border border-slate-800 bg-slate-900/40 p-5 text-sm text-slate-400">
      Syncing, sharing with a partner, importing and backups are for your own entries, so they’re off in the sample.
    </div>
  );
}
