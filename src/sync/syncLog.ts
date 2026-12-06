// A short history of this device's syncs, kept in localStorage: when each one
// started, the steps it went through, and how it ended. Shown under "Sync
// details" in Settings, so a sync that's stuck or keeps failing on a phone can
// be seen, even after a reload. An attempt is written when it starts and at each
// step, so one cut short (the app closed or reloaded) still shows where it got to.

export const SYNC_LOG_KEY = 'copper-sync-log';
const KEEP = 20;

export type SyncOutcome = 'running' | 'done' | 'stopped' | 'retrying' | 'failed';

export interface SyncAttempt {
  /** When it started (ms since epoch). */
  at: number;
  /** What started it: timer, saved, visible, manual, retry… */
  reason: string;
  /** Each step it reached, with when it began (ms after `at`). */
  steps: { stage: string; ms: number }[];
  outcome: SyncOutcome;
  /** How long it took, once ended. */
  ms?: number;
  error?: string;
}

export function readSyncLog(): SyncAttempt[] {
  try {
    const list = JSON.parse(localStorage.getItem(SYNC_LOG_KEY) ?? '[]');
    return Array.isArray(list) ? list : [];
  } catch {
    return [];
  }
}

function save(list: SyncAttempt[]) {
  try {
    localStorage.setItem(SYNC_LOG_KEY, JSON.stringify(list.slice(0, KEEP)));
  } catch {
    // Storage full or blocked: the log is a nicety, never in the way of a sync.
  }
}

// The sync this tab is running, if any: the only "running" attempt known to be
// alive. Others are another tab's, or were cut short.
let runningHere: number | null = null;

/** Whether this tab is running this attempt right now. */
export function isRunningHere(a: SyncAttempt): boolean {
  return a.outcome === 'running' && a.at === runningHere;
}

/** Records a sync starting; the returned functions note its steps and its end. */
export function logSyncStart(reason: string, now = Date.now) {
  const attempt: SyncAttempt = { at: now(), reason, steps: [], outcome: 'running' };
  runningHere = attempt.at;
  save([attempt, ...readSyncLog()]);
  // In place: another tab may have logged a sync of its own since.
  const update = () => {
    const list = readSyncLog();
    const i = list.findIndex((a) => a.at === attempt.at && a.reason === attempt.reason);
    save(i === -1 ? [attempt, ...list] : list.map((a, j) => (j === i ? attempt : a)));
  };
  return {
    step(stage: string) {
      if (attempt.steps.at(-1)?.stage === stage) return;
      attempt.steps.push({ stage, ms: now() - attempt.at });
      update();
    },
    end(outcome: Exclude<SyncOutcome, 'running'>, error?: string) {
      attempt.outcome = outcome;
      attempt.ms = now() - attempt.at;
      if (runningHere === attempt.at) runningHere = null;
      if (error) attempt.error = error;
      update();
    },
  };
}

// Long past any sync's timeouts: one still "running" this old never finished.
const GONE_MS = 15 * 60_000;

/** Still running, or cut short (the app closed or reloaded mid-sync)? */
export function wasCutShort(a: SyncAttempt, now = Date.now()): boolean {
  return a.outcome === 'running' && a.at !== runningHere && now - a.at > GONE_MS;
}
