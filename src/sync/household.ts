import type { DB } from '@/db/wasm';
import { getSetting, getSettings, setSetting, setSettings } from '@/db/queries/settings';
import {
  createBinaryFile,
  downloadBytes,
  deleteFile,
  findFilesByName,
  getFileMeta,
  updateBinaryFile,
  type DriveFile,
} from './googleDrive';
import {
  applyRemoteChanges,
  exportAllChanges,
  exportChangesSince,
  getLocalDbVersion,
  getLocalSiteIdHex,
  type ChangeRow,
} from './changesets';
import {
  BOOK_FILE_NAME,
  BOOK_MIME,
  bookRegressed,
  decodeBook,
  diffBook,
  encodeBook,
  gunzipJson,
  gzipJson,
  NewerBookError,
  overlayBook,
  type BookFile,
} from './bookFile';
import { loadBookCache, saveBookCache } from './bookCache';
import { uuid } from '@/db/uuid';
import { ensureAppFolder } from './driveFolders';
import { backupBook, type BackupReason } from './driveBackup';
import { SYNC_KEYS } from './syncKeys';

export { SYNC_KEYS };

/**
 * A first sync merging this many cells or more is marked as under way, so the
 * setup screen still holds the app if it's cut short (one entry is ~20 cells
 * with its audit row, so roughly 100 entries).
 */
export const BIG_MERGE_CELLS = 2000;

export interface SyncResult {
  /** Local cells the book was missing (0 when nothing was uploaded). */
  pushed: number;
  /** Cells merged in from the book. */
  pulled: number;
  /** Other devices that have written to the book. */
  peers: number;
  uploadedFile: string | null;
  /** Set when this sync wrote the whole book: created it, or overwrote it on join. */
  wrote?: 'created' | 'replaced';
}

// Progress of the merge phase, in cells applied. Drives the "N of M" banner
// during a big first pull.
export interface SyncProgress {
  /** Downloading the book (bytes), getting it ready (unpacking and comparing
   *  with this device; no count), merging (cells), finishing (checking what
   *  this device has that the book lacks; no count), then sending the book
   *  back up (packing it: no count; then bytes). */
  stage: 'download' | 'prepare' | 'apply' | 'finish' | 'upload';
  done: number;
  total: number;
}

export type SyncProgressFn = (progress: SyncProgress) => void;

/**
 * This Google account already has a book, found by a device that has never
 * synced with it. Joining would merge this device's own data — at the very
 * least the default categories every new device starts with — into it, so the
 * person chooses: start fresh from the book, or merge.
 */
export class BookFoundError extends Error {
  constructor(public bookId: string) {
    super(
      'This Google account already has a shared book. Sync is paused until you choose what to ' +
        'do with this device’s data: start fresh from the book, or merge it in.',
    );
    this.name = 'BookFoundError';
  }
}

// The shared book was overwritten by another device (someone joined it with
// "Replace the shared book") since this device last synced. Merging now would
// bring every replaced row back as a duplicate, so sync stops until this device
// Starts fresh from the book.
/**
 * Another device kept saving the book while this one tried to: uploading anyway
 * would write over their changes, so this sync gives up and tries again later.
 */
export class BookBusyError extends Error {
  constructor() {
    super('Another device kept saving the shared book at the same time. Copper will try again shortly.');
    this.name = 'BookBusyError';
  }
}

export class BookReplacedError extends Error {
  constructor() {
    super(
      'The shared book was replaced from another device. Sync is paused here so your old copy ' +
        'doesn’t bring duplicates back. Load the shared book again to keep syncing — changes made ' +
        'on this device since its last sync will be lost.',
    );
    this.name = 'BookReplacedError';
  }
}

// How many times to re-merge when the book changed on Drive while we were
// merging it. Each loser of a write race self-heals on its next sync anyway (its
// cells are still local, so it sees itself ahead and re-uploads) — this just
// avoids overwriting a partner's write we already know about.
const MAX_MERGE_ATTEMPTS = 3;

async function readBook(
  token: string,
  fileId: string,
  onProgress?: SyncProgressFn,
  signal?: AbortSignal,
): Promise<{ book: BookFile; bytes: Uint8Array }> {
  // Said before the first byte, so a download that never starts shows as one.
  onProgress?.({ stage: 'download', done: 0, total: 0 });
  const bytes = await downloadBytes(
    token,
    fileId,
    onProgress && ((done, total) => onProgress({ stage: 'download', done, total })),
    signal,
  );
  onProgress?.({ stage: 'prepare', done: 0, total: 0 });
  return { book: await gunzipJson<BookFile>(bytes), bytes };
}

/** Reports the book going up, in bytes. */
const uploading = (onProgress?: SyncProgressFn) =>
  onProgress && ((done: number, total: number) => onProgress({ stage: 'upload', done, total }));

async function encodeCells(db: DB, cells: ChangeRow[], siteHex: string): Promise<Uint8Array> {
  const generation = (await getSetting(db, SYNC_KEYS.BOOK_GENERATION)) || undefined;
  return gzipJson(await encodeBook(cells, siteHex, generation));
}

// Reads every cell out of the local database: seconds on a large book, with
// the database held throughout. Only for when this device's copy of the book
// can't be trusted (see trustedCopy).
async function encodeLocalBook(db: DB, siteHex: string): Promise<Uint8Array> {
  return encodeCells(db, await exportAllChanges(db), siteHex);
}

// How long a device goes on syncing from its copy of the book before checking
// that the copy still adds up to what's really on the device — a backstop,
// should it ever drift. The check counts cells; only a mismatch costs the full
// compare of the whole database with the book.
const FULL_CHECK_EVERY_MS = 7 * 24 * 60 * 60 * 1000;

interface TrustedCopy {
  cells: ChangeRow[];
  checkedAt: number;
}

/**
 * This device's copy of the last book it merged or wrote (bookCache.ts), when
 * it still describes this device exactly: local state = the copy + what changed
 * here since the last sync. Any doubt — no copy, a reset, a restore, another
 * book or version, an interrupted write, a weekly check that doesn't add up —
 * returns null, and the sync reads the whole database instead.
 */
// The last copy, already unpacked: saves unzipping and decoding it again on the
// next sync (a quarter of a second on a big book, more on a phone).
let unpacked: { key: string; cells: ChangeRow[] } | null = null;
const copyKey = (c: { site: string; bookId: string; version: string; dbVersion: number; generation: string }) =>
  [c.site, c.bookId, c.version, c.dbVersion, c.generation].join('|');

async function trustedCopy(db: DB, bookId: string, siteHex: string): Promise<TrustedCopy | null> {
  const copy = await loadBookCache();
  if (!copy) return null;
  const {
    [SYNC_KEYS.BOOK_VERSION]: version,
    [SYNC_KEYS.SYNCED_DB_VERSION]: synced,
    [SYNC_KEYS.BOOK_GENERATION]: generation,
  } = await getSettings(db, [SYNC_KEYS.BOOK_VERSION, SYNC_KEYS.SYNCED_DB_VERSION, SYNC_KEYS.BOOK_GENERATION]);
  const matches =
    copy.site === siteHex &&
    copy.bookId === bookId &&
    !!version &&
    copy.version === version &&
    String(copy.dbVersion) === synced &&
    copy.generation === (generation ?? '');
  if (!matches) return null;
  let cells: ChangeRow[];
  if (unpacked?.key === copyKey(copy)) {
    cells = unpacked.cells;
  } else {
    try {
      cells = await decodeBook(await gunzipJson<BookFile>(copy.bytes));
    } catch {
      return null;
    }
  }
  if (Date.now() - copy.checkedAt < FULL_CHECK_EVERY_MS) return { cells, checkedAt: copy.checkedAt };
  const here = await overlayBook(cells, await exportChangesSince(db, Number(synced)));
  if (here.length !== (await countCells(db))) return null;
  return { cells, checkedAt: Date.now() };
}

async function clockTables(db: DB): Promise<string[]> {
  const rows = await db.execO<{ name: string }>(
    "SELECT name FROM sqlite_master WHERE type = 'table' AND name LIKE '%\\_\\_crsql\\_clock' ESCAPE '\\'",
  );
  return rows.map((r) => r.name);
}

/**
 * How many cells this device holds: one clock row each, counted straight from
 * cr-sqlite's clock tables. Counting crsql_changes gives the same number but
 * builds every row to count it — on a big book that took 5 s on a desktop and
 * minutes on a phone, silently, before a sync after a week away even started
 * downloading. This takes a tenth of a second.
 */
async function countCells(db: DB): Promise<number> {
  const tables = await clockTables(db);
  if (tables.length === 0) return 0;
  const sum = tables.map((name) => `(SELECT count(*) FROM "${name}")`).join(' + ');
  const rows = await db.execO<{ n: number }>(`SELECT ${sum} AS n`);
  return Number(rows[0]?.n ?? -1);
}

// Start a new book generation — on creating the book, or overwriting it.
async function newGeneration(db: DB): Promise<void> {
  await setSetting(db, SYNC_KEYS.BOOK_GENERATION, uuid());
}

export { NewerBookError };

// A newer Copper on another device may have added a table or column this
// version doesn't have yet. Applying those cells fails deep in SQLite with a
// bare "SQL logic error", so check first and say what's actually wrong. cid
// '-1' is cr-sqlite's row-existence marker, not a column.
async function assertKnownColumns(db: DB, rows: ChangeRow[]): Promise<void> {
  const byTable = new Map<string, Set<string>>();
  for (const r of rows) {
    const cids = byTable.get(r.table) ?? new Set<string>();
    // A deleted row arrives as a '-1' marker with no columns — but its table
    // must still exist here, or the apply fails on a table this version lacks.
    if (r.cid !== '-1') cids.add(r.cid);
    byTable.set(r.table, cids);
  }
  for (const [table, cids] of byTable) {
    const cols = await db.execO<{ name: string }>('SELECT name FROM pragma_table_info(?)', [table]);
    if (cols.length === 0) throw new NewerBookError();
    const known = new Set(cols.map((c) => c.name));
    for (const cid of cids) if (!known.has(cid)) throw new NewerBookError();
  }
}

// Edits made on this device since `dbVersion` (merged-in cells keep their
// origin device's site id; this device's own are site 0 in the clock tables).
// Counted from cr-sqlite's clock tables through their db_version index, like
// countCells: counting crsql_changes builds every cell to count it, which after
// a big merge held the database (and every save) for seconds on a phone.
async function countOwnChangesSince(db: DB, dbVersion: number): Promise<number> {
  const tables = await clockTables(db);
  if (tables.length === 0) return 0;
  const sum = tables.map((name) => `(SELECT count(*) FROM "${name}" WHERE db_version > ? AND site_id = 0)`).join(' + ');
  const rows = await db.execO<{ n: number }>(`SELECT ${sum} AS n`, tables.map(() => dbVersion));
  return Number(rows[0]?.n ?? 0);
}

// ── sync ────────────────────────────────────────────────────────────────────

// The book a device that doesn't know its book yet (a new or reset device)
// should use. A book this account joined — shared by someone else — beats its
// own: joining was a deliberate choice, and an account that joined may still
// have its own pre-join book lying around. Otherwise the oldest of its own, so
// devices that raced to create one all settle on the same book.
export async function findBook(token: string): Promise<DriveFile | null> {
  const books = await findFilesByName(token, BOOK_FILE_NAME);
  return books.find((f) => !f.owners?.some((o) => o.me)) ?? books[0] ?? null;
}

// Resolve the book this device syncs with. Returns null when this account has
// none yet, and the caller creates it. Finding one it hasn't synced with pauses
// for the person's choice (BookFoundError) rather than merging into it.
async function resolveBook(token: string, cached: string | null): Promise<string | null> {
  if (cached) return cached;
  const existing = await findBook(token);
  if (existing) throw new BookFoundError(existing.id);
  return null;
}

// `dbVersion` is the local version the book now holds, read before the export
// (or merge) began — not after, or an edit made while the book uploaded would
// count as synced and never reach it. `book` is that book's file, kept as this
// device's copy (see trustedCopy). The copy is saved first: if the page dies
// before the settings below are written, its stamps don't match them and the
// next sync simply doesn't trust it.
async function recordSynced(
  db: DB,
  file: { version?: string; md5Checksum?: string },
  dbVersion: number,
  book: { bookId: string; siteHex: string; bytes: Uint8Array; checkedAt: number; cells?: ChangeRow[] },
): Promise<void> {
  const version = file.version;
  const copy = {
    site: book.siteHex,
    bookId: book.bookId,
    version: version ?? '',
    dbVersion,
    generation: (await getSetting(db, SYNC_KEYS.BOOK_GENERATION)) ?? '',
    checkedAt: book.checkedAt,
    bytes: book.bytes,
  };
  unpacked = null;
  await saveBookCache(copy);
  if (book.cells) unpacked = { key: copyKey(copy), cells: book.cells };
  await setSettings(db, {
    [SYNC_KEYS.BOOK_VERSION]: version ?? '',
    [SYNC_KEYS.BOOK_MD5]: file.md5Checksum ?? '',
    [SYNC_KEYS.SYNCED_DB_VERSION]: String(dbVersion),
    [SYNC_KEYS.LAST_SYNC_AT]: new Date().toISOString(),
    [SYNC_KEYS.MERGE_PENDING]: '',
  });
}

// The book on Drive got a new version but not new content: stamp this device's
// copy with it too, so the copy stays trusted (see trustedCopy).
async function adoptVersion(db: DB, from: string, to: string): Promise<void> {
  const copy = await loadBookCache();
  if (copy && copy.version === from) {
    const key = copyKey(copy);
    const moved = { ...copy, version: to };
    await saveBookCache(moved);
    if (unpacked?.key === key) unpacked = { key: copyKey(moved), cells: unpacked.cells };
  }
  await setSetting(db, SYNC_KEYS.BOOK_VERSION, to);
}

// Other devices in the book, as lower-case hex site ids. Read from the synced
// `devices` table, where every device registers itself on each boot — not from
// whose cells are in the book, which drops a device once all its cells are
// overwritten or deleted (after a restore on another device, say).
async function otherDeviceIds(db: DB, siteHex: string): Promise<string[]> {
  const rows = await db.execO<{ site_id: string }>("SELECT site_id FROM devices WHERE retired_at = ''");
  const self = siteHex.toLowerCase();
  return rows.map((r) => r.site_id.toLowerCase()).filter((s) => s !== self);
}

async function peerCount(db: DB, siteHex: string): Promise<number> {
  return (await otherDeviceIds(db, siteHex)).length;
}

export async function syncNow(
  db: DB,
  getAccessToken: () => Promise<string | null>,
  onProgress?: SyncProgressFn,
  // Stop syncing: checked between steps and merge batches. Stopping anywhere is
  // safe — merged batches are kept, and the book's version is only recorded at
  // the end, so the next sync picks up where this one stopped.
  signal?: AbortSignal,
): Promise<SyncResult> {
  const token = await getAccessToken();
  if (!token) throw new Error('Sign in with Google and try again.');
  const siteHex = await getLocalSiteIdHex(db);
  // One read for the settings this sync starts from (each read is a trip to storage).
  const start = await getSettings(db, [
    SYNC_KEYS.BOOK_FILE_ID,
    SYNC_KEYS.PENDING_SAFETY_BACKUP,
    SYNC_KEYS.PENDING_OVERWRITE,
  ]);

  let bookId = await resolveBook(token, start[SYNC_KEYS.BOOK_FILE_ID]);
  let pulled = 0;

  // First device of this account: publish the local book.
  if (!bookId) {
    await newGeneration(db);
    const folderId = await ensureAppFolder(db, token);
    onProgress?.({ stage: 'upload', done: 0, total: 0 });
    const dbv = await getLocalDbVersion(db);
    const body = await encodeLocalBook(db, siteHex);
    const file = await createBinaryFile(token, folderId, BOOK_FILE_NAME, BOOK_MIME, body, uploading(onProgress));
    await setSettings(db, { [SYNC_KEYS.PENDING_OVERWRITE]: '', [SYNC_KEYS.PENDING_SAFETY_BACKUP]: '' });
    start[SYNC_KEYS.PENDING_OVERWRITE] = start[SYNC_KEYS.PENDING_SAFETY_BACKUP] = null;
    // Another device of this account may have created one at the same moment.
    // Everyone keeps the oldest; the others delete theirs and merge into it.
    const winner = await findBook(token);
    if (!winner || winner.id === file.id) {
      await setSetting(db, SYNC_KEYS.BOOK_FILE_ID, file.id);
      await recordSynced(db, file, dbv, { bookId: file.id, siteHex, bytes: body, checkedAt: Date.now() });
      return { pushed: 1, pulled, peers: 0, uploadedFile: BOOK_FILE_NAME, wrote: 'created' };
    }
    await deleteFile(token, file.id);
    bookId = winner.id;
    await setSetting(db, SYNC_KEYS.BOOK_FILE_ID, bookId);
    await setSetting(db, SYNC_KEYS.BOOK_GENERATION, '');
    await setSetting(db, SYNC_KEYS.BOOK_VERSION, '');
  }

  // A major change is about to reach the shared book: snapshot it first, so the
  // change can be undone by restoring that copy.
  const safetyReason = start[SYNC_KEYS.PENDING_SAFETY_BACKUP] as BackupReason | null;
  if (safetyReason) {
    await backupBook(db, token, bookId, safetyReason);
    await setSetting(db, SYNC_KEYS.PENDING_SAFETY_BACKUP, '');
  }

  // "Overwrite the shared book" on join: replace the book with this device's
  // state (the safety backup above kept the old one). A new generation makes
  // every other device pause and Start fresh rather than merge the replaced
  // rows back in as duplicates.
  if (start[SYNC_KEYS.PENDING_OVERWRITE]) {
    await newGeneration(db);
    onProgress?.({ stage: 'upload', done: 0, total: 0 });
    const dbv = await getLocalDbVersion(db);
    const body = await encodeLocalBook(db, siteHex);
    const file = await updateBinaryFile(token, bookId, BOOK_MIME, body, uploading(onProgress));
    await setSetting(db, SYNC_KEYS.PENDING_OVERWRITE, '');
    await recordSynced(db, file, dbv, { bookId, siteHex, bytes: body, checkedAt: Date.now() });
    return { pushed: 1, pulled, peers: 0, uploadedFile: BOOK_FILE_NAME, wrote: 'replaced' };
  }

  let pushed = 0;
  const book = bookId;
  // Loaded on first need; a retry below reuses it (the settings it's checked
  // against don't change until the sync is recorded).
  let copy: TrustedCopy | null | undefined;
  const getCopy = async () => (copy === undefined ? (copy = await trustedCopy(db, book, siteHex)) : copy);
  for (let attempt = 1; ; attempt++) {
    signal?.throwIfAborted();
    const meta = await getFileMeta(token, bookId);
    const now = await getSettings(db, [
      SYNC_KEYS.BOOK_VERSION,
      SYNC_KEYS.BOOK_MD5,
      SYNC_KEYS.SYNCED_DB_VERSION,
      SYNC_KEYS.MERGE_PENDING,
    ]);
    let remoteChanged = meta.version !== now[SYNC_KEYS.BOOK_VERSION];
    // Drive raises the version for more than new content. The same bytes as the
    // book this device last merged or wrote: nothing new, so no download.
    if (remoteChanged && meta.md5Checksum && meta.md5Checksum === now[SYNC_KEYS.BOOK_MD5]) {
      await adoptVersion(db, now[SYNC_KEYS.BOOK_VERSION] ?? '', meta.version ?? '');
      remoteChanged = false;
    }
    const syncedDbv = Number(now[SYNC_KEYS.SYNCED_DB_VERSION] ?? -1);
    const localChanged = (await getLocalDbVersion(db)) !== syncedDbv;

    // The common case: nothing changed anywhere — one metadata request, done.
    if (!remoteChanged && !localChanged) {
      // Never leave the setup screen up over a book that's up to date.
      if (now[SYNC_KEYS.MERGE_PENDING]) await setSetting(db, SYNC_KEYS.MERGE_PENDING, '');
      break;
    }

    let needsUpload = localChanged;
    let mergedDbv = 0;
    // Only bringing changes in is shown: sending this device's own (already
    // saved here) goes up quietly.
    if (remoteChanged) onProgress?.({ stage: 'prepare', done: 0, total: 0 });
    const known = await getCopy();
    // The book an upload builds on, plus what changed here since `baseSince`.
    // Without a copy, the upload reads the whole local database instead.
    let base: ChangeRow[] | null = known?.cells ?? null;
    let baseSince = syncedDbv;
    let pulledBytes: Uint8Array | null = null;
    let pulledCells: ChangeRow[] = [];
    if (remoteChanged) {
      const { book: remote, bytes } = await readBook(token, bookId, onProgress, signal);
      const mine = await getSetting(db, SYNC_KEYS.BOOK_GENERATION);
      // A book from before generations has none; neither has a device that never
      // got one. Both read as '' so they match.
      if ((remote.generation ?? '') !== (mine ?? '')) {
        // Synced with this book before, under another generation (or none: a
        // device from before books had one): it's been overwritten since, and
        // merging would bring the replaced rows back.
        if (mine || (await getSetting(db, SYNC_KEYS.LAST_SYNC_AT))) throw new BookReplacedError();
        // First sync with this book (a join): adopt its generation.
        if (remote.generation) await setSetting(db, SYNC_KEYS.BOOK_GENERATION, remote.generation);
      }
      const remoteCells = await decodeBook(remote);
      signal?.throwIfAborted();
      // A book that lost cells this device had (a write race) needs everything
      // here compared with it, to see them and put them back. With a copy that's
      // the copy plus what changed here since; only without one is the whole
      // database read (slow: seconds on a big book, the database held).
      const full = !known || (await bookRegressed(known.cells, remoteCells));
      // Where "changes here since" starts for the rest of this sync. Read before
      // this device's cells are: an entry saved while they're read and compared
      // (seconds on a big book) must count as a change after it, or it's marked
      // synced without ever being sent.
      const beforeApply = await getLocalDbVersion(db);
      const localCells = !full
        ? null
        : known
          ? await overlayBook(known.cells, await exportChangesSince(db, syncedDbv))
          : await exportAllChanges(db);
      // From the copy: everything here is the copy plus local changes, so only
      // what changed in the book since the copy needs merging.
      const diff = localCells
        ? await diffBook(localCells, remoteCells)
        : { toApply: (await diffBook(known!.cells, remoteCells)).toApply, localAhead: 0 };
      await assertKnownColumns(db, diff.toApply);
      signal?.throwIfAborted();
      const left = diff.toApply.length;
      // Only a first sync holds the app (see SyncSetupScreen); a device that's
      // just behind catches up in the background, still usable.
      const firstSync = !(await getSetting(db, SYNC_KEYS.LAST_SYNC_AT));
      // A merge cut short keeps its full size, so picking it up again carries on
      // from where the bar stopped instead of starting again at 0%.
      const started = Number(await getSetting(db, SYNC_KEYS.MERGE_PENDING)) || 0;
      const total = Math.max(started, left);
      const already = total - left;
      onProgress?.({ stage: 'apply', done: already, total });
      if (firstSync && total >= BIG_MERGE_CELLS && !started) {
        await setSetting(db, SYNC_KEYS.MERGE_PENDING, String(total));
      }
      pulled += await applyRemoteChanges(
        db,
        diff.toApply,
        (done) => onProgress?.({ stage: 'apply', done: already + done, total }),
        { bulk: firstSync, signal },
      );
      onProgress?.({ stage: 'finish', done: 0, total: 0 });
      // Cleared whatever this merge's size: one resumed after being cut short
      // can be under the threshold.
      await setSetting(db, SYNC_KEYS.MERGE_PENDING, '');
      // Before the merge, a local cell that's about to lose to a newer remote
      // value also looks "different". Re-compare after cr-sqlite has merged, so
      // only cells that are genuinely ahead (local-only, or won the merge)
      // trigger an upload — a pure pull must not re-upload the whole book.
      // From the copy, only this device's own edits can be ahead of the book:
      // everything else here came from the book.
      base = remoteCells;
      if (localCells) {
        // What was here, with what the merge changed laid over it: this device
        // now, without reading the whole database a second time.
        baseSince = beforeApply;
        if (diff.localAhead > 0) {
          base = await overlayBook(localCells, await exportChangesSince(db, beforeApply));
          pushed = (await diffBook(base, remoteCells)).localAhead;
        }
      } else {
        pushed = await countOwnChangesSince(db, syncedDbv);
      }
      // Anything added here while the merge ran is ahead of the book too.
      mergedDbv = await getLocalDbVersion(db);
      pushed = Math.max(pushed, await countOwnChangesSince(db, beforeApply));
      needsUpload = pushed > 0;
      pulledBytes = bytes;
      pulledCells = remoteCells;
    } else {
      // Counted from the clock tables: the upload below reads the changes anyway.
      pushed = await countOwnChangesSince(db, syncedDbv);
    }
    const checkedAt = known ? known.checkedAt : Date.now();

    if (!needsUpload) {
      // Only a pull gets here (a local change always uploads).
      await recordSynced(db, meta, mergedDbv, { bookId, siteHex, bytes: pulledBytes!, checkedAt, cells: pulledCells });
      break;
    }
    signal?.throwIfAborted();
    onProgress?.({ stage: 'upload', done: 0, total: 0 });
    const dbv = await getLocalDbVersion(db);
    const cells = base ? await overlayBook(base, await exportChangesSince(db, baseSince)) : await exportAllChanges(db);
    const body = await encodeCells(db, cells, siteHex);
    // Someone wrote while we merged (or encoded): merge their write too before
    // uploading. Checked after encoding, which takes seconds on a big book.
    const latest = await getFileMeta(token, bookId);
    if (latest.version !== meta.version) {
      if (attempt < MAX_MERGE_ATTEMPTS) continue;
      throw new BookBusyError();
    }
    const file = await updateBinaryFile(token, bookId, BOOK_MIME, body, uploading(onProgress));
    await recordSynced(db, file, dbv, { bookId, siteHex, bytes: body, checkedAt, cells });
    return { pushed, pulled, peers: await peerCount(db, siteHex), uploadedFile: BOOK_FILE_NAME };
  }
  await setSetting(db, SYNC_KEYS.LAST_SYNC_AT, new Date().toISOString());
  return { pushed: 0, pulled, peers: await peerCount(db, siteHex), uploadedFile: null };
}

// ── status & joining ────────────────────────────────────────────────────────

export interface SyncStatusInfo {
  lastSyncAt: string | null;
  bookId: string | null;
  appFolderId: string | null;
  /** A big merge was cut short; this device's book is only partly merged. */
  mergePending: boolean;
}

/** True when this device holds changes the shared book doesn't have yet. */
export async function hasUnsyncedChanges(db: DB): Promise<boolean> {
  const s = await getSettings(db, [SYNC_KEYS.BOOK_FILE_ID, SYNC_KEYS.SYNCED_DB_VERSION]);
  if (!s[SYNC_KEYS.BOOK_FILE_ID]) return false;
  return (await getLocalDbVersion(db)) !== Number(s[SYNC_KEYS.SYNCED_DB_VERSION] ?? -1);
}

export async function getSyncStatus(db: DB): Promise<SyncStatusInfo> {
  const {
    [SYNC_KEYS.LAST_SYNC_AT]: lastSyncAt,
    [SYNC_KEYS.BOOK_FILE_ID]: bookId,
    [SYNC_KEYS.APP_FOLDER_ID]: appFolderId,
    [SYNC_KEYS.MERGE_PENDING]: mergePending,
  } = await getSettings(db, [SYNC_KEYS.LAST_SYNC_AT, SYNC_KEYS.BOOK_FILE_ID, SYNC_KEYS.APP_FOLDER_ID, SYNC_KEYS.MERGE_PENDING]);
  return { lastSyncAt, bookId: bookId || null, appFolderId: appFolderId || null, mergePending: !!mergePending };
}

export interface KnownPeer {
  siteIdHex: string;
}

/** Other devices in the shared book. */
export async function listKnownPeers(db: DB): Promise<KnownPeer[]> {
  const self = await getLocalSiteIdHex(db).catch(() => '');
  return (await otherDeviceIds(db, self)).map((siteIdHex) => ({ siteIdHex }));
}

export async function resetSyncState(db: DB): Promise<void> {
  await db.exec(`DELETE FROM meta WHERE key LIKE 'sync.%'`);
}

export type JoinMode = 'merge' | 'replace';

// Point this device at a shared book (one a partner shared and this device
// picked). Re-baselines sync state, then queues a safety backup of the book so
// the merge or overwrite can be undone. "Start fresh" goes through joinFresh.
export async function joinSharedBook(db: DB, bookId: string, mode: JoinMode): Promise<void> {
  await resetSyncState(db);
  await setSetting(db, SYNC_KEYS.BOOK_FILE_ID, bookId);
  await setSetting(
    db,
    SYNC_KEYS.PENDING_SAFETY_BACKUP,
    mode === 'merge' ? 'before merge' : 'before overwrite',
  );
  if (mode === 'replace') await setSetting(db, SYNC_KEYS.PENDING_OVERWRITE, '1');
}

async function isConnected(db: DB): Promise<boolean> {
  return !!(await getSetting(db, SYNC_KEYS.BOOK_FILE_ID));
}

// After a restore or import while connected: back the book up before the change
// reaches it. The change itself merges normally — a restore deletes the old rows
// (CRDT tombstones) and inserts the restored ones, so partners converge on the
// restored book without duplicates and keep any edits they hadn't synced yet.
export async function markSafetyBackup(db: DB, reason: BackupReason): Promise<void> {
  if (await isConnected(db)) await setSetting(db, SYNC_KEYS.PENDING_SAFETY_BACKUP, reason);
}

export interface BookPeek {
  name: string;
  owner: string | null;
  /** The signed-in account owns it (its own book, not a partner's). */
  ownedByMe: boolean;
  /** The signed-in account may share it with someone else. */
  canShare: boolean;
  modifiedTime: string | null;
  sizeBytes: number | null;
}

// Read-only look at a picked book for the join confirm screen: whose it is and
// when it last changed, so the person can confirm they picked the right one.
export async function peekBook(token: string, bookId: string): Promise<BookPeek> {
  const meta = await getFileMeta(token, bookId);
  const o = meta.owners?.[0];
  return {
    name: meta.name,
    owner: o ? (o.emailAddress ?? o.displayName ?? null) : null,
    ownedByMe: !!o?.me,
    canShare: meta.capabilities?.canShare ?? !!o?.me,
    modifiedTime: meta.modifiedTime ?? null,
    sizeBytes: meta.size ? Number(meta.size) : null,
  };
}
