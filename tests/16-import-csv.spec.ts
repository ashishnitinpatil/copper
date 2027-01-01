import { test, expect, type Page } from '@playwright/test';
import { appSql, resetAndLoad, waitForDB } from './helpers';

const csv = (rows: string[]) => ({ name: 'book.csv', mimeType: 'text/csv', buffer: Buffer.from(rows.join('\n')) });

async function choose(page: Page, rows: string[]) {
  await page.locator('input[type="file"][accept*="csv"]').setInputFiles(csv(rows));
}

test.describe('Importing a CSV file', () => {
  test.beforeEach(async ({ page }) => {
    await resetAndLoad(page, '/settings#data');
    await waitForDB(page);
    await page.getByRole('button', { name: 'Import CSV' }).click();
  });

  test('says what the file needs, and the template it offers imports as it is', async ({ page }) => {
    const dialog = page.getByLabel('Import a CSV file');
    await expect(dialog.getByText('Your file needs a date and an amount. The rest is optional.')).toBeVisible();
    await choose(page, ['Date,Note', '2026-11-01,Milk']);
    await expect(dialog.getByRole('alert')).toContainText('an Amount column');

    const download = page.waitForEvent('download');
    await dialog.getByRole('button', { name: 'Download template' }).click();
    const file = await (await download).path();
    await page.locator('input[type="file"][accept*="csv"]').setInputFiles(file);
    await expect(dialog.getByText('2 entries and 1 transfer to import')).toBeVisible();
    await dialog.getByRole('button', { name: 'Import', exact: true }).click();
    await expect(page.getByText(/^Imported 3 entries, with 2 new accounts/)).toBeVisible();
    const rows = (await appSql(page, `SELECT a.name, t.kind, t.amount_minor FROM transactions t JOIN accounts a ON a.id = t.account_id ORDER BY t.occurred_on, t.amount_minor`)) as unknown[][];
    expect(rows).toEqual([
      ['Bank', 'income', 320000],
      ['Credit card', 'expense', -4590],
      ['Bank', 'transfer', -20000],
      ['Cash', 'transfer', 20000],
    ]);
    // Cash was there already: used, not made twice. The main account stays the main one.
    expect(await appSql(page, `SELECT name, is_main FROM accounts ORDER BY name`)).toEqual([['Bank', 0], ['Cash', 1], ['Credit card', 0]]);
  });

  test('adds to the book: picks accounts, leaves out what is in, and says what it cannot read', async ({ page }) => {
    const dialog = page.getByLabel('Import a CSV file');
    const rows = ['Date,Amount,Account,Category,Note', '03/04/2026,-250,Purse,Groceries,Milk', '05/04/2026,-80,Purse,Model trains,Engine', 'soon,-5,Purse,,'];
    await choose(page, rows);
    await expect(dialog.getByText('2 entries to import')).toBeVisible();
    await expect(dialog.getByText(/Apr 3.* to .*Apr 5/)).toBeVisible();
    // Either way round is possible here, so it can be set.
    await dialog.getByLabel('Dates in this file are').selectOption('mdy');
    await expect(dialog.getByText(/Mar 4.* to .*May 4/)).toBeVisible();
    await dialog.getByLabel('Dates in this file are').selectOption('dmy');
    await dialog.getByText('1 row can’t be used and will be left out').click();
    await expect(dialog.getByText(/no date Copper can read/)).toBeVisible();

    await dialog.getByLabel('Where Purse goes').selectOption({ label: 'Cash' });
    // Older than the day Cash's balance was entered for: said before, not found out after.
    await expect(dialog.getByText(/^2 entries for Purse are from before .*won’t change its balance/)).toBeVisible();
    // The signs can be turned round, and back.
    const turn = dialog.getByLabel('Money in and out are the wrong way round');
    await turn.check();
    await expect(dialog.getByText('+₹250.00')).toBeVisible();
    await turn.uncheck();
    await dialog.getByRole('button', { name: 'Import', exact: true }).click();
    await expect(page.getByText(/^Imported 2 entries, with 1 new category\./)).toBeVisible();

    // The same file again: nothing is added twice.
    await choose(page, rows);
    await dialog.getByLabel('Where Purse goes').selectOption({ label: 'Cash' });
    await expect(dialog.getByText('Nothing new to import from this file.')).toBeVisible();
    await expect(dialog.getByText(/^2 rows are already in Copper/)).toBeVisible();
    await expect(dialog.getByRole('button', { name: 'Import', exact: true })).toBeDisabled();
    expect(await appSql(page, `SELECT COUNT(*) FROM transactions`)).toEqual([[2]]);
    expect(await appSql(page, `SELECT COUNT(*) FROM categories WHERE name = 'Groceries'`)).toEqual([[1]]);

    await page.goto('/transactions');
    await waitForDB(page);
    await expect(page.locator('main li', { hasText: 'Model trains' })).toContainText('₹80.00');
  });

  test('can start over from the file, after saying what goes', async ({ page }) => {
    const dialog = page.getByLabel('Import a CSV file');
    await choose(page, ['Date,Amount,Account', '2026-04-03,-250,Savings account', '2026-04-03,-10,Home loan']);
    await dialog.getByLabel(/^Delete what’s in Copper now/).check();
    await expect(dialog.getByText('Everything on this device is deleted first.')).toBeVisible();
    await dialog.getByRole('button', { name: 'Delete and import' }).click();
    await expect(page.getByText(/^Imported 2 entries/)).toBeVisible();
    expect(await appSql(page, `SELECT name, type, is_main, include_in_total FROM accounts ORDER BY name`)).toEqual([
      ['Home loan', 'loan', 0, 0],
      ['Savings account', 'bank', 1, 1],
    ]);
  });
});
