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
});
