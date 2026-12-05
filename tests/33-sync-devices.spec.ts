import { test, expect, type Page } from '@playwright/test';
import { appSql, resetAndLoad } from './helpers';
import { FakeDrive, signInFake } from './fakeDrive';

// Two devices sharing one (fake) Google Drive: what happens to the book between
// them, end to end, with the app's own sync. See fakeDrive.ts.

const BASE = 'http://localhost:2929';

const ready = (page: Page) => page.waitForFunction(() => !!(window as { __copperDb?: unknown }).__copperDb);

const lastSync = async (page: Page) =>
  ((await appSql(page, "SELECT value FROM meta WHERE key = 'sync.last_sync_at'"))[0]?.[0] as string | undefined) ?? '';

/** Waits for a sync to finish after `before` (the last one's time, or ''). */
async function synced(page: Page, before: string, timeout = 30_000) {
  await expect.poll(() => lastSync(page), { timeout }).not.toBe(before);
}

async function addEntry(page: Page, id: string, note: string, on: string) {
  const [[cash]] = (await appSql(page, "SELECT id FROM accounts WHERE name = 'Cash'")) as string[][];
  await appSql(
    page,
    "INSERT INTO transactions (id, account_id, amount_minor, kind, occurred_on, note, created_at) VALUES (?, ?, -12300, 'expense', ?, ?, ?)",
    [id, cash, on, note, on],
  );
}

const notes = async (page: Page) =>
  ((await appSql(page, "SELECT note FROM transactions WHERE note LIKE 'From %' ORDER BY note")) as string[][]).map(
    ([n]) => n,
  );

test('a device away for days catches up with its partner, and sends what it added meanwhile', async ({ page, browser }) => {
  test.setTimeout(120_000);
  const drive = new FakeDrive();
  await page.clock.setFixedTime(new Date('2026-11-19T09:00:00'));

  // Device A starts the book.
  await drive.install(page.context());
  await resetAndLoad(page, '/dashboard');
  await addEntry(page, 'a1', 'From A, before', '2026-11-18');
  await signInFake(page);
  await page.reload();
  await ready(page);
  await synced(page, '');
  expect(drive.book(), 'A created the shared book').toBeTruthy();

  // Device B joins it (as an invite link does), and gets A's entry.
  const ctxB = await browser.newContext({ baseURL: BASE });
  await drive.install(ctxB);
  const b = await ctxB.newPage();
  await b.clock.setFixedTime(new Date('2026-11-19T10:00:00'));
  await b.goto('/privacy');
  await signInFake(b);
  await b.evaluate((id) => localStorage.setItem('et-join-book-id', id), drive.book()!.id);
  await b.goto('/dashboard');
  await ready(b);
  await synced(b, '');
  await expect.poll(() => notes(b)).toEqual(['From A, before']);
  const bSynced = await lastSync(b);

  // B goes quiet for twelve days (past the weekly check of its copy of the
  // book), adding an entry offline. A carries on and syncs.
  await b.close();
  const aBefore = await lastSync(page);
  await page.clock.setFixedTime(new Date('2026-11-30T09:00:00'));
  await addEntry(page, 'a2', 'From A, while B was away', '2026-11-29');
  await page.reload();
  await ready(page);
  await synced(page, aBefore);

  // B comes back: it takes A's entry, and A then gets B's.
  const b2 = await ctxB.newPage();
  await b2.clock.setFixedTime(new Date('2026-12-01T11:00:00'));
  await b2.route(/googleapis/, (r) => r.abort()); // offline while adding
  await b2.goto('/dashboard');
  await ready(b2);
  await addEntry(b2, 'b1', 'From B, offline', '2026-11-25');
  await b2.unroute(/googleapis/);
  // Away twelve days: it says it's catching up, and that it takes longer.
  drive.downloadDelayMs = 1500;
  await b2.reload();
  await ready(b2);
  const notice = b2.getByRole('status').filter({ hasText: 'Catching up on 12 days of changes' });
  await expect(notice).toBeVisible();
  await expect(notice).toContainText('takes longer than usual');
  await expect(notice.getByRole('progressbar', { name: 'Catching up' })).toBeVisible();
  await synced(b2, bSynced);
  drive.downloadDelayMs = 0;
  await expect(notice).toHaveCount(0);
  await expect.poll(() => notes(b2)).toEqual(['From A, before', 'From A, while B was away', 'From B, offline']);
  // After merging A's cells, B tells its own edits apart from them through
  // the clock tables (site 0), as crsql_changes does: else every sync re-uploads.
  const clocks = (await appSql(b2, "SELECT name FROM sqlite_master WHERE type = 'table' AND name LIKE '%\\_\\_crsql\\_clock' ESCAPE '\\'")).map(
    ([n]) => n as string,
  );
  const [[ownFromClocks]] = await appSql(b2, `SELECT ${clocks.map((t) => `(SELECT count(*) FROM "${t}" WHERE db_version > 0 AND site_id = 0)`).join(' + ')}`);
  const [[ownFromChanges]] = await appSql(b2, 'SELECT count(*) FROM crsql_changes WHERE db_version > 0 AND site_id = crsql_site_id()');
  const [[all]] = await appSql(b2, 'SELECT count(*) FROM crsql_changes');
  expect(ownFromClocks).toBe(ownFromChanges);
  expect(Number(ownFromClocks)).toBeGreaterThan(0);
  expect(Number(ownFromClocks)).toBeLessThan(Number(all));

  const aAfter = await lastSync(page);
  await page.clock.setFixedTime(new Date('2026-12-01T12:00:00'));
  await page.reload();
  await ready(page);
  await synced(page, aAfter);
  await expect.poll(() => notes(page)).toEqual(['From A, before', 'From A, while B was away', 'From B, offline']);
  // Each entry once on both: no duplicates from merging back and forth.
  const count = 'SELECT count(*) FROM transactions';
  expect((await appSql(page, count))[0][0]).toBe((await appSql(b2, count))[0][0]);
  await ctxB.close();
});

// The weekly check of a device's copy of the book counts its cells from
// cr-sqlite's clock tables (fast) rather than crsql_changes (slow): the two
// must agree, or every device back after a week falls back to the slow read.
test('cells counted from the clock tables match crsql_changes', async ({ page }) => {
  await resetAndLoad(page, '/dashboard');
  await addEntry(page, 'e1', 'From A, kept', '2026-11-18');
  await addEntry(page, 'e2', 'From A, edited', '2026-11-18');
  await addEntry(page, 'e3', 'From A, deleted', '2026-11-18');
  await appSql(page, "UPDATE transactions SET note = 'From A, edited twice', amount_minor = -1 WHERE id = 'e2'");
  await appSql(page, "DELETE FROM transactions WHERE id = 'e3'");
  const clocks = (await appSql(page, "SELECT name FROM sqlite_master WHERE type = 'table' AND name LIKE '%\\_\\_crsql\\_clock' ESCAPE '\\'")).map(
    ([n]) => n as string,
  );
  expect(clocks.length).toBeGreaterThan(5);
  const [[fromClocks]] = await appSql(page, `SELECT ${clocks.map((t) => `(SELECT count(*) FROM "${t}")`).join(' + ')}`);
  const [[fromChanges]] = await appSql(page, 'SELECT count(*) FROM crsql_changes');
  expect(fromClocks).toBe(fromChanges);
});

test('a request Drive never answers doesn’t hold sync on "Syncing": it gives up and tries again', async ({ page }) => {
  // Real time: the request is given up after 30 s, and tried again 15 s later.
  test.setTimeout(120_000);
  const drive = new FakeDrive();
  await drive.install(page.context());
  await resetAndLoad(page, '/dashboard');
  await signInFake(page);
  await page.reload();
  await ready(page);
  await synced(page, '');

  // Drive stops answering, and there's something new here to send.
  drive.stalled.add('meta');
  const metaCalls = () => drive.calls.filter((c) => c === 'meta').length;
  const asked = metaCalls();
  const before = await lastSync(page);
  await addEntry(page, 'x1', 'From A, while Drive stalled', '2026-11-19');
  await page.goto('/settings');
  await ready(page);
  await expect.poll(metaCalls, { message: 'a sync asked Drive' }).toBeGreaterThan(asked);
  await expect(page.getByRole('status').filter({ hasText: 'Syncing' })).toBeVisible();

  // Drive answers again; the stalled request is given up and the retry goes through.
  drive.stalled.clear();
  await synced(page, before, 70_000);
  await expect(page.getByRole('status').filter({ hasText: 'Syncing' })).toHaveCount(0);
  expect(drive.book()!.version, 'the entry reached Drive').toBeGreaterThan(1);
});

test('when Drive stays out of reach, every page says so, and Try now syncs once it’s back', async ({ page }) => {
  // Real time: three quiet retries, 15 s apart, before it says anything.
  test.setTimeout(150_000);
  const drive = new FakeDrive();
  await drive.install(page.context());
  await resetAndLoad(page, '/dashboard');
  await signInFake(page);
  await page.reload();
  await ready(page);
  await synced(page, '');

  drive.offline = true;
  const before = await lastSync(page);
  await addEntry(page, 'x1', 'From A, offline', '2026-11-19');
  await page.goto('/transactions');
  await ready(page);
  const banner = page.getByRole('status').filter({ hasText: 'Not synced yet' });
  await expect(banner).toBeVisible({ timeout: 80_000 });
  await expect(banner).toContainText('tries again by itself');

  // The connection's back, and the person knows it first.
  drive.offline = false;
  await banner.getByRole('button', { name: 'Try now' }).click();
  await synced(page, before);
  await expect(banner).toHaveCount(0);
});
