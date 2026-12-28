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
  // Still on its first "anything new?" request, so no sync bar yet; Settings
  // shows it running.
  await expect(page.getByRole('button', { name: 'Stop syncing' })).toBeVisible();

  // Drive answers again; the stalled request is given up and the retry goes through.
  drive.stalled.clear();
  await synced(page, before, 70_000);
  await expect(page.getByRole('button', { name: 'Sync now' })).toBeVisible();
  expect(drive.book()!.version, 'the entry reached Drive').toBeGreaterThan(1);
});

test('a sign-in that runs out partway through a sync is tried again quietly, not shown as a failure', async ({ page }) => {
  // Real time: the retry comes 15 s after.
  test.setTimeout(90_000);
  const drive = new FakeDrive();
  await drive.install(page.context());
  await resetAndLoad(page, '/dashboard');
  await signInFake(page);
  await page.reload();
  await ready(page);
  await synced(page, '');

  // Google hands out a new sign-in when asked (the dev build asks its script).
  await page.context().route('https://accounts.google.com/gsi/client', (r) =>
    r.fulfill({
      contentType: 'text/javascript',
      body: `window.google = { accounts: { oauth2: { initTokenClient: (c) => ({ requestAccessToken: () =>
        setTimeout(() => c.callback({ access_token: 'renewed', expires_in: 3600,
          scope: 'openid email profile https://www.googleapis.com/auth/drive.file' })) }) } } };`,
    }),
  );
  await page.context().route('https://www.googleapis.com/oauth2/v3/userinfo', (r) =>
    r.fulfill({ json: { sub: '1', email: 'me@example.com', name: 'Me' } }),
  );
  // The upload of a new entry is refused once: the sign-in ran out on the way.
  drive.expiredOnce.add('upload');
  const before = await lastSync(page);
  const version = drive.book()!.version;
  await addEntry(page, 'x1', 'Saved as the sign-in ran out', '2026-11-19');
  await page.goto('/settings');
  await ready(page);
  await expect.poll(() => drive.expiredOnce.size, { message: 'the upload was refused' }).toBe(0);
  await synced(page, before, 45_000);
  expect(drive.book()!.version, 'the entry reached Drive').toBeGreaterThan(version);
  // The retry came with the new sign-in, not the refused one.
  expect(drive.tokens.at(-1)).toBe('Bearer renewed');
  const outcomes = await page.evaluate(() =>
    (JSON.parse(localStorage.getItem('copper-sync-log') ?? '[]') as { outcome: string }[]).map((a) => a.outcome),
  );
  expect(outcomes).toContain('retrying');
  expect(outcomes).not.toContain('failed');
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

test('Stop syncing stops it at once, keeps it stopped, and Sync now picks it up again', async ({ page }) => {
  test.setTimeout(90_000);
  const drive = new FakeDrive();
  await drive.install(page.context());
  await resetAndLoad(page, '/dashboard');
  await signInFake(page);
  await page.reload();
  await ready(page);
  await synced(page, '');

  // The book changed elsewhere, and the download is slow: the sync on opening
  // Settings sits on it.
  drive.changeElsewhere();
  drive.downloadDelayMs = 60_000;
  await page.goto('/settings');
  await ready(page);
  await expect.poll(() => drive.calls.includes('download'), { message: 'the sync is downloading' }).toBe(true);
  const chip = page.getByRole('progressbar', { name: 'Syncing' });
  await expect(chip).toBeVisible();
  await page.getByRole('button', { name: 'Stop syncing' }).click();
  await expect(chip).toHaveCount(0, { timeout: 5_000 });
  await expect(page.getByText('stopped — syncs again when you tap Sync now')).toBeVisible();

  // Stopped means stopped: a new entry doesn't start a sync by itself.
  drive.downloadDelayMs = 0;
  const before = await lastSync(page);
  const asked = drive.calls.length;
  await addEntry(page, 's1', 'From A, while stopped', '2026-11-19');
  await page.getByRole('tab', { name: 'Preferences' }).click(); // somewhere else, no reload
  await page.waitForTimeout(7_000); // past the sync a save asks for (5 s)
  expect(drive.calls.slice(asked), 'no sync while stopped').toEqual([]);

  // The banner says so on other pages, and Sync now carries on: the entry reaches Drive.
  await page.getByRole('link', { name: /Transactions/ }).first().click();
  const banner = page.getByRole('status').filter({ hasText: 'Sync stopped' });
  await expect(banner).toBeVisible();
  await banner.getByRole('button', { name: 'Sync now' }).click();
  await synced(page, before);
  await expect(banner).toHaveCount(0);
  expect(drive.calls.slice(asked)).toContain('upload');

  // Sync details in Settings tell it step by step, and outlast a reload.
  await page.goto('/settings');
  await ready(page);
  await page.getByText('Sync details').click();
  const rows = page.getByRole('list', { name: 'Recent syncs' }).getByRole('listitem');
  const asked2 = rows.filter({ hasText: 'You asked' });
  await expect(asked2).toContainText('Done in');
  await expect(asked2).toContainText('upload');
  const stoppedRow = rows.filter({ hasText: 'Stopped after' });
  await expect(stoppedRow).toHaveCount(1);
  await expect(stoppedRow).toContainText('download');
});

test('the sync bar shows only when a sync has something to bring in', async ({ page }) => {
  const drive = new FakeDrive();
  await startedBook(page, drive);
  const bar = page.getByRole('progressbar', { name: 'Syncing' });
  await page.goto('/settings');
  await ready(page);
  await expect(page.getByRole('button', { name: 'Sync now' })).toBeVisible();
  // A slow "anything new?" check with nothing new: running, but no bar, no chip.
  drive.metaDelayMs = 1500;
  const before = await lastSync(page);
  await page.getByRole('button', { name: 'Sync now' }).click();
  await expect(page.getByRole('button', { name: 'Stop syncing' })).toBeVisible();
  // Counted on the spot (toHaveCount would wait for the sync to end).
  for (let i = 0; i < 6; i++) {
    expect(await bar.count(), 'no sync bar').toBe(0);
    expect(await page.getByRole('status').filter({ hasText: 'Syncing' }).count(), 'no Syncing chip').toBe(0);
    await page.waitForTimeout(150);
  }
  await synced(page, before);

  // The book changed elsewhere: this sync brings it in, and says so.
  drive.metaDelayMs = 0;
  drive.downloadDelayMs = 1500;
  drive.changeElsewhere();
  await page.getByRole('button', { name: 'Sync now' }).click();
  await expect(bar).toBeVisible();
  await expect(page.getByRole('status').filter({ hasText: 'Downloading' })).toBeVisible();
});

test('Drive raising the book’s version with the same content downloads nothing', async ({ page }) => {
  const drive = new FakeDrive();
  await startedBook(page, drive);
  await page.goto('/settings');
  await ready(page);
  // Settle first: the sync opening Settings runs, and anything written at start-up goes up.
  let before = await lastSync(page);
  await page.getByRole('button', { name: 'Sync now' }).click();
  await synced(page, before);
  // Drive does this on its own, now and then; the content is what this device wrote.
  drive.touch();
  drive.calls = [];
  before = await lastSync(page);
  await page.getByRole('button', { name: 'Sync now' }).click();
  await synced(page, before);
  expect(drive.calls.filter((c) => c === 'download' || c === 'upload')).toEqual([]);

  // An entry added here afterwards just goes up: nothing comes down first.
  await appSql(page, "UPDATE accounts SET name = 'Wallet two' WHERE name = 'Cash'");
  drive.calls = [];
  before = await lastSync(page);
  await page.getByRole('button', { name: 'Sync now' }).click();
  await synced(page, before);
  expect(drive.calls.filter((c) => c === 'download')).toEqual([]);
  expect(drive.calls).toContain('upload');
});

/** A second device that joins the book `drive` holds, and has synced it. */
async function joinedDevice(browser: import('@playwright/test').Browser, drive: FakeDrive) {
  const ctx = await browser.newContext({ baseURL: BASE });
  await drive.install(ctx);
  const page = await ctx.newPage();
  await page.goto('/privacy');
  await signInFake(page);
  await page.evaluate((id) => localStorage.setItem('et-join-book-id', id), drive.book()!.id);
  await page.goto('/dashboard');
  await ready(page);
  await synced(page, '');
  return { ctx, page };
}

async function startedBook(page: Page, drive: FakeDrive) {
  await drive.install(page.context());
  await resetAndLoad(page, '/dashboard');
  await signInFake(page);
  await page.reload();
  await ready(page);
  await synced(page, '');
}

test('a merge cut short by a reload finishes on the next start, with nothing doubled', async ({ page, browser }) => {
  test.setTimeout(150_000);
  const drive = new FakeDrive();
  await startedBook(page, drive);
  const { ctx, page: b } = await joinedDevice(browser, drive);

  // A adds a lot while B is away: enough that B's merge takes a while.
  const [[cash]] = (await appSql(page, "SELECT id FROM accounts WHERE name = 'Cash'")) as string[][];
  await appSql(
    page,
    `WITH RECURSIVE n(i) AS (SELECT 1 UNION ALL SELECT i + 1 FROM n WHERE i < 4000)
     INSERT INTO transactions (id, account_id, amount_minor, kind, occurred_on, note, created_at)
     SELECT 'bulk-' || i, ?, -100, 'expense', '2026-11-18', 'From A, bulk ' || i, '2026-11-18' FROM n`,
    [cash],
  );
  const aBefore = await lastSync(page);
  await page.reload();
  await ready(page);
  await synced(page, aBefore);

  // B starts merging, and is reloaded partway through.
  const bBefore = await lastSync(b);
  await b.reload();
  await ready(b);
  await expect(b.getByRole('status').filter({ hasText: 'Merging' })).toBeVisible({ timeout: 30_000 });
  const midway = Number((await appSql(b, "SELECT count(*) FROM transactions WHERE id LIKE 'bulk-%'"))[0][0]);
  await b.reload();
  await ready(b);
  await synced(b, bBefore, 90_000);

  const count = 'SELECT count(*) FROM transactions';
  expect(midway, 'the reload came partway through').toBeLessThan(4000);
  expect((await appSql(b, count))[0][0]).toBe((await appSql(page, count))[0][0]);
  const [[bulk]] = await appSql(b, "SELECT count(*) FROM transactions WHERE id LIKE 'bulk-%'");
  expect(bulk).toBe(4000);
  await ctx.close();
});

test('two devices editing the same entry end up agreeing on one version', async ({ page, browser }) => {
  test.setTimeout(120_000);
  const drive = new FakeDrive();
  await drive.install(page.context());
  await resetAndLoad(page, '/dashboard');
  await addEntry(page, 'same', 'From A, original', '2026-11-18');
  await signInFake(page);
  await page.reload();
  await ready(page);
  await synced(page, '');
  const { ctx, page: b } = await joinedDevice(browser, drive);
  await expect.poll(() => notes(b)).toEqual(['From A, original']);

  // Both edit it before either syncs: A the note, B the note and the amount.
  await page.route(/googleapis/, (r) => r.abort());
  await b.route(/googleapis/, (r) => r.abort());
  await appSql(page, "UPDATE transactions SET note = 'From A, edited' WHERE id = 'same'");
  await appSql(b, "UPDATE transactions SET note = 'From B, edited', amount_minor = -999 WHERE id = 'same'");
  await page.unroute(/googleapis/);
  await b.unroute(/googleapis/);

  // Each syncs, then A again to take B's: both hold the same entry, once.
  for (const p of [page, b, page]) {
    const before = await lastSync(p);
    await p.reload();
    await ready(p);
    await synced(p, before);
  }
  const row = "SELECT note, amount_minor, (SELECT count(*) FROM transactions WHERE id = 'same') FROM transactions WHERE id = 'same'";
  const onA = await appSql(page, row);
  expect(await appSql(b, row)).toEqual(onA);
  expect(onA[0][2]).toBe(1);
  // B's amount, which A never touched, survives whichever note won.
  expect(onA[0][1]).toBe(-999);
  await ctx.close();
});

test('with the Google sign-in expired, Settings offers Reconnect, not a Sync now that can’t work', async ({ page }) => {
  const drive = new FakeDrive();
  await startedBook(page, drive);
  // The sign-in runs out (they last about an hour).
  await page.evaluate(() => {
    const key = 'expense-tracker.auth.identities';
    const ids = JSON.parse(localStorage.getItem(key)!);
    ids.google.expiresAt = Date.now() - 60_000;
    localStorage.setItem(key, JSON.stringify(ids));
  });
  await page.goto('/settings');
  await ready(page);
  await expect(page.getByText('Your Google sign-in has expired')).toBeVisible();
  await expect(page.getByRole('button', { name: 'Reconnect' })).toBeVisible();
  await expect(page.getByRole('button', { name: 'Sync now' })).toHaveCount(0);
});

test('an entry that asks first, added on both phones before either syncs, is in the book once', async ({ page, browser }) => {
  test.setTimeout(120_000);
  const drive = new FakeDrive();
  await drive.install(page.context());
  await resetAndLoad(page, '/dashboard');
  // The cook, due today, asking first.
  const today = await page.evaluate(() => {
    const d = new Date();
    return `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}-${String(d.getDate()).padStart(2, '0')}`;
  });
  const [[cash]] = (await appSql(page, "SELECT id FROM accounts WHERE name = 'Cash'")) as string[][];
  await appSql(
    page,
    `INSERT INTO recurring_rules (id, template_json, rrule, next_run_on, created_at) VALUES ('cook', ?, ?, ?, ?)`,
    [
      JSON.stringify({ account_id: cash, category_id: null, amount_minor: 300000, kind: 'expense', note: 'Cook', ask: true }),
      `DTSTART:${today.replace(/-/g, '')}T000000Z\nFREQ=MONTHLY;INTERVAL=1`,
      today,
      today,
    ],
  );
  await signInFake(page);
  await page.reload();
  await ready(page);
  await synced(page, '');
  const { ctx, page: b } = await joinedDevice(browser, drive);

  // Both add it, with different amounts, out of touch with each other.
  await page.route(/googleapis/, (r) => r.abort());
  await b.route(/googleapis/, (r) => r.abort());
  for (const [p, amount] of [
    [page, '3100'],
    [b, '3200'],
  ] as const) {
    await p.goto('/dashboard');
    await ready(p);
    const row = p.getByRole('heading', { name: 'To do', exact: true }).locator('xpath=..').locator('li', { hasText: 'Cook' });
    await row.getByRole('button', { name: 'Add', exact: true }).click();
    await row.getByLabel(/^Amount for/).fill(amount);
    await row.getByRole('button', { name: 'Save' }).click();
    await expect(row).toHaveCount(0);
  }
  await page.unroute(/googleapis/);
  await b.unroute(/googleapis/);

  for (const p of [page, b, page]) {
    const before = await lastSync(p);
    await p.reload();
    await ready(p);
    await synced(p, before);
  }
  const entries = "SELECT count(*), max(amount_minor) FROM transactions WHERE recurring_id = 'cook'";
  const onA = await appSql(page, entries);
  expect(onA[0][0]).toBe(1);
  expect(await appSql(b, entries)).toEqual(onA);
  const ruleRow = "SELECT next_run_on, last_run_on FROM recurring_rules WHERE id = 'cook'";
  expect(await appSql(b, ruleRow)).toEqual(await appSql(page, ruleRow));
  await ctx.close();
});

test('sending the book up shows how far along it is', async ({ page }) => {
  const drive = new FakeDrive();
  await drive.install(page.context());
  // A faked Drive answers without the bytes ever going out, so the browser
  // reports no upload progress; report some, as a real connection does partway.
  await page.addInitScript(() => {
    const send = XMLHttpRequest.prototype.send;
    XMLHttpRequest.prototype.send = function (body) {
      const total = body instanceof Blob ? body.size : ((body as Uint8Array | null)?.byteLength ?? 0);
      setTimeout(() => this.upload.dispatchEvent(new ProgressEvent('progress', { lengthComputable: true, loaded: total / 2, total })), 50);
      return send.call(this, body);
    };
  });
  await resetAndLoad(page, '/settings');
  await page.getByRole('tab', { name: 'Sync & sharing' }).click();
  // The first sync creates the book: a whole-book upload, slow here.
  drive.uploadDelayMs = 4000;
  await signInFake(page);
  await page.reload();
  await ready(page);
  await page.getByRole('tab', { name: 'Sync & sharing' }).click();
  await expect(page.getByText('Saving 50%', { exact: true })).toBeVisible({ timeout: 15_000 });
  await synced(page, '');
  drive.uploadDelayMs = 0;
  await expect(page.getByText(/^Saving \d+%$/)).toHaveCount(0);

  // An everyday change going up says so too, while it's on its way.
  drive.uploadDelayMs = 4000;
  const before = await lastSync(page);
  await addEntry(page, 'u1', 'From A', '2026-12-20');
  await page.getByRole('button', { name: 'Sync now' }).click();
  await expect(page.getByText('Saving 50%', { exact: true })).toBeVisible({ timeout: 15_000 });
  await synced(page, before);
  expect(drive.calls).toContain('upload');
});
