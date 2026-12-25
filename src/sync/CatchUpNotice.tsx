import { RefreshCw } from 'lucide-react';
import { useSync } from './SyncProvider';
import { useIsFirstPull } from './SyncSetupScreen';

// Away this long, a device has a lot to bring in, and on a phone that's minutes.
const AWAY_DAYS = 7;
const DAY_MS = 24 * 60 * 60 * 1000;

/**
 * While a device that hasn't synced for over a week catches up: how far along
 * it is, and that it takes longer than usual. Copper stays usable meanwhile.
 * (A device's very first sync has the full-screen SyncSetupScreen instead.)
 */
export function CatchUpNotice() {
  const { status, progress, lastSyncAt, stopSync } = useSync();
  const firstPull = useIsFirstPull();
  if (status !== 'syncing' || firstPull || !lastSyncAt) return null;
  const days = Math.floor((Date.now() - new Date(lastSyncAt).getTime()) / DAY_MS);
  if (!(days >= AWAY_DAYS)) return null;

  const sized = !!progress && progress.stage !== 'prepare' && progress.stage !== 'finish' && progress.total > 0;
  const pct = sized ? Math.min(100, Math.round((progress!.done / progress!.total) * 100)) : 0;
  // The same words as the chip beside the app name (ActivityBar's SyncChip).
  const step = !progress
    ? 'Comparing…'
    : {
        prepare: 'Comparing…',
        download: sized ? `Downloading — ${pct}%` : 'Downloading…',
        apply: `Bringing in changes — ${pct}%`,
        finish: 'Finishing up…',
        upload: sized ? `Saving to Google Drive — ${pct}%` : 'Saving to Google Drive…',
      }[progress.stage];

  return (
    <div role="status" className="mb-4 rounded-xl border border-info/40 bg-info/10 p-4">
      <div className="flex items-center gap-2 text-sm font-medium text-slate-100">
        <RefreshCw aria-hidden className="h-4 w-4 shrink-0 text-info motion-safe:animate-spin" />
        Catching up on {days} days of changes
      </div>
      <p className="mt-1 text-xs text-slate-400">
        This device last synced {days} days ago, so this takes longer than usual: a minute or more on a phone. You can
        keep using Copper; keep it open and it finishes sooner.
      </p>
      <div className="mt-3 flex items-center justify-between text-xs text-slate-300">
        <span>{step}</span>
        <button type="button" className="underline decoration-dotted hover:text-slate-100" onClick={stopSync}>
          Stop for now
        </button>
      </div>
      <div
        className="mt-1.5 h-1.5 overflow-hidden rounded-full bg-slate-800"
        role="progressbar"
        aria-label="Catching up"
        aria-valuemin={0}
        aria-valuemax={100}
        aria-valuenow={sized ? pct : undefined}
      >
        {sized ? (
          <div className="h-full rounded-full bg-info transition-all duration-300" style={{ width: `${pct}%` }} />
        ) : (
          <div className="h-full w-1/4 rounded-full bg-info motion-safe:animate-progress-slide" />
        )}
      </div>
    </div>
  );
}
