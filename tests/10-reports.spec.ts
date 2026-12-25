import { test, expect } from '@playwright/test';
import { appSql, resetAndLoad, waitForDB, pickDate, reloadAfterWrites, selectCombobox } from './helpers';

async function addExpense(page: import('@playwright/test').Page, amount: string, category: RegExp) {
  for (const ch of amount) {
    await page.getByRole('button', { name: ch, exact: true }).click();
  }
  await page.getByRole('button', { name: category }).click();
  await page.waitForTimeout(500);
}

test.describe('Reports', () => {
  test('shows category breakdown after adding expenses', async ({ page }) => {
    await resetAndLoad(page, '/add');
    await waitForDB(page);

    await addExpense(page, '300', /Food & Dining/);
    await addExpense(page, '200', /Transport/);

    await page.getByRole('link', { name: 'Reports', exact: true }).first().click();
    await page.waitForTimeout(500);

    await expect(page.getByText('Food & Dining').first()).toBeVisible();
    await expect(page.getByText('Transport').first()).toBeVisible();
    // The donut's middle shows the month's total spending.
    await expect(page.getByRole('img', { name: 'Spending by category' })).toBeVisible();
    await expect(page.getByText('₹500.00').first()).toBeVisible();
  });

  test('a category opens its entries, biggest first, here and on the dashboard', async ({ page }) => {
    await resetAndLoad(page, '/add');
    await waitForDB(page);
    const note = page.getByRole('textbox', { name: 'Note' });
    for (const [amount, text] of [['40', 'Tea'], ['300', 'Dinner out'], ['75', 'Lunch']]) {
      await note.fill(text);
      await addExpense(page, amount, /Food & Dining/);
    }
    await addExpense(page, '200', /Transport/);

    for (const where of ['/reports', '/dashboard']) {
      await page.goto(where);
      await waitForDB(page);
      await page.locator('li', { hasText: 'Food & Dining' }).getByRole('button').first().click();
      const dialog = page.getByRole('dialog', { name: 'Food & Dining' });
      await expect(dialog).toContainText('3 entries');
      const rows = dialog.getByRole('listitem');
      await expect(rows).toHaveCount(3);
      await expect(rows.nth(0)).toContainText('Dinner out');
      await expect(rows.nth(0)).toContainText('₹300.00');
      await expect(rows.nth(1)).toContainText('Lunch');
      await expect(rows.nth(2)).toContainText('Tea');
      // An entry opens Transactions on its day, to edit it there.
      await rows.nth(0).getByRole('link').click();
      await expect(page).toHaveURL(/\/transactions\?category=.+&type=expense&from=\d{4}-\d\d-\d\d&to=/);
      await expect(page.locator('main li', { hasText: 'Dinner out' })).toBeVisible();
      await expect(page.locator('main li', { hasText: 'Transport' })).toHaveCount(0);
    }
  });

  test('step back a month, then pick custom dates', async ({ page }) => {
    await resetAndLoad(page, '/add');
    await waitForDB(page);
    await addExpense(page, '300', /Food & Dining/);
    await page.getByRole('link', { name: 'Reports', exact: true }).first().click();
    await waitForDB(page);
    await expect(page.getByText('₹300.00').first()).toBeVisible();

    // Last month has nothing; next month can't be picked from this month.
    await expect(page.getByRole('button', { name: 'Next month' })).toBeDisabled();
    await page.getByRole('button', { name: 'Previous month' }).click();
    await expect(page.getByText(/^No spending in /)).toBeVisible();

    // A custom range that covers today brings the expense back.
    await page.getByRole('button', { name: 'Custom dates' }).click();
    const today = new Date();
    const iso = (d: Date) =>
      `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}-${String(d.getDate()).padStart(2, '0')}`;
    await pickDate(page.getByRole('button', { name: /^Date:/ }).last(), iso(today));
    await expect(page.getByText('₹300.00').first()).toBeVisible();
    await page.getByRole('button', { name: 'Month', exact: true }).click();
    await expect(page.getByRole('button', { name: 'Previous month' })).toBeVisible();
  });

  test('a quarter compared with the quarter before', async ({ page }) => {
    await resetAndLoad(page, '/add');
    await waitForDB(page);
    await addExpense(page, '300', /Food & Dining/);
    // ₹200 on the first day of last quarter: within "the same days" of it.
    const d = new Date();
    const q = new Date(d.getFullYear(), Math.floor(d.getMonth() / 3) * 3 - 3, 1);
    const iso = `${q.getFullYear()}-${String(q.getMonth() + 1).padStart(2, '0')}-01`;
    await pickDate(page.getByRole('button', { name: /^Date:/ }), iso);
    await addExpense(page, '200', /Food & Dining/);
    await addExpense(page, '50', /Transport/);

    await page.getByRole('link', { name: 'Reports', exact: true }).first().click();
    await waitForDB(page);
    await page.getByRole('button', { name: 'Quarter', exact: true }).click();
    await expect(page.getByRole('button', { name: 'Next quarter' })).toBeDisabled();
    await page.getByRole('button', { name: 'Compare', exact: true }).click();

    await expect(page.getByText('₹50.00 more (20%)')).toBeVisible();
    await expect(page.getByText('₹200.00 before')).toBeVisible();
    await expect(page.getByText('50% more')).toBeVisible();
    // Spent on before, nothing this quarter: still listed, at ₹0.
    await expect(page.getByText('Transport').first()).toBeVisible();
    await expect(page.getByText('₹50.00 before')).toBeVisible();

    await page.getByRole('button', { name: 'Previous quarter' }).click();
    await expect(page.getByText('₹250.00').first()).toBeVisible();
  });

  test('monthly trend tab works', async ({ page }) => {
    await resetAndLoad(page, '/add');
    await waitForDB(page);

    await addExpense(page, '100', /Other/);

    await page.getByRole('link', { name: 'Reports', exact: true }).first().click();
    await page.waitForTimeout(300);

    await page.getByRole('button', { name: 'Monthly trend' }).click();
    await page.waitForTimeout(300);

    await expect(page.getByText('Expenses').first()).toBeVisible();
    await expect(page.getByText('Income').first()).toBeVisible();
    await expect(page.getByText('Net').first()).toBeVisible();
  });

  test('months with only scheduled entries stay folded until asked for', async ({ page }) => {
    await resetAndLoad(page, '/add');
    await waitForDB(page);
    await addExpense(page, '100', /Other/);
    // A second expense dated two months ahead (like a scheduled EMI).
    const d = new Date();
    const ahead = new Date(d.getFullYear(), d.getMonth() + 2, 10);
    const iso = `${ahead.getFullYear()}-${String(ahead.getMonth() + 1).padStart(2, '0')}-10`;
    await pickDate(page.getByRole('button', { name: /^Date:/ }), iso);
    await addExpense(page, '777', /Other/);

    await page.getByRole('link', { name: 'Reports', exact: true }).first().click();
    await waitForDB(page);
    await page.getByRole('button', { name: 'Monthly trend' }).click();

    const table = page.locator('table');
    await expect(table).toContainText('₹100.00');
    await expect(table).not.toContainText('₹777.00');
    await page.getByRole('button', { name: /Upcoming months/ }).click();
    await expect(table).toContainText('₹777.00');
    await expect(page.getByText(/only entries already scheduled/)).toBeVisible();
  });

  test('this month’s trend counts only up to today', async ({ page }) => {
    await page.clock.setFixedTime(new Date('2026-10-10T09:00:00'));
    await resetAndLoad(page, '/add');
    await waitForDB(page);
    await addExpense(page, '100', /Other/);
    await pickDate(page.getByRole('button', { name: /^Date:/ }), '2026-10-25');
    await addExpense(page, '777', /Other/);

    await page.getByRole('link', { name: 'Reports', exact: true }).first().click();
    await waitForDB(page);
    await page.getByRole('button', { name: 'Monthly trend' }).click();
    const table = page.locator('table');
    await expect(table).toContainText('₹100.00');
    await expect(table).not.toContainText('₹877.00');
    await expect(table).not.toContainText('₹777.00');
  });

  // Cash and HDFC: spending and salary this month and last, and a transfer between them.
  async function seedTwoAccounts(page: import('@playwright/test').Page) {
    await page.clock.setFixedTime(new Date('2026-11-20T09:00:00'));
    await resetAndLoad(page, '/reports');
    const [[cash]] = (await appSql(page, "SELECT id FROM accounts WHERE name = 'Cash'")) as string[][];
    // Cash is tracked from 3 November: its balance, and its own report, start there.
    await appSql(page, "UPDATE accounts SET starts_on = '2026-11-03' WHERE id = ?", [cash]);
    await appSql(page, "INSERT INTO accounts (id, name, type, currency, created_at) VALUES ('hdfc', 'HDFC', 'bank', 'INR', '2026-01-01')");
    const cat = async (name: string) =>
      ((await appSql(page, 'SELECT id FROM categories WHERE name = ?', [name])) as string[][])[0][0];
    const food = await cat('Food & Dining');
    const transport = await cat('Transport');
    const salary = await cat('Salary');
    const rows: [string, string, string | null, number, string, string, string | null][] = [
      ['s1', 'hdfc', salary, 500000, 'income', '2026-11-01', null],
      ['f1', cash, food, -30000, 'expense', '2026-11-05', null],
      ['f9', cash, food, -7000, 'expense', '2026-11-02', null],
      ['t1', 'hdfc', transport, -20000, 'expense', '2026-11-12', null],
      ['x1', 'hdfc', null, -100000, 'transfer', '2026-11-10', 'x2'],
      ['x2', cash, null, 100000, 'transfer', '2026-11-10', 'x1'],
      // The same days of last month.
      ['s0', 'hdfc', salary, 400000, 'income', '2026-10-01', null],
      ['f0', 'hdfc', food, -10000, 'expense', '2026-10-03', null],
    ];
    for (const [id, account, category, amount, kind, on, peer] of rows) {
      await appSql(
        page,
        `INSERT INTO transactions (id, account_id, category_id, amount_minor, kind, occurred_on, transfer_peer_id, created_at)
         VALUES (?, ?, ?, ?, ?, ?, ?, ?)`,
        [id, account, category, amount, kind, on, peer, on],
      );
    }
    await reloadAfterWrites(page, '/reports');
    await waitForDB(page);
  }

  test('a summary on top, and a Spending / Income switch', async ({ page }) => {
    await seedTwoAccounts(page);
    const summary = page.locator('dl').first();
    // Transfers between your own accounts aren't spending or income.
    await expect(summary).toContainText('Spent₹570.00');
    await expect(summary).toContainText('Earned₹5,000.00');
    await expect(summary).toContainText('Net+₹4,430.00');
    // The comparison is always there, without pressing Compare.
    const sentence = page.getByText('Spent ₹470.00 more (470%) than the same days of the month before (₹100.00).');
    await expect(sentence).toBeVisible();
    await expect(page.getByRole('img', { name: 'Spending by category' })).toBeVisible();

    await page.getByRole('button', { name: 'Income', exact: true }).click();
    await expect(page.getByRole('img', { name: 'Income by category' })).toBeVisible();
    // The middle of the donut names what it totals.
    const donut = page.locator('div', { has: page.getByRole('img', { name: 'Income by category' }) }).last();
    await expect(donut).toContainText('Earned');
    await expect(donut).not.toContainText('Spent');
    await expect(page.locator('main li', { hasText: 'Salary' })).toContainText('₹5,000.00');
    await expect(page.locator('main li', { hasText: 'Food & Dining' })).toHaveCount(0);
    // The summary stays about spending: the switch is for the breakdown below it.
    await expect(sentence).toBeVisible();
    // Its entries open from the list, as spending's do.
    await page.locator('main li', { hasText: 'Salary' }).getByRole('button').click();
    const dialog = page.getByRole('dialog', { name: 'Salary' });
    await expect(dialog).toContainText('1 entry');
    await dialog.getByRole('link').first().click();
    await expect(page).toHaveURL(/\/transactions\?.*type=income/);
    // Back from the entry: still on Income.
    await page.goBack();
    await waitForDB(page);
    await expect(page.getByRole('button', { name: 'Income', exact: true })).toHaveAttribute('aria-pressed', 'true');
    await expect(page.getByRole('img', { name: 'Income by category' })).toBeVisible();
  });

  test('one account reads like its statement', async ({ page }) => {
    await seedTwoAccounts(page);
    await selectCombobox(page, 'Account', 'HDFC');
    const summary = page.locator('dl').first();
    // Money in and out count the transfer to Cash too.
    await expect(summary).toContainText('Money out₹1,200.00');
    await expect(summary).toContainText('Money in₹5,000.00');
    await expect(summary).toContainText('Net+₹3,800.00');
    await expect(page.getByText('Money out ₹1,100.00 more (1100%) than the same days of the month before (₹100.00).')).toBeVisible();
    // The categories are this account's spending only: Food was paid in cash.
    await expect(page.locator('main li', { hasText: 'Transport' })).toContainText('₹200.00');
    await expect(page.locator('main li', { hasText: 'Food & Dining' })).toHaveCount(0);
    await page.locator('main li', { hasText: 'Transport' }).getByRole('button').click();
    const dialog = page.getByRole('dialog', { name: 'Transport' });
    await expect(dialog).toContainText('1 entry');
    await dialog.getByRole('link').first().click();
    await expect(page).toHaveURL(/\/transactions\?.*account=hdfc/);

    // Back from the entry: still HDFC.
    await page.goBack();
    await waitForDB(page);
    await expect(page.locator('dl').first()).toContainText('Money in₹5,000.00');

    // Over to Cash: its own figures, from its start date (the 2 November lunch is before it).
    await selectCombobox(page, 'Account', 'Cash');
    await expect(summary).toContainText('Money out₹300.00');
    await expect(summary).toContainText('Money in₹1,000.00');
    await expect(summary).toContainText('Net+₹700.00');
    await expect(page.getByText('No money out in the same days of the month before.')).toBeVisible();
    await expect(page.locator('main li', { hasText: 'Food & Dining' })).toContainText('₹300.00');
    await selectCombobox(page, 'Account', 'HDFC');
    await page.getByRole('button', { name: 'Monthly trend' }).click();
    const table = page.locator('table');
    await expect(table).toContainText('Money out');
    const nov = table.locator('tr', { hasText: 'Nov 2026' });
    await expect(nov).toContainText('₹1,200.00');
    await expect(nov).toContainText('₹5,000.00');
    await expect(nov).toContainText('+₹3,800.00');
  });
});
