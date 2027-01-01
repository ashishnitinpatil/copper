import { test, expect } from '@playwright/test';
import { resetAndLoad, waitForDB, selectCombobox } from './helpers';

test.describe('Accounts CRUD', () => {
  test.beforeEach(async ({ page }) => {
    await resetAndLoad(page, '/accounts');
    await waitForDB(page);
  });

  test('create a new bank account', async ({ page }) => {
    await page.getByRole('button', { name: '+ New account' }).click();
    await expect(page.getByRole('heading', { name: 'New account' })).toBeVisible();

    await page.getByLabel('Name').fill('HDFC Savings');
    await page.getByLabel('Type').selectOption('bank');
    // Currency is a searchable Combobox (not a native <select>).
    await selectCombobox(page, 'Currency', 'INR');
    await page.getByLabel('Starting balance', { exact: true }).fill('50000');
    await page.getByRole('button', { name: 'Create' }).click();

    await expect(page.getByText('HDFC Savings')).toBeVisible();
    await expect(page.locator('main .grid').getByText('₹50,000.00')).toBeVisible();
  });

  test('create a credit card account with statement/due day', async ({ page }) => {
    await page.getByRole('button', { name: '+ New account' }).click();
    await page.getByLabel('Name').fill('ICICI Amazon Pay');
    await page.getByLabel('Type').selectOption('credit_card');

    await expect(page.getByText('Billing cycle')).toBeVisible();
    await page.getByLabel('Statement day').fill('15');
    await page.getByLabel('Payment due day').fill('5');
    await page.getByRole('button', { name: 'Create' }).click();

    await expect(page.getByText('ICICI Amazon Pay')).toBeVisible();
    await expect(page.getByText(/Payment due day 5/)).toBeVisible();
  });

  test('a card with a limit shows what is owed and what is left', async ({ page }) => {
    await page.getByRole('button', { name: '+ New account' }).click();
    await page.getByLabel('Name').fill('HDFC Regalia');
    await page.getByLabel('Type').selectOption('credit_card');
    await page.getByRole('textbox', { name: 'Owed' }).fill('5000');
    // Typed key by key, so a decimal survives each keystroke.
    await page.getByLabel('Credit limit').pressSequentially('20000.50');
    await page.getByRole('button', { name: 'Create' }).click();

    const card = page.getByRole('button', { name: /HDFC Regalia/ });
    await expect(card.getByText('Outstanding')).toBeVisible();
    await expect(card.getByText('₹5,000.00')).toBeVisible();
    await expect(card.getByText('Available')).toBeVisible();
    await expect(card.getByText('₹15,000.50')).toBeVisible();
    await expect(page.getByText('25% of limit used', { exact: true })).toBeVisible();
    await page.getByRole('button', { name: 'Why the colours' }).click();
    await expect(page.getByText(/under about 30% is commonly seen as healthy/)).toBeVisible();
    await page.keyboard.press('Escape');

    // Spent past the limit.
    await card.click();
    await expect(page.getByRole('textbox', { name: 'Owed' })).toHaveValue('5000');
    await page.getByRole('textbox', { name: 'Owed' }).fill('21000');
    await page.getByRole('button', { name: 'Save' }).click();
    await expect(card.getByText('Over limit by')).toBeVisible();
    await expect(card.getByText('₹999.50')).toBeVisible();
    await expect(page.getByText('105% of limit used · high use can lower your credit score')).toBeVisible();
  });

  test('edit an existing account', async ({ page }) => {
    await page.getByRole('button', { name: /cash Cash Main/ }).click();
    await expect(page.getByRole('heading', { name: 'Edit account' })).toBeVisible();

    await page.getByLabel('Name').fill('Petty Cash');
    await page.getByRole('button', { name: 'Save' }).click();

    await expect(page.getByText('Petty Cash')).toBeVisible();
  });

  test('groups accounts by what they are', async ({ page }) => {
    // One kind only: no headings.
    await expect(page.locator('main h2')).toHaveCount(0);
    for (const [name, type] of [['Home loan', 'loan'], ['HDFC Savings', 'bank'], ['Amex', 'credit_card'], ['Paytm', 'wallet']]) {
      await page.getByRole('button', { name: '+ New account' }).click();
      await page.getByRole('dialog').getByLabel('Name', { exact: true }).fill(name);
      await page.getByRole('dialog').getByLabel('Type', { exact: true }).selectOption(type);
      await page.getByRole('dialog').getByRole('button', { name: 'Create' }).click();
      await expect(page.getByRole('dialog')).toHaveCount(0);
    }
    // Each heading has what its accounts add up to.
    await expect(page.locator('main h2')).toHaveText([
      'Bank accounts · 1₹0.00',
      'Cash & wallets · 2₹0.00',
      'Credit cards · 1₹0.00',
      'Loans · 1₹0.00',
    ]);
    await expect(page.locator('section', { has: page.getByRole('heading', { name: /Credit cards/ }) }).getByText('Amex')).toBeVisible();
  });

  test('filter out not-counted accounts and change the order', async ({ page }) => {
    await page.getByRole('button', { name: '+ New account' }).click();
    await page.getByLabel('Name').fill('Home loan');
    await page.getByLabel('Type').selectOption('loan');
    await page.getByLabel('Still owed', { exact: true }).fill('500000');
    await page.getByLabel('Include in total balance').uncheck();
    await page.getByRole('button', { name: 'Create' }).click();
    // The first form must be gone, or its Name field is found as well.
    await expect(page.getByRole('dialog')).toHaveCount(0);
    await page.getByRole('button', { name: '+ New account' }).click();
    await page.getByRole('dialog').getByLabel('Name', { exact: true }).fill('Zeta Wallet');
    await page.getByLabel('Starting balance', { exact: true }).fill('100');
    await page.getByRole('button', { name: 'Create' }).click();

    const names = page.locator('main .grid > div > button .text-base');
    const loanCard = page.locator('main .grid > div > button', { hasText: 'Home loan' });
    await expect(loanCard.getByText('not counted')).toBeVisible();

    await page.getByLabel('Show').selectOption('not-counted');
    await expect(names).toHaveText(['Home loan']);
    await page.getByLabel('Show').selectOption('counted');
    await expect(loanCard).toHaveCount(0);
    await page.getByLabel('Show').selectOption('all');

    // A quick filter by type.
    const types = page.getByRole('group', { name: 'Type' });
    await types.getByRole('button', { name: 'Loans' }).click();
    await expect(names).toHaveText(['Home loan']);
    // One kind picked: its heading shows, with the total (not-counted accounts too: they're listed).
    await expect(page.locator('main h2')).toHaveText(['Loans · 1−₹500,000.00']);
    await expect(page.getByRole('heading', { name: /Cash & wallets/ })).toHaveCount(0);
    await types.getByRole('button', { name: 'Cash' }).click();
    await expect(page.locator('main h2')).toHaveText(['Cash & wallets · 2₹100.00']);
    await types.getByRole('button', { name: 'All' }).click();
    await expect(page.getByRole('heading', { name: /Cash & wallets/ })).toBeVisible();

    // Within a group, main stays first and the rest follow the chosen order.
    const everyday = page.locator('section', { has: page.getByRole('heading', { name: /Cash & wallets/ }) });
    const everydayNames = everyday.locator('.grid > div > button .text-base');
    await page.getByRole('button', { name: '+ New account' }).click();
    await page.getByRole('dialog').getByLabel('Name', { exact: true }).fill('Alpha Wallet');
    await page.getByRole('dialog').getByRole('button', { name: 'Create' }).click();
    await page.getByLabel('Order by').selectOption('name');
    await expect(everydayNames).toHaveText(['Cash', 'Alpha Wallet', 'Zeta Wallet']);
    await page.getByLabel('Order by').selectOption('balance');
    await expect(everydayNames).toHaveText(['Cash', 'Zeta Wallet', 'Alpha Wallet']);

    // The order is remembered.
    await page.reload();
    await waitForDB(page);
    await expect(page.getByLabel('Order by')).toHaveValue('balance');
  });

  test('on a phone, an account that is just a balance takes one line', async ({ page }) => {
    await page.setViewportSize({ width: 390, height: 844 });
    const row = page.locator('main .grid > div', { hasText: 'Cash' });
    await expect(row).toContainText('₹0.00');
    await expect(row.getByRole('link', { name: 'Cash transactions' })).toBeVisible();
    await expect(row.getByText('Transactions →')).toHaveCount(0);
    await row.getByRole('link', { name: 'Cash transactions' }).click();
    await expect(page).toHaveURL(/\/transactions\?account=/);
  });

  test('archive an account', async ({ page }) => {
    await page.getByRole('button', { name: '+ New account' }).click();
    await page.getByLabel('Name').fill('Old Wallet');
    await page.getByRole('button', { name: 'Create' }).click();
    await expect(page.getByText('Old Wallet')).toBeVisible();
    // The list can show the new account a moment before the form closes.
    await expect(page.getByRole('dialog')).toHaveCount(0);

    await page.getByText('Old Wallet').click();
    await page.getByRole('button', { name: 'Archive' }).click();

    await expect(page.getByText('Archived')).toBeVisible();
    await expect(page.getByText('Old Wallet')).toBeVisible();
  });

  test('setting an account as main demotes others', async ({ page }) => {
    await page.getByRole('button', { name: '+ New account' }).click();
    await page.getByLabel('Name').fill('Primary Bank');
    await page.getByLabel('Type').selectOption('bank');
    await page.getByLabel(/Main account/).check();
    await page.getByRole('button', { name: 'Create' }).click();

    const mainBadges = page.locator('text=Main');
    await expect(mainBadges).toHaveCount(1);
  });
});
