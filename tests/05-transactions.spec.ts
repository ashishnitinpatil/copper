import { test, expect } from '@playwright/test';
import { fileURLToPath } from 'node:url';
import { resetAndLoad, waitForDB, pickDate, appSql, reloadAfterWrites } from './helpers';

async function addExpense(page: import('@playwright/test').Page, amount: string, category: RegExp) {
  for (const ch of amount) {
    await page.getByRole('button', { name: ch, exact: true }).click();
  }
  await page.getByRole('button', { name: category }).click();
  await page.waitForTimeout(500);
}

test.describe('Transactions', () => {
  test.beforeEach(async ({ page }) => {
    await resetAndLoad(page, '/add');
    await waitForDB(page);

    await addExpense(page, '500', /Food & Dining/);
    await addExpense(page, '200', /Transport/);

    await page.getByRole('link', { name: 'Transactions', exact: true }).first().click();
    await page.waitForTimeout(500);
  });

  test('scheduled entries can all be picked at once and deleted together', async ({ page }) => {
    const [[cash]] = (await appSql(page, "SELECT id FROM accounts WHERE name = 'Cash'")) as string[][];
    for (const [id, on] of [['emi1', '2030-01-03'], ['emi2', '2030-02-03'], ['emi3', '2030-03-03']]) {
      await appSql(
        page,
        "INSERT INTO transactions (id, account_id, amount_minor, kind, occurred_on, note, created_at) VALUES (?, ?, -146700, 'expense', ?, 'Auto Loan EMI', '2026-01-01')",
        [id, cash, on],
      );
    }
    await reloadAfterWrites(page);
    await waitForDB(page);
    await page.getByRole('button', { name: 'Select', exact: true }).click();
    // Upcoming is folded: "Select all shown" leaves the hidden entries alone.
    await page.getByRole('button', { name: 'Select all shown' }).click();
    await expect(page.getByText('2 selected')).toBeVisible();
    await page.getByRole('button', { name: 'Clear' }).click();
    await expect(page.getByText('0 selected')).toBeVisible();

    // Opened, its own "Select all" picks just the scheduled ones.
    await page.getByText('3 scheduled').click();
    await page.getByRole('button', { name: 'Select all 3 upcoming' }).click();
    await expect(page.getByText('3 selected')).toBeVisible();
    await expect(page.locator('main li', { hasText: 'Auto Loan EMI' })).toHaveCount(3);
    await page.getByRole('button', { name: 'Delete', exact: true }).click();
    await expect(page.getByRole('dialog')).toContainText('You can undo it straight after.');
    await page.getByRole('button', { name: 'Delete 3' }).click();
    await expect(page.getByText('Upcoming')).toHaveCount(0);
    // As it says: undo brings all three back, then delete them again.
    await page.getByRole('status').getByRole('button', { name: 'Undo' }).click();
    await expect(page.getByText('3 scheduled')).toBeVisible();
    // Deleting ended picking (its bar would sit under the notice): start again.
    // Open, "Select all shown" now includes the scheduled ones.
    await page.getByRole('button', { name: 'Select', exact: true }).click();
    await page.getByText('3 scheduled').click();
    await page.getByRole('button', { name: 'Select all shown' }).click();
    await expect(page.getByText('5 selected')).toBeVisible();
    await page.getByRole('button', { name: 'Clear' }).click();
    await page.getByRole('button', { name: 'Select all 3 upcoming' }).click();
    await page.getByRole('button', { name: 'Delete', exact: true }).click();
    await page.getByRole('button', { name: 'Delete 3' }).click();
    await expect(page.getByText('Upcoming')).toHaveCount(0);
    // What already happened stays.
    await expect(page.locator('main li')).toHaveCount(2);
  });

  test('filter lists are wide enough for their names; on a phone a pick folds the filters away', async ({ page }) => {
    await page.getByRole('button', { name: /^Account/ }).click();
    const box = await page.getByPlaceholder('Search…').locator('xpath=ancestor::div[contains(@class,"fixed") or @style][1]').boundingBox();
    expect(box!.width).toBeGreaterThanOrEqual(288);
    await page.keyboard.press('Escape');

    await page.setViewportSize({ width: 390, height: 844 });
    await page.getByRole('button', { name: 'Filters' }).click();
    await page.getByRole('button', { name: /^Category/ }).click();
    await page.getByRole('button', { name: /Transport/ }).last().click();
    await expect(page.getByRole('button', { name: 'Filters (1 on)' })).toBeVisible();
    await expect(page.getByRole('button', { name: /^Category/ })).toBeHidden();
    await expect(page.locator('main li', { hasText: 'Transport' }).first()).toBeVisible();
    await expect(page.locator('main li', { hasText: 'Food & Dining' })).toHaveCount(0);
    // Dates leave them open: a range takes two picks.
    await page.getByRole('button', { name: 'Filters (1 on)' }).click();
    const today = new Date();
    const iso = `${today.getFullYear()}-${String(today.getMonth() + 1).padStart(2, '0')}-${String(today.getDate()).padStart(2, '0')}`;
    await pickDate(page.getByLabel('From'), iso);
    await expect(page.getByRole('button', { name: 'Hide filters' })).toBeVisible();
  });

  test('on a phone, Back closes an open list instead of leaving the page', async ({ page }) => {
    await page.setViewportSize({ width: 390, height: 844 });
    await page.getByRole('button', { name: 'Filters' }).click();
    // Opening moves the field to the top (room above the keyboard); closing puts the page back.
    const scrollY = () => page.evaluate(() => window.scrollY);
    const before = await scrollY();
    await page.getByRole('button', { name: /^Category/ }).click();
    await expect(page.getByPlaceholder('Search…')).toBeVisible();
    expect(await scrollY()).toBeGreaterThan(before);
    await page.goBack();
    await expect(page.getByPlaceholder('Search…')).toHaveCount(0);
    await expect(page).toHaveURL(/\/transactions$/);
    await expect.poll(scrollY).toBe(before);

    // A pick leaves no extra step behind: Back goes to the page before.
    await page.getByRole('button', { name: /^Category/ }).click();
    await page.getByRole('button', { name: /Transport/ }).last().click();
    await expect(page).toHaveURL(/category=/);
    await expect.poll(scrollY).toBe(before);
    await page.goBack();
    await expect(page).not.toHaveURL(/\/transactions/);
  });

  test('shows transactions grouped by date', async ({ page }) => {
    await expect(page.locator('main li').getByText('Food & Dining').first()).toBeVisible();
    await expect(page.locator('main li').getByText('Transport').first()).toBeVisible();
  });

  test('edit a transaction amount', async ({ page }) => {
    await page.locator('main li').getByText('Food & Dining').first().click();
    await expect(page.getByRole('heading', { name: 'Edit transaction' })).toBeVisible();

    await page.getByLabel('Amount', { exact: true }).fill('600');
    await page.getByRole('button', { name: 'Save' }).click();
    await page.waitForTimeout(500);

    await expect(page.locator('main').getByText('600.00').first()).toBeVisible();
  });

  test('delete a transaction', async ({ page }) => {
    await page.locator('main li').getByText('Transport').first().click();
    await page.getByRole('button', { name: 'Delete' }).click();
    await page.waitForTimeout(500);

    const count = await page.locator('main li').getByText('Transport').count();
    expect(count).toBe(0);

    // No keyboard on a phone: the notice offers the way back.
    await expect(page.getByText('Deleted Transport ₹200.00')).toBeVisible();
    await page.getByRole('button', { name: 'Undo', exact: true }).click();
    await expect(page.locator('main li').getByText('Transport').first()).toBeVisible();
  });

  test('searches by amount', async ({ page }) => {
    await page.getByLabel('Search', { exact: true }).fill('500');
    await page.waitForTimeout(500);

    await expect(page.locator('main li').getByText('Food & Dining').first()).toBeVisible();
    expect(await page.locator('main li').getByText('Transport').count()).toBe(0);
    // What the matches add up to.
    await expect(page.getByText('1 entry · ₹500.00 spent')).toBeVisible();
  });

  test('searches text with typo tolerance', async ({ page }) => {
    // "transprot" is a transposed misspelling of the "Transport" category.
    await page.getByLabel('Search', { exact: true }).fill('transprot');
    await page.waitForTimeout(500);

    await expect(page.locator('main li').getByText('Transport').first()).toBeVisible();
    expect(await page.locator('main li').getByText('Food & Dining').count()).toBe(0);
  });

  test('scheduled entries fold into Upcoming and stay out of Recent', async ({ page }) => {
    const future = new Date();
    future.setDate(future.getDate() + 10);
    const iso = `${future.getFullYear()}-${String(future.getMonth() + 1).padStart(2, '0')}-${String(future.getDate()).padStart(2, '0')}`;
    await page.getByRole('link', { name: 'Add entry', exact: true }).first().click();
    await waitForDB(page);
    await pickDate(page.getByRole('button', { name: /^Date:/ }), iso);
    await addExpense(page, '300', /Transport/);

    await page.getByRole('link', { name: 'Transactions', exact: true }).first().click();
    await waitForDB(page);
    await expect(page.getByText(/1 scheduled · next/)).toBeVisible();
    // Folded: today's entries lead, the scheduled one is hidden until opened.
    await expect(page.locator('main').getByText('₹500.00').first()).toBeVisible();
    await expect(page.locator('main').getByText(/₹300\.00/).first()).toBeHidden();
    await page.getByText('Upcoming', { exact: true }).click();
    await expect(page.locator('main').getByText(/₹300\.00/).first()).toBeVisible();

    await page.getByRole('link', { name: 'Dashboard', exact: true }).first().click();
    await waitForDB(page);
    await expect(page.locator('main').getByText('₹500.00').first()).toBeVisible();
    await expect(page.locator('main').getByText(/₹300\.00/)).toHaveCount(0);
  });
});

test.describe('Transactions paging', () => {
  test('shows 50 past entries, loads more, and scheduled ones never crowd them out', async ({ page }) => {
    await resetAndLoad(page, '/settings#data');
    await waitForDB(page);
    await page.getByRole('button', { name: 'Import Monefy CSV' }).click();
    await page
      .locator('input[type="file"][accept*="csv"]')
      .setInputFiles(fileURLToPath(new URL('./fixtures/monefy-paging.csv', import.meta.url)));
    await page
      .getByLabel('Import from Monefy')
      .getByRole('button', { name: 'Replace and import', exact: true })
      .click();
    await expect(page.getByText(/Imported .*transactions/)).toBeVisible({ timeout: 30000 });

    await page.goto('/transactions');
    await waitForDB(page);
    // All 60 scheduled entries are in Upcoming, yet the newest past ones still show.
    await expect(page.getByText(/60 scheduled/)).toBeVisible();
    await expect(page.getByText('Cash · Past 60', { exact: true })).toBeVisible();
    await expect(page.getByText('Cash · Past 11', { exact: true })).toBeVisible();
    await expect(page.getByText('Cash · Past 10', { exact: true })).toHaveCount(0);
    await expect(page.getByText('Showing 50 of 60')).toBeVisible();

    await page.getByRole('button', { name: 'Load more' }).click();
    await expect(page.getByText('Cash · Past 1', { exact: true })).toBeVisible();
    await expect(page.getByRole('button', { name: 'Load more' })).toHaveCount(0);
  });
});
