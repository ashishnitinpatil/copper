import { useEffect, useState } from 'react';
import { useSync } from './SyncProvider';
import { isRunningHere, readSyncLog, wasCutShort, type SyncAttempt } from './syncLog';

const REASON: Record<string, string> = {
  manual: 'You asked',
  timer: 'Regular check',
  saved: 'After a change',
  visible: 'Back in the app',
  hidden: 'Leaving the app',
  online: 'Back online',
  retry: 'Trying again',
};

const STEP: Record<string, string> = {
  download: 'download',
  prepare: 'compare',
  apply: 'merge',
  finish: 'finish',
  upload: 'upload',
};

const secs = (ms: number) => `${(ms / 1000).toFixed(ms < 10_000 ? 1 : 0)} s`;

function outcome(a: SyncAttempt): string {
  if (wasCutShort(a)) return 'Didn’t finish — the app was closed or reloaded';
  return {
    running: isRunningHere(a) ? 'Running…' : 'Not finished — cut short, or running in another tab',
    done: `Done in ${secs(a.ms ?? 0)}`,
    stopped: `Stopped after ${secs(a.ms ?? 0)}`,
    retrying: `Failed after ${secs(a.ms ?? 0)}, trying again`,
    failed: `Failed after ${secs(a.ms ?? 0)}`,
  }[a.outcome];
}

// How long each step took: until the next one began, or until the end.
function steps(a: SyncAttempt): string {
  return a.steps
    .map((s, i) => {
      const until = a.steps[i + 1]?.ms ?? a.ms;
      return `${STEP[s.stage] ?? s.stage}${until === undefined ? '…' : ` ${secs(until - s.ms)}`}`;
    })
    .join(' → ');
}

/**
 * This device's last syncs, step by step: so a sync that's slow, stuck or keeps
 * failing can be seen (and screenshotted) instead of guessed at.
 */
export function SyncDetails() {
  const { status } = useSync();
  const [open, setOpen] = useState(false);
  const [log, setLog] = useState<SyncAttempt[]>([]);
  // Fresh whenever it's opened, and as syncs start and end while it's open.
  useEffect(() => {
    if (open) setLog(readSyncLog());
  }, [open, status]);

  return (
    <details className="text-xs" onToggle={(e) => setOpen(e.currentTarget.open)}>
      <summary className="cursor-pointer list-none font-medium text-slate-400 hover:text-slate-200">Sync details</summary>
      {log.length === 0 ? (
        <p className="mt-2 text-slate-500">No syncs on this device yet.</p>
      ) : (
        <ol className="mt-2 space-y-2" aria-label="Recent syncs">
          {log.map((a) => (
            <li key={`${a.at}-${a.reason}`} className="rounded-lg border border-slate-800 px-3 py-2">
              <div className="flex flex-wrap justify-between gap-x-3 text-slate-300">
                <span>
                  {new Date(a.at).toLocaleString(undefined, { dateStyle: 'medium', timeStyle: 'medium' })} ·{' '}
                  {REASON[a.reason] ?? a.reason}
                </span>
                <span className={a.outcome === 'failed' || wasCutShort(a) ? 'text-danger' : 'text-slate-400'}>
                  {outcome(a)}
                </span>
              </div>
              {a.steps.length > 0 && <div className="mt-0.5 text-slate-500">{steps(a)}</div>}
              {a.error && <div className="mt-0.5 break-words text-slate-500">{a.error}</div>}
            </li>
          ))}
        </ol>
      )}
    </details>
  );
}
