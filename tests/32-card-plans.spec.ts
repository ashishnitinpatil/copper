import { test, expect, type Locator, type Page } from '@playwright/test';
import { APP_DB, appSql, resetAndLoad, waitForDB, reloadAfterWrites } from './helpers';

// A card with its statement on the 3rd, due on the 18th, paid from Cash.
async function cardWithSpending(page: Page) {
  await resetAndLoad(page, '/dashboard');
  const [[cash]] = (await appSql(page, "SELECT id FROM accounts WHERE name = 'Cash'")) as string[][];
  await appSql(
    page,
    `INSERT INTO accounts (id, name, type, currency, opening_balance_minor, statement_day, due_day, pay_from_account_id, starts_on, created_at)
     VALUES ('card', 'Mashreq', 'credit_card', 'INR', 0, 3, 18, ?, '2026-01-01', '2026-01-01')`,
    [cash],
  );
  for (const [id, amount, on, note] of [
    ['laptop', -1_200_000, '2026-10-20', 'Laptop'],
    ['food', -100_000, '2026-10-25', 'Groceries run'],
  ] as const) {
    await appSql(
      page,
      "INSERT INTO transactions (id, account_id, amount_minor, kind, occurred_on, note, created_at) VALUES (?, 'card', ?, 'expense', ?, ?, ?)",
      [id, amount, on, note, on],
    );
  }
  await reloadAfterWrites(page);
  await waitForDB(page);
  return cash;
}

// The plan is saved with the entry: Save closes the dialog, so open the entry again.
async function saveAndReopen(page: Page, dialog: Locator, row: string) {
  await dialog.getByRole('button', { name: 'Save', exact: true }).click();
  await expect(dialog).toBeHidden();
  await page.locator('main li', { hasText: row, hasNotText: /Interest|Processing fee/ }).first().click();
}

test.describe('Card instalment plans', () => {
  test('part of a statement converted: the bill asks for the rest, then one instalment a month', async ({ page }) => {
    await page.clock.setFixedTime(new Date('2027-01-12T09:00:00'));
    // After fees started going on when a plan starts (FEE_AT_START_FROM).
    await cardWithSpending(page);
    await page.goto('/accounts');
    await waitForDB(page);
    const card = page.locator('main div.rounded-xl', { hasText: 'Mashreq' }).filter({ has: page.getByRole('button', { name: 'Pay bill' }) }).last();
    await card.getByRole('button', { name: 'Pay in instalments…' }).click();
    const dialog = page.getByRole('dialog', { name: 'Pay in instalments · Mashreq' });
    await expect(dialog).toContainText('₹13,000.00');
    await expect(dialog.getByLabel('Amount converted')).toHaveValue('13000');
    await expect(dialog.getByLabel('First instalment')).toHaveValue('2027-02-03');
    await dialog.getByLabel('Amount converted').fill('10000');
    await dialog.getByLabel('Months', { exact: true }).fill('10');
    await dialog.getByLabel('Processing fee').fill('100');
    await dialog.getByRole('button', { name: 'Save', exact: true }).click();
    await expect(dialog).toBeHidden();

    // The card still owes it all (and the fee, on today); the bill asks for the rest.
    await expect(page.getByRole('button', { name: /1 instalment plan · ₹10,000\.00 still to be billed/ })).toBeVisible();
    expect(
      await appSql(page, "SELECT occurred_on, amount_minor, note FROM transactions WHERE id LIKE 'plan:%'"),
    ).toEqual([['2027-01-12', -10_000, 'Processing fee · Statement in instalments']]);
    await expect(card).toContainText('₹13,100.00');
    await page.goto('/dashboard');
    await waitForDB(page);
    const reminder = page.locator('div', { has: page.getByRole('heading', { name: 'To do', exact: true }) }).last();
    await expect(reminder).toContainText('3,000.00 on the');

    // Reopened from the card's plans: it shows, and can be changed.
    await page.goto('/accounts');
    await waitForDB(page);
    await page.getByRole('button', { name: /1 instalment plan/ }).click();
    await page.getByRole('dialog', { name: 'Instalment plans · Mashreq' }).getByRole('button', { name: /Statement in instalments/ }).click();
    await expect(dialog.getByText('Instalments · 0 of 10 billed')).toBeVisible();
    await dialog.getByRole('button', { name: 'Change plan' }).click();
    await expect(dialog.getByLabel('Amount converted')).toHaveValue('10000');
    await dialog.getByLabel('Amount converted').fill('14000');
    // The most is what's owed on the card (the statement and the fee since), not just the bill.
    await expect(dialog.getByText('That’s more than you owe on this card (₹13,100.00).')).toBeVisible();
    await dialog.getByLabel('Amount converted').fill('13000');
    await dialog.getByRole('button', { name: 'Save', exact: true }).click();
    await expect(dialog).toBeHidden();
    // All of it converted: nothing to pay on this statement, though the card can still be paid,
    // and the next conversion offer starts from what's owed.
    await expect(card).not.toContainText('on the Jan 3 statement');
    await expect(card.getByRole('button', { name: 'Pay bill' })).toBeVisible();

    // The next statement bills the first instalment and the fee.
    await page.clock.setFixedTime(new Date('2027-02-05T09:00:00'));
    await page.goto('/dashboard');
    await waitForDB(page);
    await expect(reminder).toContainText('1,400.00 on the');
  });

  test('a balance transfer: a share each month, the rest on the last bill', async ({ page }) => {
    await page.clock.setFixedTime(new Date('2026-11-12T09:00:00'));
    await cardWithSpending(page);
    await page.goto('/transactions');
    await waitForDB(page);
    await page.locator('main li', { hasText: 'Laptop' }).click();
    const dialog = page.getByRole('dialog', { name: 'Edit transaction' });
    await dialog.getByRole('button', { name: 'Pay in instalments…' }).click();
    await dialog.getByLabel('Billed as').selectOption('share');
    await expect(dialog.getByLabel('Interest rate (%)')).toHaveCount(0);
    await expect(dialog.getByLabel('Each month (% of the amount)')).toHaveValue('3');
    await expect(dialog.getByText('₹360.00 a month for 11 months, then ₹8,040.00 · no interest')).toBeVisible();
    await saveAndReopen(page, dialog, 'Laptop');
    await expect(dialog.getByText('Instalments · 1 of 12 billed')).toBeVisible();
    await expect(dialog.getByText('₹360.00 a month for 11 months, then ₹8,040.00 · 3% a month · no interest')).toBeVisible();
    await expect(dialog.getByText('₹11,640.00')).toBeVisible();

    // The bill: 1,000 of other spending + the first 360.
    await page.goto('/dashboard');
    await waitForDB(page);
    const reminder = page.locator('div', { has: page.getByRole('heading', { name: 'To do', exact: true }) }).last();
    await expect(reminder).toContainText('1,360.00 on the');

    // Reopened, the form keeps the balance-transfer terms.
    await page.goto('/transactions');
    await waitForDB(page);
    await page.locator('main li', { hasText: 'Laptop' }).click();
    await dialog.getByRole('button', { name: 'Change plan' }).click();
    await expect(dialog.getByLabel('Billed as')).toHaveValue('share');
    await expect(dialog.getByLabel('Each month (% of the amount)')).toHaveValue('3');
  });

  test('a purchase paid in instalments: the bill asks only for this month’s share', async ({ page }) => {
    await page.clock.setFixedTime(new Date('2026-11-12T09:00:00'));
    await cardWithSpending(page);
    await reloadAfterWrites(page);
    await waitForDB(page);
    const reminder = page.locator('div', { has: page.getByRole('heading', { name: 'To do', exact: true }) }).last();
    await expect(reminder).toContainText('13,000.00 on the');

    await page.goto('/transactions');
    await waitForDB(page);
    await page.locator('main li', { hasText: 'Laptop' }).click();
    const dialog = page.getByRole('dialog', { name: 'Edit transaction' });
    await dialog.getByRole('button', { name: 'Pay in instalments…' }).click();
    await expect(dialog.getByLabel('Amount converted')).toHaveValue('12000');
    await dialog.getByLabel('Months').fill('12');
    await expect(dialog.getByText('₹1,000.00 a month · no interest')).toBeVisible();
    await saveAndReopen(page, dialog, 'Laptop');
    await expect(dialog.getByText('Instalments · 1 of 12 billed')).toBeVisible();
    await expect(dialog.getByText('₹11,000.00')).toBeVisible();

    // 1,000 of other spending + the first 1,000 instalment.
    await page.goto('/dashboard');
    await waitForDB(page);
    await expect(reminder).toContainText('2,000.00 on the');
    await page.goto('/accounts');
    await waitForDB(page);
    await page.getByRole('button', { name: '1 instalment plan · ₹11,000.00 still to be billed' }).click();
    const list = page.getByRole('dialog', { name: 'Instalment plans · Mashreq' });
    await expect(list).toContainText('Laptop');
    await expect(list).toContainText('Instalments · 1 of 12');
    await expect(list).toContainText('₹11,000.00 still to be billed · next on the');
    await expect(list).toContainText('₹1,000.00');

    // The forecast: the 18 Nov bill has the first instalment; each later
    // statement's is due on its own, from the account the card is paid from.
    await page.goto('/cashflow');
    await waitForDB(page);
    await page.getByRole('button', { name: '90 days' }).click();
    const instalmentRows = page.locator('main div.flex.items-center.justify-between', { hasText: 'Mashreq instalments' });
    await expect(instalmentRows).toHaveCount(2);
    await expect(instalmentRows.first()).toContainText('Dec 18, 2026−₹1,000.00');
    await expect(instalmentRows.last()).toContainText('Jan 18, 2027−₹1,000.00');
    await page.goto('/accounts');
    await waitForDB(page);
    await page.getByRole('button', { name: '1 instalment plan · ₹11,000.00 still to be billed' }).click();

    // Tapping it shows the entry, tagged with how far along it is.
    await list.getByRole('button', { name: /Laptop/ }).click();
    await expect(page).toHaveURL(/\/transactions\?account=card&from=2026-10-20&to=2026-10-20/);
    await expect(page.locator('main li', { hasText: 'Laptop' })).toContainText('Instalments · 1 of 12');
    await expect(page.locator('main li', { hasText: 'Groceries run' })).toHaveCount(0);

    // Before December's statement, Upcoming expects the instalment it will bill;
    // Edit opens the card's plans.
    await page.clock.setFixedTime(new Date('2026-11-25T09:00:00'));
    await page.goto('/transactions');
    await waitForDB(page);
    await page.getByText(/1 expected/).click();
    const expected = page.getByRole('list', { name: 'Expected payments' }).getByRole('listitem', { hasText: 'Mashreq' });
    await expect(expected).toContainText('Instalments · Dec 18, 2026 · Cash');
    await expect(expected).toContainText('−₹1,000.00');
    await expected.getByRole('link', { name: 'Edit' }).click();
    await expect(list).toContainText('Laptop');
  });

  test('a loan on the card: monthly interest goes on the card each statement, the fee once; settling ends it', async ({
    page,
  }) => {
    await page.clock.setFixedTime(new Date('2026-11-12T09:00:00'));
    const cash = await cardWithSpending(page);
    // 4,800 out of the card into Cash on 5 Nov.
    await appSql(
      page,
      `INSERT INTO transactions (id, account_id, amount_minor, kind, transfer_peer_id, occurred_on, note, created_at) VALUES
       ('loanOut', 'card', -480000, 'transfer', 'loanIn', '2026-11-05', 'Loan on card', '2026-11-05'),
       ('loanIn', ?, 480000, 'transfer', 'loanOut', '2026-11-05', 'Loan on card', '2026-11-05')`,
      [cash],
    );
    await reloadAfterWrites(page, '/transactions');
    await waitForDB(page);
    await page.locator('main li', { hasText: 'Loan on card' }).click();
    const dialog = page.getByRole('dialog', { name: 'Edit transfer' });
    await dialog.getByRole('button', { name: 'Pay in instalments…' }).click();
    await dialog.getByLabel('Months').fill('48');
    await dialog.getByLabel('Interest rate (%)').fill('0.89');
    await dialog.getByLabel('Processing fee').fill('105');
    // 0.89% a month on what's left, over 48 months.
    await expect(dialog.getByText(/₹123\.31 a month/)).toBeVisible();
    await saveAndReopen(page, dialog, 'Loan on card');
    await expect(dialog.getByText('Instalments · 0 of 48 billed')).toBeVisible();
    // Deleting the transfer would end the plan: asked once first.
    await dialog.getByRole('button', { name: 'Delete transfer' }).click();
    await expect(dialog.getByRole('alert')).toContainText('Deleting it ends the plan');
    await expect(dialog.getByRole('button', { name: 'Delete anyway' })).toBeVisible();
    await dialog.getByRole('button', { name: 'Cancel' }).click();
    await expect(dialog).toBeHidden();

    // After the 3 Dec statement: its interest (0.89% of 4,800) and the fee are on the card.
    await page.clock.setFixedTime(new Date('2026-12-10T09:00:00'));
    await reloadAfterWrites(page);
    await waitForDB(page);
    await page.waitForFunction(() => !!(window as { __copperDb?: unknown }).__copperDb);
    const added = (await appSql(
      page,
      "SELECT amount_minor, occurred_on FROM transactions WHERE account_id = 'card' AND id LIKE 'plan:%' ORDER BY amount_minor",
    )) as [number, string][];
    expect(added).toEqual([
      [-10500, '2026-12-03'],
      [-4272, '2026-12-03'],
    ]);
    // Opening again adds nothing more.
    await reloadAfterWrites(page);
    await waitForDB(page);
    await page.waitForFunction(() => !!(window as { __copperDb?: unknown }).__copperDb);
    expect(await appSql(page, "SELECT count(*) FROM transactions WHERE id LIKE 'plan:%'")).toEqual([[2]]);

    await page.locator('main li', { hasText: 'Mashreq → Cash' }).click();
    await dialog.getByRole('button', { name: 'Settle the rest…' }).click();
    await dialog.getByLabel('Settlement charge').fill('50');
    await dialog.getByRole('button', { name: 'Settle', exact: true }).click();
    await expect(dialog.getByText('Instalments · settled')).toBeVisible();
    expect(await appSql(page, "SELECT amount_minor FROM transactions WHERE id LIKE 'plan:%:settle'")).toEqual([[-5000]]);
    // Settled, nothing is left to bill: deleting needs no warning.
    await dialog.getByRole('button', { name: 'Delete transfer' }).click();
    await expect(dialog).toBeHidden();
    expect(await appSql(page, "SELECT count(*) FROM transactions WHERE id IN ('loanOut', 'loanIn')")).toEqual([[0]]);
  });

  test('one Save keeps the entry and its plan; a half-filled plan holds Save and says why', async ({ page }) => {
    await page.clock.setFixedTime(new Date('2026-11-12T09:00:00'));
    await cardWithSpending(page);
    await page.goto('/transactions');
    await page.locator('main li', { hasText: 'Laptop' }).click();
    const dialog = page.getByRole('dialog', { name: 'Edit transaction' });
    await dialog.getByLabel('Note').fill('Laptop for work');
    await dialog.getByRole('button', { name: 'Pay in instalments…' }).click();
    await expect(dialog.getByText('The plan starts when you save the entry.')).toBeVisible();
    await dialog.getByLabel('Months').fill('');
    await dialog.getByRole('button', { name: 'Save', exact: true }).click();
    await expect(dialog.getByRole('alert')).toContainText('The instalment plan isn’t complete');
    expect(await appSql(page, 'SELECT count(*) FROM card_plans')).toEqual([[0]]);
    await dialog.getByLabel('Months').fill('12');
    await dialog.getByRole('button', { name: 'Save', exact: true }).click();
    await expect(dialog).toBeHidden();
    expect(await appSql(page, "SELECT note FROM transactions WHERE id = 'laptop'")).toEqual([['Laptop for work']]);
    expect(await appSql(page, "SELECT months FROM card_plans WHERE transaction_id = 'laptop'")).toEqual([[12]]);

    // Opening the form and backing out keeps nothing.
    await page.locator('main li', { hasText: 'Groceries run' }).click();
    await dialog.getByRole('button', { name: 'Pay in instalments…' }).click();
    await dialog.getByRole('button', { name: 'Don’t pay in instalments' }).click();
    await dialog.getByRole('button', { name: 'Save', exact: true }).click();
    await expect(dialog).toBeHidden();
    expect(await appSql(page, 'SELECT count(*) FROM card_plans')).toEqual([[1]]);
  });

  test('adding spending on a card can go straight to its instalment plan', async ({ page }) => {
    await page.clock.setFixedTime(new Date('2026-11-12T09:00:00'));
    await cardWithSpending(page);
    await appSql(page, "UPDATE accounts SET is_main = (id = 'card')");
    await reloadAfterWrites(page, '/add');
    await waitForDB(page);
    const option = page.getByRole('checkbox', { name: /Pay in instalments/ });
    // Not for a repeating entry: each one would be its own plan.
    await expect(option).toBeVisible();
    await page.getByLabel('Repeat', { exact: true }).selectOption({ label: 'Repeats monthly' });
    await expect(option).toHaveCount(0);
    await page.getByLabel('Repeat', { exact: true }).selectOption({ label: 'Doesn’t repeat' });
    await page.keyboard.type('24000');
    await option.check();
    await page.getByRole('button', { name: /Shopping/ }).first().click();

    const dialog = page.getByRole('dialog', { name: 'Edit transaction' });
    await expect(dialog.getByLabel('Amount converted')).toHaveValue('24000');
    await dialog.getByLabel('Months').fill('12');
    await dialog.getByRole('button', { name: 'Save', exact: true }).click();
    await expect(dialog).toBeHidden();
    expect(await appSql(page, 'SELECT principal_minor, months FROM card_plans')).toEqual([[2_400_000, 12]]);
  });

  test('cash out of a card, added on the Add page, can go straight to its instalment plan too', async ({ page }) => {
    await page.clock.setFixedTime(new Date('2026-11-12T09:00:00'));
    await cardWithSpending(page);
    await appSql(page, "UPDATE accounts SET is_main = (id = 'card')");
    await reloadAfterWrites(page, '/add');
    await waitForDB(page);
    await page.getByRole('tab', { name: 'Transfer' }).click();
    await page.keyboard.type('5000');
    await page.getByRole('checkbox', { name: /Pay in instalments/ }).check();
    await page.getByRole('button', { name: /^Transfer ₹/ }).click();
    const dialog = page.getByRole('dialog', { name: 'Edit transfer' });
    await expect(dialog.getByLabel('Amount converted')).toHaveValue('5000');
    await dialog.getByLabel('Months').fill('10');
    await dialog.getByRole('button', { name: 'Save', exact: true }).click();
    await expect(dialog).toBeHidden();
    expect(await appSql(page, 'SELECT principal_minor, months FROM card_plans')).toEqual([[500_000, 10]]);
  });

  test('a new plan puts its processing fee on the card straight away, dated with the purchase', async ({ page }) => {
    await page.clock.setFixedTime(new Date('2027-01-12T09:00:00'));
    await cardWithSpending(page);
    await appSql(
      page,
      "INSERT INTO transactions (id, account_id, amount_minor, kind, occurred_on, note, created_at) VALUES ('tv', 'card', -600000, 'expense', '2027-01-05', 'TV', '2027-01-05')",
    );
    await reloadAfterWrites(page, '/transactions');
    await waitForDB(page);
    await page.locator('main li', { hasText: 'TV' }).click();
    const dialog = page.getByRole('dialog', { name: 'Edit transaction' });
    await dialog.getByRole('button', { name: 'Pay in instalments…' }).click();
    await dialog.getByLabel('Months').fill('6');
    await dialog.getByLabel('Processing fee').fill('105');
    await expect(dialog.getByText(/fee, on the card when the plan starts/)).toBeVisible();
    // No statement has closed since the purchase: the fee can't be in Copper yet, so it's added.
    await expect(dialog.getByRole('checkbox', { name: /Also add the fee/ })).toBeChecked();
    await saveAndReopen(page, dialog, 'TV');
    await expect(dialog.getByText(/Instalments · 0 of 6/)).toBeVisible();
    await dialog.getByRole('button', { name: 'Cancel' }).click();

    await reloadAfterWrites(page);
    await waitForDB(page);
    await page.waitForFunction(() => !!(window as { __copperDb?: unknown }).__copperDb);
    const fee = () => appSql(page, "SELECT amount_minor, occurred_on, note FROM transactions WHERE id LIKE 'plan:%'");
    await expect.poll(fee).toEqual([[-10500, '2027-01-05', 'Processing fee · TV']]);

    // The first statement (3 Feb) bills an instalment, and doesn't add the fee again.
    await page.clock.setFixedTime(new Date('2027-02-10T09:00:00'));
    await reloadAfterWrites(page);
    await waitForDB(page);
    await page.waitForFunction(() => !!(window as { __copperDb?: unknown }).__copperDb);
    expect(await fee()).toEqual([[-10500, '2027-01-05', 'Processing fee · TV']]);
  });

  test('a flat plan: all the interest goes on the card at the start, as the bank books it', async ({ page }) => {
    await page.clock.setFixedTime(new Date('2026-11-12T09:00:00'));
    await cardWithSpending(page);
    await page.goto('/transactions');
    await waitForDB(page);
    await page.locator('main li', { hasText: 'Laptop' }).click();
    const dialog = page.getByRole('dialog', { name: 'Edit transaction' });
    await dialog.getByRole('button', { name: 'Pay in instalments…' }).click();
    await dialog.getByLabel('Months').fill('12');
    await dialog.getByLabel('Interest rate (%)').fill('1');
    await dialog.getByLabel('Charged', { exact: true }).selectOption('flat');
    await expect(dialog.getByRole('checkbox', { name: /The bank adds all the interest at the start/ })).toBeChecked();
    // 12,000 + 1% a month × 12 on the full amount = 13,440, in 12 instalments.
    await expect(dialog.getByText(/₹1,120\.00 a month · ₹1,440\.00 interest in all/)).toBeVisible();
    // The purchase was before the 3 Nov statement: the bank has charged it already.
    await dialog.getByRole('checkbox', { name: /Also add the interest/ }).check();
    await saveAndReopen(page, dialog, 'Laptop');
    await expect(dialog.getByText('Instalments · 1 of 12 billed')).toBeVisible();
    expect(
      await appSql(page, "SELECT amount_minor, occurred_on FROM transactions WHERE id LIKE 'plan:%'"),
    ).toEqual([[-144000, '2026-10-20']]);


    // 1,000 of other spending + the first instalment of 1,120.
    await page.goto('/dashboard');
    await waitForDB(page);
    const reminder = page.locator('div', { has: page.getByRole('heading', { name: 'To do', exact: true }) }).last();
    await expect(reminder).toContainText('2,120.00 on the');

    // The months were wrong: the interest added at the start follows the corrected plan.
    await page.goto('/transactions');
    await waitForDB(page);
    await page.locator('main li', { hasText: 'Laptop', hasNotText: 'Interest' }).click();
    await dialog.getByRole('button', { name: 'Change plan' }).click();
    await expect(dialog.getByText('The interest added at the start changes with the plan.')).toBeVisible();
    await dialog.getByLabel('Months').fill('24');
    await saveAndReopen(page, dialog, 'Laptop');
    await expect(dialog.getByText('Instalments · 1 of 24 billed')).toBeVisible();
    expect(
      await appSql(page, "SELECT amount_minor, occurred_on, note FROM transactions WHERE id LIKE 'plan:%'"),
    ).toEqual([[-288000, '2026-10-20', 'Interest for all 24 instalments · Laptop']]);
  });

  test('the plan follows its entry: a new amount, a new date, and undo', async ({ page }) => {
    await page.clock.setFixedTime(new Date('2026-11-12T09:00:00'));
    await cardWithSpending(page);
    await page.goto('/transactions');
    await waitForDB(page);
    await page.locator('main li', { hasText: 'Laptop' }).click();
    const dialog = page.getByRole('dialog', { name: 'Edit transaction' });
    await dialog.getByRole('button', { name: 'Pay in instalments…' }).click();
    await expect(dialog.getByText('no entries are added for the instalments')).toBeVisible();
    await dialog.getByLabel('Months').fill('12');
    await saveAndReopen(page, dialog, 'Laptop');
    await expect(dialog.getByText('Instalments · 1 of 12 billed')).toBeVisible();
    const plan = () => appSql(page, 'SELECT principal_minor, first_statement FROM card_plans');
    expect(await plan()).toEqual([[1_200_000, '2026-11-03']]);

    // The bank's figure was 9,000: the plan of the whole amount takes it.
    await dialog.getByLabel('Amount', { exact: true }).fill('9000');
    await dialog.getByRole('button', { name: 'Save' }).click();
    await expect(dialog).toBeHidden();
    await expect.poll(plan).toEqual([[900_000, '2026-11-03']]);

    // A month later: the first instalment moves a statement on with it.
    await page.evaluate(async (appDb) => {
      const db = await eval(appDb)();
      const { updateTransaction } = await import('/src/db/queries/transactions.ts');
      await updateTransaction(db, 'laptop', {
        account_id: 'card',
        category_id: null,
        amount_minor: 900_000,
        kind: 'expense',
        occurred_on: '2026-11-20',
        note: 'Laptop',
      });
    }, APP_DB);
    expect(await plan()).toEqual([[900_000, '2026-12-03']]);

    // Undo puts the date, and the plan, back.
    await page.locator('body').click({ position: { x: 5, y: 5 } });
    await page.keyboard.press('Control+z');
    await expect(page.getByRole('status')).toContainText('Undone');
    await expect.poll(plan).toEqual([[900_000, '2026-11-03']]);

    // A plan of part of an entry keeps its amount, unless the entry drops below it.
    await appSql(page, 'UPDATE card_plans SET principal_minor = 500000');
    // The list catches up with the undo (the entry leaves Upcoming). The past
    // list and Upcoming refresh one after the other, so wait for both.
    await expect(page.getByRole('group').locator('li', { hasText: 'Laptop' })).toHaveCount(0);
    await expect(page.locator('main li', { hasText: 'Laptop' })).toHaveCount(1);
    await page.locator('main li', { hasText: 'Laptop' }).click();
    await dialog.getByLabel('Amount', { exact: true }).fill('8000');
    await dialog.getByRole('button', { name: 'Save' }).click();
    await expect(dialog).toBeHidden();
    await expect.poll(plan).toEqual([[500_000, '2026-11-03']]);
    await page.locator('main li', { hasText: 'Laptop' }).click();
    await dialog.getByLabel('Amount', { exact: true }).fill('4000');
    await dialog.getByRole('button', { name: 'Save' }).click();
    await expect(dialog).toBeHidden();
    await expect.poll(plan).toEqual([[400_000, '2026-11-03']]);

    // Deleting it says first that the plan ends with it; Cancel keeps both.
    await page.locator('main li', { hasText: 'Laptop' }).click();
    await dialog.getByRole('button', { name: 'Delete' }).click();
    await expect(dialog.getByRole('alert')).toContainText('Deleting it ends the plan');
    await expect(dialog).toBeVisible();
    await dialog.getByRole('button', { name: 'Cancel' }).click();
    await page.locator('main li', { hasText: 'Laptop' }).click();
    await expect(dialog.getByRole('alert')).toHaveCount(0);
    await dialog.getByRole('button', { name: 'Delete' }).click();
    await dialog.getByRole('button', { name: 'Delete anyway' }).click();
    await expect(dialog).toBeHidden();
    await expect(page.locator('main li', { hasText: 'Laptop' })).toHaveCount(0);
  });
});

test.describe('All instalment plans', () => {
  test('one place for every plan, with what they add up to, a schedule and Settle', async ({ page }) => {
    await page.clock.setFixedTime(new Date('2026-11-20T09:00:00'));
    await cardWithSpending(page);
    // The laptop over 12 months at no interest; the first instalment was on the 3 November statement.
    await appSql(
      page,
      `INSERT INTO card_plans (id, card_id, transaction_id, principal_minor, months, rate_bp, method, fee_minor, first_statement, billed_through, created_at)
       VALUES ('p1', 'card', 'laptop', 1200000, 12, 0, 'reducing', 0, '2026-11-03', '2026-11-03', '2026-11-19T00:00:00.000Z')`,
    );
    // A scheduled purchase next month, already set up to be paid in instalments: not on the card yet.
    await appSql(
      page,
      "INSERT INTO transactions (id, account_id, amount_minor, kind, occurred_on, note, created_at) VALUES ('phone', 'card', -300000, 'expense', '2026-12-10', 'Phone', '2026-11-20')",
    );
    await appSql(
      page,
      `INSERT INTO card_plans (id, card_id, transaction_id, principal_minor, months, rate_bp, method, fee_minor, first_statement, billed_through, created_at)
       VALUES ('p2', 'card', 'phone', 300000, 6, 0, 'reducing', 0, '2027-01-03', '', '2026-11-20T00:00:00.000Z')`,
    );
    await reloadAfterWrites(page, '/accounts');
    await waitForDB(page);

    const summary = page.getByRole('button', { name: /^Instalment plans/ });
    await expect(summary).toContainText('1 running · ₹11,000.00 still owed · ₹1,000.00 a month · last plan finishes Oct 2027');
    // Under the cards' total: the part of it that's plans, not more debt.
    await expect(page.getByRole('button', { name: /of which ₹11,000\.00 in instalment plans/ })).toBeVisible();

    // The summary follows the filters: not with Cash picked.
    await page.getByRole('group', { name: 'Type' }).getByRole('button', { name: 'Cash', exact: true }).click();
    await expect(summary).toHaveCount(0);
    await page.getByRole('group', { name: 'Type' }).getByRole('button', { name: 'All', exact: true }).click();

    await summary.click();
    const dialog = page.getByRole('dialog', { name: 'Instalment plans' });
    await expect(dialog).toContainText('Still owed₹11,000.00');
    await expect(dialog).toContainText('Starting later');
    await expect(dialog).toContainText('Starts with its entry on');
    await expect(dialog).toContainText('₹12,000.00 borrowed in all');
    await dialog.getByRole('button', { name: /Laptop · Mashreq/ }).click();
    await expect(dialog).toContainText('Instalments · 1 of 12');
    await expect(dialog.locator('tbody tr')).toHaveCount(12);
    await expect(dialog).toContainText('No interest');

    // Settle the rest: the next statement bills it all, and the plan stops running.
    await dialog.getByRole('button', { name: 'Settle the rest…' }).click();
    await dialog.getByRole('button', { name: 'Settle', exact: true }).click();
    // It stays where it was, billing the rest in one go on the next statement.
    await expect(dialog).toContainText('Instalments · settled');
    await expect(dialog).toContainText('₹11,000.00 left, billed in full on the Dec 3, 2026 statement');
    await dialog.getByRole('button', { name: 'Open the entry' }).click();
    await expect(page.getByRole('dialog').first()).toContainText('Instalments · settled');
  });
});
