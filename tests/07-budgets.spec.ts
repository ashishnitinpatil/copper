import { test, expect } from '@playwright/test';
import { appSql, reloadAfterWrites, resetAndLoad, waitForDB, selectCombobox, pickDate } from './helpers';

async function addExpense(page: import('@playwright/test').Page, amount: string, category: RegExp) {
  for (const ch of amount) {
    await page.getByRole('button', { name: ch, exact: true }).click();
  }
  await page.getByRole('button', { name: category }).click();
  await page.waitForTimeout(500);
}

test.describe('Budgets', () => {
  test('create a budget and see progress bar', async ({ page }) => {
    await resetAndLoad(page, '/add');
    await waitForDB(page);

    await addExpense(page, '500', /Food & Dining/);

    await page.getByRole('link', { name: 'Budgets', exact: true }).first().click();
    await page.waitForTimeout(300);

    await page.getByRole('button', { name: '+ New budget' }).first().click();
    await selectCombobox(page, 'Category', 'Food & Dining');
    await page.getByLabel('Monthly limit').fill('2000');
    await page.getByRole('button', { name: 'Create' }).click();
    await page.waitForTimeout(300);

    await expect(page.getByText('Food & Dining').first()).toBeVisible();
    await expect(page.getByText('₹500.00 spent of ₹2,000.00')).toBeVisible();
    await expect(page.getByText('₹1,500.00 left').first()).toBeVisible();
  });

  test('over-budget shows warning', async ({ page }) => {
    await resetAndLoad(page, '/add');
    await waitForDB(page);

    await addExpense(page, '3000', /Shopping/);

    await page.getByRole('link', { name: 'Budgets', exact: true }).first().click();
    await page.waitForTimeout(300);

    await page.getByRole('button', { name: '+ New budget' }).first().click();
    await selectCombobox(page, 'Category', 'Shopping');
    await page.getByLabel('Monthly limit').fill('1000');
    await page.getByRole('button', { name: 'Create' }).click();
    await page.waitForTimeout(300);

    await expect(page.getByText(/Over by/).first()).toBeVisible();
  });

  test('an expense scheduled later this month doesn’t count yet', async ({ page }) => {
    await page.clock.setFixedTime(new Date('2026-10-10T09:00:00'));
    await resetAndLoad(page, '/add');
    await waitForDB(page);
    await addExpense(page, '500', /Food & Dining/);
    await pickDate(page.getByRole('button', { name: /^Date:/ }), '2026-10-25');
    await addExpense(page, '700', /Food & Dining/);

    await page.getByRole('link', { name: 'Budgets', exact: true }).first().click();
    await page.getByRole('button', { name: '+ New budget' }).first().click();
    await selectCombobox(page, 'Category', 'Food & Dining');
    await page.getByLabel('Monthly limit').fill('2000');
    await page.getByRole('button', { name: 'Create' }).click();

    await expect(page.getByText('₹500.00 spent of ₹2,000.00')).toBeVisible();
    await expect(page.getByText('21 days left in October')).toBeVisible();

    // Tapping it lists what was spent, without the scheduled one.
    await page.getByRole('button', { name: /Food & Dining.*left/ }).click();
    await expect(page.getByRole('dialog').getByText('1 entry')).toBeVisible();
  });

  test('a sub-category’s budget counts once in the total; a category gets one budget; removing one can be undone', async ({ page }) => {
    await resetAndLoad(page, '/budgets');
    await waitForDB(page);
    await appSql(page, "INSERT INTO categories (id, name, kind, parent_id, sort_order) SELECT 'coffee', 'Coffee shops', 'expense', id, 99 FROM categories WHERE name = 'Food & Dining'");
    await appSql(page, "INSERT INTO transactions (id, account_id, category_id, amount_minor, kind, occurred_on, note, created_at) SELECT 'latte', id, 'coffee', -5000, 'expense', date('now', 'localtime'), 'Latte', '2026-01-01' FROM accounts WHERE name = 'Cash'");
    await reloadAfterWrites(page, '/budgets');
    await waitForDB(page);
    const dialog = page.getByRole('dialog');
    const add = async (category: string, limit: string) => {
      await page.getByRole('button', { name: '+ New budget' }).first().click();
      // Nothing is picked until you pick it.
      await expect(dialog.getByRole('button', { name: 'Create' })).toBeDisabled();
      await selectCombobox(page, 'Category', category);
      await dialog.getByLabel('Monthly limit').fill(limit);
      await dialog.getByRole('button', { name: 'Create' }).click();
      await expect(dialog).toHaveCount(0);
    };
    await add('Food & Dining', '200');
    await add('Coffee shops', '40');

    // ₹50 was spent once: ₹150 left of the ₹200, not of ₹240.
    await expect(page.getByText('₹150.00 left of ₹200.00')).toBeVisible();
    await expect(page.getByRole('button', { name: /^Food & Dining › Coffee shops/ })).toContainText('Over by ₹10.00');
    await page.getByRole('button', { name: /^Food & Dining ₹/ }).click();
    // An entry opens under its own category, not every expense of that day.
    await expect(dialog.getByRole('link', { name: /Latte/ })).toHaveAttribute('href', /category=coffee/);
    await page.keyboard.press('Escape');

    await page.getByRole('button', { name: '+ New budget' }).first().click();
    await selectCombobox(page, 'Category', 'Coffee shops');
    await dialog.getByLabel('Monthly limit').fill('60');
    await expect(dialog.getByText('already has a budget of ₹40.00')).toBeVisible();
    await expect(dialog.getByRole('button', { name: 'Create' })).toBeDisabled();
    await dialog.getByRole('button', { name: 'Edit it' }).click();
    await expect(page.getByRole('dialog', { name: 'Edit budget' }).getByLabel('Monthly limit')).toHaveValue('40');

    await dialog.getByRole('button', { name: 'Remove' }).click();
    const coffee = page.getByRole('button', { name: 'Edit budget for Food & Dining › Coffee shops' });
    await expect(coffee).toHaveCount(0);
    await page.getByRole('button', { name: 'Undo' }).click();
    await expect(coffee).toBeVisible();

    // Two phones can each add one for the same category: counted once, and both can be edited.
    await appSql(page, "INSERT INTO budgets (id, category_id, period, amount_minor, currency, starts_on, created_at) SELECT 'twin', category_id, period, 90000, currency, starts_on, '2099-01-01' FROM budgets WHERE amount_minor = 20000");
    await reloadAfterWrites(page, '/budgets');
    await waitForDB(page);
    await expect(page.getByText('₹150.00 left of ₹200.00')).toBeVisible();
    await page.getByRole('button', { name: 'Edit budget for Food & Dining', exact: true }).first().click();
    await dialog.getByLabel('Monthly limit').fill('250');
    await dialog.getByRole('button', { name: 'Save' }).click();
    await expect(dialog).toHaveCount(0);
  });
});
