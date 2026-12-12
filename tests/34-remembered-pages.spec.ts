import { test, expect } from '@playwright/test';
import { resetAndLoad, waitForDB } from './helpers';

// Pages remember what they last showed and skip re-reading an unchanged book.
// "Unchanged" has to see writes from every tab, and the save itself has to be
// quick and whole.

test('a remembered Transactions page still shows an entry added in another tab', async ({ page, context }) => {
  await resetAndLoad(page, '/transactions');
  await waitForDB(page);
  await expect(page.getByText('No transactions yet')).toBeVisible();
  await page.getByRole('link', { name: 'Dashboard' }).first().click();

  const other = await context.newPage();
  await other.goto('/add');
  await waitForDB(other);
  for (const d of '42') await other.getByRole('button', { name: d, exact: true }).click();
  await other.getByRole('button', { name: /Groceries/ }).click();
  await expect(other.getByText(/^Saved: Groceries/)).toBeVisible();
  // Saved whole: the entry and its Activity line.
  await other.goto('/activity');
  await expect(other.getByText(/You added an expense of .*42.* in Groceries/)).toBeVisible();

  await page.getByRole('link', { name: 'Transactions' }).first().click();
  await expect(page.locator('main li', { hasText: 'Groceries' })).toBeVisible();
});

test('coming back to Transactions shows the list at once, and a change made meanwhile', async ({ page }) => {
  await resetAndLoad(page, '/add');
  await waitForDB(page);
  for (const d of '15') await page.getByRole('button', { name: d, exact: true }).click();
  await page.getByRole('button', { name: /Groceries/ }).click();
  await expect(page.getByText(/^Saved: Groceries/)).toBeVisible();
  await page.getByRole('link', { name: 'Transactions' }).first().click();
  await expect(page.locator('main li', { hasText: 'Groceries' })).toBeVisible();

  // Away and back with nothing changed: the remembered list, no loading state.
  await page.getByRole('link', { name: 'Dashboard' }).first().click();
  await page.getByRole('link', { name: 'Transactions' }).first().click();
  await expect(page.getByText('Loading transactions…')).toHaveCount(0);
  await expect(page.locator('main li', { hasText: 'Groceries' })).toBeVisible();

  // A second entry while away shows on return.
  await page.getByRole('link', { name: 'Add entry' }).first().click();
  for (const d of '27') await page.getByRole('button', { name: d, exact: true }).click();
  await page.getByRole('button', { name: /Groceries/ }).click();
  await expect(page.getByText(/^Saved: Groceries/)).toBeVisible();
  await page.getByRole('link', { name: 'Transactions' }).first().click();
  await expect(page.locator('main li', { hasText: 'Groceries' })).toHaveCount(2);
});
