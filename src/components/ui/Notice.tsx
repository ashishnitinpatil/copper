import type { ReactNode } from 'react';

// Every pop-up notice in Copper reads the same way: what happened, at most one
// filled button for the thing to do, and a plain word to dismiss. They sit in
// the same place, above the bottom bar on phones.

/** Where notices sit. Stack several in one dock. */
export const NOTICE_DOCK =
  'pointer-events-none fixed inset-x-0 bottom-24 z-50 flex flex-col items-center gap-2 px-4 lg:bottom-8';

/** The one filled button a notice may have. Also for a Link styled as one. */
export const NOTICE_ACTION =
  'shrink-0 rounded-md bg-brand-500 px-3 py-1 text-xs font-semibold text-white hover:bg-brand-400 disabled:opacity-70';

/** The plain word that closes or backs out (Later, Got it, Cancel). */
export const NOTICE_DISMISS = 'shrink-0 text-xs text-slate-400 hover:text-slate-200';

interface NoticeProps {
  children: ReactNode;
  /** `done` marks something that just worked (a save): a green edge. */
  tone?: 'plain' | 'done';
  icon?: ReactNode;
  /** The action and dismiss controls, in that order. */
  controls?: ReactNode;
  /** 'status' by default; pass null where another live region already speaks. */
  role?: 'status' | 'alert' | null;
}

export function Notice({ children, tone = 'plain', icon, controls, role = 'status' }: NoticeProps) {
  return (
    <div
      role={role ?? undefined}
      aria-live={role ? undefined : 'polite'}
      className={`pointer-events-auto flex max-w-md items-center gap-3 rounded-lg border bg-slate-900/95 px-4 py-2 text-sm shadow-lg backdrop-blur motion-safe:animate-snack-in ${
        tone === 'done' ? 'border-mint-500/40' : 'border-slate-700'
      }`}
    >
      {icon}
      <span className="min-w-0 flex-1 text-slate-200">{children}</span>
      {controls}
    </div>
  );
}
