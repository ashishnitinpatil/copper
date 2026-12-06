import { beforeEach, describe, expect, it } from 'vitest';
import { isRunningHere, logSyncStart, readSyncLog, wasCutShort } from './syncLog';

const store = new Map<string, string>();
globalThis.localStorage = {
  getItem: (k: string) => store.get(k) ?? null,
  setItem: (k: string, v: string) => void store.set(k, v),
  removeItem: (k: string) => void store.delete(k),
} as Storage;

describe('sync log', () => {
  beforeEach(() => store.clear());

  it('keeps each attempt’s steps and how it ended, newest first', () => {
    let t = 1_000;
    const first = logSyncStart('timer', () => t);
    t += 200;
    first.step('download');
    first.step('download'); // progress within a step isn't a new step
    t += 800;
    first.step('apply');
    t += 1_000;
    first.end('done');
    t += 5_000;
    logSyncStart('manual', () => t).end('failed', 'Couldn’t reach Google Drive.');

    const [last, prev] = readSyncLog();
    expect(last).toMatchObject({ reason: 'manual', outcome: 'failed', error: 'Couldn’t reach Google Drive.' });
    expect(prev).toMatchObject({ reason: 'timer', outcome: 'done', ms: 2_000 });
    expect(prev.steps).toEqual([
      { stage: 'download', ms: 200 },
      { stage: 'apply', ms: 1_000 },
    ]);
  });

  it('is written as it goes, so a sync cut short still shows where it got to', () => {
    const at = Date.now() - 60 * 60_000;
    logSyncStart('visible', () => at).step('apply');
    // The page reloaded: what runs now is a new attempt, and the old one is left behind.
    logSyncStart('timer');
    const [, cut] = readSyncLog();
    expect(cut.outcome).toBe('running');
    expect(cut.steps.map((s) => s.stage)).toEqual(['apply']);
    expect(wasCutShort(cut)).toBe(true);
    expect(wasCutShort({ ...cut, at: Date.now() })).toBe(false);
  });

  it('calls a sync running only in the tab that runs it', () => {
    // Left "running" by a tab that's gone (or another tab's).
    logSyncStart('timer', () => 1_000).step('download');
    const mine = logSyncStart('manual', () => 2_000);
    const [here, other] = readSyncLog();
    expect(isRunningHere(here)).toBe(true);
    expect(isRunningHere(other)).toBe(false);
    mine.end('done');
    expect(isRunningHere(readSyncLog()[0])).toBe(false);
  });

  it('keeps the last 20', () => {
    for (let i = 0; i < 25; i++) logSyncStart('timer', () => i).end('done');
    const log = readSyncLog();
    expect(log).toHaveLength(20);
    expect(log[0].at).toBe(24);
  });
});
