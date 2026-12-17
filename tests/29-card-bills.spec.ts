import { test, expect } from '@playwright/test';
import { appSql, resetAndLoad, waitForDB, reloadAfterWrites } from './helpers';

test.describe('Card bills', () => {
  test('an unpaid statement is a reminder until a payment goes in; refunds don’t count', async ({ page }) => {
    await page.clock.setFixedTime(new Date('2026-11-12T09:00:00'));
    await resetAndLoad(page, '/dashboard');
    const [[cash]] = (await appSql(page, "SELECT id FROM accounts WHERE name = 'Cash'")) as string[][];
    // Statement on the 3rd, due on the 18th, paid from Cash. Spent before the
    // statement; after it, a refund (lowers what's owed, isn't a payment).
    await appSql(
      page,
      `INSERT INTO accounts (id, name, type, currency, opening_balance_minor, statement_day, due_day, pay_from_account_id, starts_on, created_at)
       VALUES ('card', 'Regalia', 'credit_card', 'INR', 0, 3, 18, ?, '2026-01-01', '2026-01-01')`,
      [cash],
    );
    // A card without a statement day can't be reminded about.
    await appSql(
      page,
      `INSERT INTO accounts (id, name, type, currency, opening_balance_minor, starts_on, created_at)
       VALUES ('card2', 'Amex', 'credit_card', 'INR', -50000, '2026-01-01', '2026-01-01')`,
    );
    for (const [id, amount, kind, on] of [
      ['t1', -250000, 'expense', '2026-10-20'],
      ['t2', 30000, 'income', '2026-11-05'],
    ] as const) {
      await appSql(
        page,
        'INSERT INTO transactions (id, account_id, amount_minor, kind, occurred_on, created_at) VALUES (?, ?, ?, ?, ?, ?)',
        [id, 'card', amount, kind, on, on],
      );
    }
    await reloadAfterWrites(page);
    await waitForDB(page);

    const reminder = page.locator('div', { has: page.getByRole('heading', { name: 'To do', exact: true }) }).last();
    await expect(reminder).toContainText('Regalia');
    await expect(reminder).toContainText('Due in 6 days');
    // What the statement asked for: owed when it closed (the refund came after).
    await expect(reminder).toContainText(/2,500\.00 on the .+ statement · no payment yet/);
    await expect(reminder).not.toContainText('Amex');

    // Cashflow keeps its card bills folded, saying what's in them.
    await page.goto('/cashflow');
    await waitForDB(page);
    const bills = page.locator('details', { hasText: 'Upcoming card bills' });
    await expect(bills.locator('summary')).toContainText('next due Nov 18, 2026');
    await expect(bills.getByText('Billing period', { exact: false }).first()).toBeHidden();
    await bills.locator('summary').click();
    await expect(bills.getByText('Due in 6 days (Nov 18, 2026)')).toBeVisible();
    await page.goto('/dashboard');
    await waitForDB(page);

    // Pay opens a transfer from the card's pay-from account into the card.
    await reminder.getByRole('button', { name: 'Pay' }).click();
    const dialog = page.getByRole('dialog', { name: 'New transfer' });
    await expect(dialog.getByRole('button', { name: 'From' })).toContainText('Cash');
    await expect(dialog.getByRole('button', { name: 'To' })).toContainText('Regalia');
    await expect(dialog.getByRole('textbox', { name: 'Amount' })).toHaveValue('2500');
    // Named by the months it covers (4 Oct – 3 Nov), as people write it.
    await expect(dialog.getByRole('textbox', { name: 'Note' })).toHaveValue('October statement');
    await dialog.getByRole('textbox', { name: 'Amount' }).fill('2200');
    await dialog.getByRole('button', { name: 'Transfer', exact: true }).click();
    await expect(page.getByRole('heading', { name: 'To do', exact: true })).toHaveCount(0);

    // Accounts says it's paid, and tells the other card how to get reminders.
    await page.goto('/accounts');
    await waitForDB(page);
    await expect(page.getByText('Payment recorded for the')).toBeVisible();
    await expect(page.getByText('Add its statement day to be reminded of unpaid bills')).toBeVisible();
  });

  test('a card bill is in the forecast, not among the entries in Upcoming', async ({ page }) => {
    await page.clock.setFixedTime(new Date('2026-11-12T09:00:00'));
    await resetAndLoad(page, '/dashboard');
    const [[cash]] = (await appSql(page, "SELECT id FROM accounts WHERE name = 'Cash'")) as string[][];
    await appSql(
      page,
      `INSERT INTO accounts (id, name, type, currency, opening_balance_minor, statement_day, due_day, pay_from_account_id, starts_on, created_at)
       VALUES ('card', 'Regalia', 'credit_card', 'INR', 0, 3, 18, ?, '2026-01-01', '2026-01-01')`,
      [cash],
    );
    await appSql(
      page,
      "INSERT INTO transactions (id, account_id, amount_minor, kind, occurred_on, created_at) VALUES ('t1', 'card', -250000, 'expense', '2026-10-20', '2026-10-20')",
    );
    await reloadAfterWrites(page, '/transactions');
    await waitForDB(page);
    // The bill pays for entries already here: it isn't one to come.
    await expect(page.locator('main li').first()).toBeVisible();
    await expect(page.getByText(/\d+ expected/)).toHaveCount(0);
    await expect(page.getByRole('list', { name: 'Expected payments' })).toHaveCount(0);

    await page.goto('/cashflow');
    await waitForDB(page);
    await expect(page.locator('main').getByText('Regalia payment due').first()).toBeVisible();
  });

  test('past the due date it shows as overdue, on the Dashboard and the card', async ({ page }) => {
    await page.clock.setFixedTime(new Date('2026-11-20T09:00:00'));
    await resetAndLoad(page, '/dashboard');
    await appSql(
      page,
      `INSERT INTO accounts (id, name, type, currency, opening_balance_minor, statement_day, due_day, starts_on, created_at)
       VALUES ('card', 'Regalia', 'credit_card', 'INR', -100000, 3, 18, '2026-01-01', '2026-01-01')`,
    );
    await reloadAfterWrites(page);
    await waitForDB(page);
    await expect(page.getByText('2 days overdue')).toBeVisible();
    await page.goto('/accounts');
    await waitForDB(page);
    await expect(page.getByText('2 days overdue')).toBeVisible();
    await expect(page.getByRole('button', { name: 'Pay bill' })).toBeVisible();
  });

  test('a card can be paid, and its balance put on instalments, with no bill to pay', async ({ page }) => {
    await page.clock.setFixedTime(new Date('2026-11-20T09:00:00'));
    await resetAndLoad(page, '/dashboard');
    // Owes money, but the last statement (3 Nov) is paid.
    await appSql(
      page,
      `INSERT INTO accounts (id, name, type, currency, opening_balance_minor, statement_day, due_day, starts_on, created_at)
       VALUES ('card', 'Regalia', 'credit_card', 'INR', 0, 3, 18, '2026-01-01', '2026-01-01')`,
    );
    const [[cash]] = (await appSql(page, "SELECT id FROM accounts WHERE name = 'Cash'")) as string[][];
    await appSql(
      page,
      `INSERT INTO transactions (id, account_id, amount_minor, kind, occurred_on, created_at) VALUES
         ('buy', 'card', -500000, 'expense', '2026-10-20', '2026-10-20'),
         ('pay', 'card', 500000, 'transfer', '2026-11-10', '2026-11-10'),
         ('pay-out', ?, -500000, 'transfer', '2026-11-10', '2026-11-10'),
         ('buy2', 'card', -200000, 'expense', '2026-11-15', '2026-11-15')`,
      [cash],
    );
    await reloadAfterWrites(page, '/accounts');
    await waitForDB(page);
    const card = page.locator('main div.rounded-xl', { hasText: 'Regalia' }).last();
    await expect(card.getByRole('button', { name: 'Pay bill' })).toBeVisible();
    await card.getByRole('button', { name: 'Pay in instalments…' }).click();
    const dialog = page.getByRole('dialog', { name: 'Pay in instalments · Regalia' });
    await expect(dialog).toContainText('₹2,000.00 owed on the card');
    await expect(dialog).not.toContainText('to pay');
  });

  test('public pages offer a way back into the app for someone who uses it', async ({ page }) => {
    await page.goto('/privacy');
    await expect(page.getByRole('link', { name: 'Open Copper →' })).toHaveCount(0);
    await resetAndLoad(page, '/dashboard');
    await page.goto('/for-couples');
    await page.getByRole('link', { name: 'Open Copper →' }).click();
    await expect(page).toHaveURL(/\/dashboard$/);
  });

  test('the forecast calendar shows what’s coming by day, card bills included', async ({ page }) => {
    await page.clock.setFixedTime(new Date('2026-11-12T09:00:00'));
    await resetAndLoad(page, '/cashflow');
    const [[cash]] = (await appSql(page, "SELECT id FROM accounts WHERE name = 'Cash'")) as string[][];
    await appSql(
      page,
      `INSERT INTO accounts (id, name, type, currency, opening_balance_minor, statement_day, due_day, starts_on, created_at)
       VALUES ('card', 'Regalia', 'credit_card', 'INR', -100000, 3, 18, '2026-01-01', '2026-01-01')`,
    );
    await appSql(
      page,
      "INSERT INTO transactions (id, account_id, amount_minor, kind, occurred_on, note, created_at) VALUES ('rent', ?, -1250000, 'expense', '2026-11-20', 'Rent', '2026-11-12')",
      [cash],
    );
    await reloadAfterWrites(page);
    await waitForDB(page);

    await page.getByRole('button', { name: 'Calendar' }).click();
    await expect(page.getByRole('region', { name: 'November 2026' })).toBeVisible();
    await expect(page.getByRole('region', { name: 'December 2026' })).toBeVisible();
    // Opens on the first day with something on it: the card bill.
    await expect(page.getByText('Regalia bill due')).toBeVisible();
    await expect(page.getByText('₹1,000.00 to pay')).toBeVisible();

    const rentDay = page.getByRole('button', { name: /^(November 20|20 November), 1 item$/ });
    await expect(rentDay).toContainText('−');
    await rentDay.click();
    await expect(page.getByText('Scheduled expense · Rent')).toBeVisible();
    await expect(page.getByText('Balance after:')).toBeVisible();

    // Remembered on this device.
    await reloadAfterWrites(page);
    await waitForDB(page);
    await expect(page.getByRole('button', { name: 'Calendar' })).toHaveAttribute('aria-pressed', 'true');
  });
});
