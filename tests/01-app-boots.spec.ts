import { test, expect } from '@playwright/test';
import { resetAndLoad, waitForDB, appSql } from './helpers';

test.describe('App bootstrap', () => {
  test('loads dashboard without errors', async ({ page }) => {
    const errors: string[] = [];
    page.on('pageerror', (err) => errors.push(err.message));
    await resetAndLoad(page, '/dashboard');
    await waitForDB(page);

    await expect(page.getByRole('heading', { name: 'Dashboard', exact: true })).toBeVisible();
    const critical = errors.filter((e) => !e.includes('favicon'));
    expect(critical).toEqual([]);
  });

  test('seeds default Cash account', async ({ page }) => {
    await resetAndLoad(page, '/accounts');
    await waitForDB(page);

    await expect(page.getByText('Cash', { exact: true }).first()).toBeVisible();
  });

  test('seeds 16 default categories', async ({ page }) => {
    await resetAndLoad(page, '/categories');
    await waitForDB(page);

    await expect(page.getByText('13 categories', { exact: true })).toBeVisible();
    await expect(page.getByText('3 categories', { exact: true })).toBeVisible();
    await expect(page.getByText('Food & Dining', { exact: true }).first()).toBeVisible();
    await expect(page.getByText('Salary', { exact: true }).first()).toBeVisible();
  });

  test('navigation links work', async ({ page }) => {
    await resetAndLoad(page, '/dashboard');
    await waitForDB(page);

    for (const label of ['Transactions', 'Accounts', 'Budgets', 'Reports', 'Activity', 'Settings']) {
      await page.getByRole('link', { name: label, exact: true }).first().click();
      await page.waitForTimeout(200);
      await expect(page.locator('h1').first()).toBeVisible();
    }
  });

  // A save is in storage when it returns, so closing or reloading the tab
  // straight after never loses it. Large writes keep storage busy: with these
  // rows cr-sqlite's "relaxed" mode lost a save on every run.
  test('a save survives an immediate reload', async ({ page }) => {
    await resetAndLoad(page);
    await appSql(page, 'CREATE TABLE saves(x, pad)');
    for (let i = 0; i < 8; i++) {
      await appSql(page, 'INSERT INTO saves VALUES (?, randomblob(400000))', [i]);
      await page.reload();
      await page.waitForFunction(() => !!(window as { __copperDb?: unknown }).__copperDb);
      expect(await appSql(page, 'SELECT count(*) FROM saves WHERE x = ?', [i])).toEqual([[1]]);
    }
  });

  test('a column added since the book was last opened goes on without a full migration', async ({ page }) => {
    await resetAndLoad(page);
    const reopen = async () => {
      await page.reload();
      await page.waitForFunction(() => !!(window as { __copperDb?: unknown }).__copperDb);
    };
    const version = await appSql(page, "SELECT value FROM crsql_master WHERE key = 'schema_version'");
    // The book as an older Copper left it: a plan, and no share_bp column yet.
    await appSql(page, "INSERT INTO card_plans (id, card_id, transaction_id, principal_minor, months) VALUES ('p1', 'c', 't', 900000, 12)");
    await appSql(page, "SELECT crsql_begin_alter('card_plans')");
    await appSql(page, 'ALTER TABLE card_plans DROP COLUMN share_bp');
    await appSql(page, "SELECT crsql_commit_alter('card_plans')");
    await appSql(page, "UPDATE crsql_master SET value = 1 WHERE key = 'schema_version'");
    await reopen();

    expect(await appSql(page, "SELECT value FROM crsql_master WHERE key = 'schema_version'")).toEqual(version);
    expect(await appSql(page, "SELECT principal_minor, months, share_bp FROM card_plans WHERE id = 'p1'")).toEqual([[900000, 12, null]]);
    // The new column syncs like the rest.
    await appSql(page, "UPDATE card_plans SET share_bp = 300 WHERE id = 'p1'");
    expect(await appSql(page, "SELECT val FROM crsql_changes WHERE \"table\" = 'card_plans' AND cid = 'share_bp'")).toEqual([[300]]);

    // Only the schema's text changed (a comment, say): nothing to add, the version moves on.
    await appSql(page, "UPDATE crsql_master SET value = 1 WHERE key = 'schema_version'");
    await reopen();
    expect(await appSql(page, "SELECT value FROM crsql_master WHERE key = 'schema_version'")).toEqual(version);
    expect(await appSql(page, "SELECT share_bp FROM card_plans WHERE id = 'p1'")).toEqual([[300]]);
  });
});
