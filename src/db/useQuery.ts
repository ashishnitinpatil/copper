import { useEffect, useState, useRef } from 'react';
import { useDB } from './DBProvider';
import type { DB } from './wasm';
import { toDateString } from '@/lib/dates';
import { readKept, writeKept } from './kept';

type Loader<T> = (db: DB) => Promise<T>;

// Long enough to absorb a burst of row events, short enough to feel instant.
const UPDATE_COALESCE_MS = 50;

interface QueryOptions {
  /**
   * Tables to subscribe to. When any of these tables fire an update event,
   * the loader is re-run. If omitted, the query only runs on mount.
   */
  deps?: string[];
  /**
   * Remember the last result under this key, so coming back to a page shows it
   * straight away instead of an empty loading state. With `deps` set and the
   * book unchanged since (no write in any tab, same day), it isn't even re-read.
   * So the key must name everything else the loader reads: filters, settings,
   * rates.
   */
  cacheKey?: string;
  /**
   * 'later' for what isn't the point of the page (totals, hints, what's below
   * the list): it runs after the page's main queries.
   */
  priority?: 'first' | 'later';
  /**
   * Also keep the result on this device between visits (with `cacheKey`), so
   * the next open shows it at once, marked `stale`, until the real one is read.
   * Only this hook starts from it; other users of the key wait for a real read.
   * Small array results only: it's written to localStorage when it changes.
   */
  keep?: boolean;
}

// Kept in memory only, with the state of the book they were read from.
const lastResults = new Map<string, { data: unknown; version: string }>();

// Results kept between visits (QueryOptions.keep): what was last written for
// each key, so a result read once and shown many times is written once.
const keptSaved = new Map<string, unknown>();
function saveKept(key: string, data: unknown) {
  if (keptSaved.get(key) === data) return;
  keptSaved.set(key, data);
  writeKept(key, data);
}
// Filters and searches each get a key; the oldest go once there are this many.
const KEEP_RESULTS = 60;
function remember(key: string, data: unknown, version: string) {
  lastResults.delete(key);
  lastResults.set(key, { data, version });
  if (lastResults.size > KEEP_RESULTS) lastResults.delete(lastResults.keys().next().value!);
}

// The state of the book: cr-sqlite's version moves with every write to a synced
// table, from any tab; the count covers this tab's writes to the others; the
// day, results that depend on today. Settings (meta) don't count: no remembered
// query reads them, and a sync writes them every time, even with nothing new.
// Read once for a run of queued queries (each read is a trip to storage): a
// write from another tab meanwhile is still caught next time, as the results
// are filed under the older version.
let localWrites = 0;
const counted = new WeakSet<DB>();
let versionNow: Promise<string> | null = null;
function readVersion(db: DB): Promise<string> {
  if (!counted.has(db)) {
    counted.add(db);
    db.onUpdate((_type, _db, table) => {
      if (table === 'meta') return;
      localWrites++;
      versionNow = null;
    });
  }
  return db.execA<[number]>('SELECT crsql_db_version()').then(([[v]]) => `${v}:${localWrites}:${toDateString()}`);
}
/** For queued queries only: shared until the queue empties. */
function bookVersion(db: DB): Promise<string> {
  versionNow ??= readVersion(db);
  return versionNow;
}

/**
 * Fill a cacheKey ahead of time, so the page that uses it opens with its data
 * in place. That page still refreshes it as usual when it mounts.
 */
export function prefetchQuery<T>(db: DB, cacheKey: string, loader: Loader<T>): void {
  if (lastResults.has(cacheKey)) return;
  // Queued behind everything a page asks for: reading ahead must never hold up
  // the page on screen (on a phone, nine reads at once kept the Dashboard's
  // "At a glance" waiting for seconds).
  schedule({
    rank: PREFETCH_RANK,
    run: async () => {
      // The page itself may have read it meanwhile.
      if (lastResults.has(cacheKey)) return;
      try {
        const version = await bookVersion(db);
        const data = await loader(db);
        if (!lastResults.has(cacheKey)) remember(cacheKey, data, version);
      } catch {
        /* only the next page opens a little slower */
      }
    },
  });
}

// How many queries are loading right now, app-wide, so the shell can show that
// a page is still working rather than leave it blank (see ActivityBar).
let pending = 0;
const pendingListeners = new Set<() => void>();
function setPending(delta: number) {
  pending += delta;
  pendingListeners.forEach((l) => l());
}
export function subscribePendingQueries(listener: () => void): () => void {
  pendingListeners.add(listener);
  return () => pendingListeners.delete(listener);
}
export function pendingQueries(): number {
  return pending;
}

// Queries run one at a time, the most wanted first. The database answers one
// statement at a time anyway; queuing here means a page's main list goes before
// its totals, a first load before a refresh of data already on screen, and a
// save waits for at most one query instead of a pile of them.
// Pages rank 0–3 (see useQuery); reading ahead for other pages comes after all of them.
const PREFETCH_RANK = 4;
interface Job {
  rank: number;
  run: () => Promise<void>;
}
const queue: Job[] = [];
let busy = false;
function schedule(job: Job) {
  const at = queue.findIndex((j) => j.rank > job.rank);
  queue.splice(at === -1 ? queue.length : at, 0, job);
  void pump();
}
async function pump() {
  if (busy) return;
  const job = queue.shift();
  if (!job) {
    versionNow = null;
    return;
  }
  busy = true;
  try {
    await job.run();
  } finally {
    busy = false;
    void pump();
  }
}

interface QueryState<T> {
  data: T | null;
  loading: boolean;
  error: Error | null;
  /** `data` is what an earlier visit read (see QueryOptions.keep), not read yet this time. */
  stale?: boolean;
}

/**
 * Reactive query hook. Re-runs the loader whenever cr-sqlite emits an update
 * event for any of the listed tables. The query also re-runs whenever the
 * loader function reference changes — wrap loaders in `useCallback` if you
 * pass closures.
 */
export function useQuery<T>(loader: Loader<T>, options: QueryOptions = {}): QueryState<T> {
  const db = useDB();
  const { cacheKey, priority, keep } = options;
  const [state, setState] = useState<QueryState<T>>(() => {
    if (cacheKey && lastResults.has(cacheKey)) {
      return { data: lastResults.get(cacheKey)!.data as T, loading: true, error: null };
    }
    // Nothing read yet this visit: start from what the last one read.
    const kept = keep && cacheKey ? (readKept(cacheKey) as T | null) : null;
    return { data: kept, loading: true, error: null, stale: kept !== null };
  });
  const loaderRef = useRef(loader);
  loaderRef.current = loader;

  const depsKey = options.deps?.join(',') ?? '';

  useEffect(() => {
    let cancelled = false;
    let shown = false;
    // New filters with a remembered result: show it while it refreshes.
    if (cacheKey && lastResults.has(cacheKey)) {
      const cached = lastResults.get(cacheKey)!.data as T;
      setState((s) => (s.data === cached ? s : { ...s, data: cached, stale: false }));
      shown = true;
    }

    // A refresh already waiting its turn will read the latest data anyway.
    let waiting = false;
    const run = () => {
      if (waiting) return;
      waiting = true;
      setPending(1);
      schedule({
        rank: (priority === 'later' ? 2 : 0) + (shown ? 1 : 0),
        run: async () => {
          waiting = false;
          // Gone (page left, filters changed) before its turn: nothing to do.
          if (cancelled) return setPending(-1);
          try {
            // Read before the loader: a write landing meanwhile makes the next
            // look re-read rather than trust this result.
            const version = cacheKey ? await bookVersion(db) : '';
            const cached = cacheKey ? lastResults.get(cacheKey) : undefined;
            if (cached && cached.version === version && options.deps?.length) {
              // Read already (another page, or warmed up ahead): kept from here too.
              if (keep && cacheKey) saveKept(cacheKey, cached.data);
              // Nothing has changed since it was read: it's still the answer.
              if (!cancelled) setState({ data: cached.data as T, loading: false, error: null });
              return;
            }
            const data = await loaderRef.current(db);
            if (cancelled) return;
            if (cacheKey) remember(cacheKey, data, version);
            if (keep && cacheKey) saveKept(cacheKey, data);
            shown = true;
            setState({ data, loading: false, error: null });
          } catch (err) {
            if (cancelled) return;
            setState({
              data: null,
              loading: false,
              error: err instanceof Error ? err : new Error(String(err)),
            });
          } finally {
            setPending(-1);
          }
        },
      });
    };

    run();

    if (!options.deps || options.deps.length === 0) {
      return () => {
        cancelled = true;
      };
    }

    // cr-sqlite fires one update event per changed ROW. Coalesce a burst into a
    // single re-run: an import, restore or sync pull writes tens of thousands of
    // rows, and re-running every open query per row (on the same connection,
    // between the writer's statements) made a 12k-row import effectively hang.
    const watched = new Set(options.deps);
    let timer: ReturnType<typeof setTimeout> | null = null;
    const off = db.onUpdate((_type, _dbName, tblName) => {
      if (!watched.has(tblName) || timer) return;
      timer = setTimeout(() => {
        timer = null;
        if (!cancelled) run();
      }, UPDATE_COALESCE_MS);
    });

    return () => {
      cancelled = true;
      if (timer) clearTimeout(timer);
      off();
    };
    // Re-run when the (memoized) loader identity changes — this is how param
    // changes like Reports' month filter trigger a refetch. Callers must wrap
    // closures in useCallback (see hook doc) or this loops.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [db, depsKey, loader, cacheKey, priority, keep]);

  return state;
}
