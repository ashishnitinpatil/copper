import { test, expect, type Page } from '@playwright/test';
import { appSql, reloadAfterWrites, resetAndLoad, waitForDB } from './helpers';

test.describe('Dashboard', () => {
  test('shows account balances on fresh install', async ({ page }) => {
    await resetAndLoad(page, '/dashboard');
    await waitForDB(page);

    await expect(page.locator('main').getByText('Cash', { exact: true }).first()).toBeVisible();
    await expect(page.locator('main').getByText('₹0.00').first()).toBeVisible();
  });

  test('lists a few accounts and links to all of them', async ({ page }) => {
    await resetAndLoad(page, '/accounts');
    await waitForDB(page);
    for (const name of ['Wallet 1', 'Wallet 2', 'Wallet 3', 'Wallet 4', 'Wallet 5', 'Wallet 6']) {
      await page.getByRole('button', { name: '+ New account' }).click();
      await page.getByLabel('Name', { exact: true }).fill(name);
      await page.getByRole('button', { name: 'Create' }).click();
      await expect(page.getByText(name, { exact: true }).first()).toBeVisible();
    }

    await page.getByRole('link', { name: 'Dashboard', exact: true }).first().click();
    const card = page.getByRole('heading', { name: 'Accounts', exact: true }).locator('xpath=../..');
    await card.getByRole('link', { name: 'All 7 accounts →' }).click();
    await expect(page).toHaveURL(/\/accounts/);
  });

  test('shows recent transactions after adding entries', async ({ page }) => {
    await resetAndLoad(page, '/add');
    await waitForDB(page);

    for (const ch of '150') {
      await page.getByRole('button', { name: ch, exact: true }).click();
    }
    await page.getByRole('button', { name: /Groceries/ }).click();
    await page.waitForTimeout(500);

    await page.getByRole('link', { name: 'Dashboard', exact: true }).first().click();
    await page.waitForTimeout(500);

    await expect(page.getByText('Groceries').first()).toBeVisible();
    await expect(page.getByText('Recent transactions')).toBeVisible();
  });

  test('account balance updates after expense', async ({ page }) => {
    await resetAndLoad(page, '/add');
    await waitForDB(page);

    for (const ch of '1000') {
      await page.getByRole('button', { name: ch, exact: true }).click();
    }
    await page.getByRole('button', { name: /Rent/ }).click();
    await page.waitForTimeout(500);

    await page.getByRole('link', { name: 'Dashboard', exact: true }).first().click();
    await page.waitForTimeout(500);

    await expect(page.locator('main').getByText('−₹1,000.00').first()).toBeVisible();
  });

  test('at a glance sums this month, splits by category and switches period', async ({ page }) => {
    await resetAndLoad(page, '/add');
    await waitForDB(page);
    for (const [amount, category] of [['300', /Groceries/], ['100', /Transport/]] as const) {
      for (const ch of amount) await page.getByRole('button', { name: ch, exact: true }).click();
      await page.getByRole('button', { name: category }).first().click();
      await page.waitForTimeout(400);
    }

    await page.getByRole('link', { name: 'Dashboard', exact: true }).first().click();
    const glance = page.getByText('At a glance').locator('xpath=../..');
    await expect(glance.getByText('₹400.00').first()).toBeVisible();
    await expect(glance.getByText('75%')).toBeVisible();
    await expect(glance.getByText('25%')).toBeVisible();
    await expect(glance.getByText(/Nothing spent this time last month/)).toBeVisible();

    await glance.getByRole('button', { name: 'Last month' }).click();
    await expect(glance.getByText('No spending in this period yet.')).toBeVisible();
    await glance.getByRole('button', { name: 'All time' }).click();
    await expect(glance.getByText(/a month on average/)).toBeVisible();
  });
});

test.describe('Dashboard, kept short', () => {
  test('one currency: its account count sits on the balance heading’s line', async ({ page }) => {
    await resetAndLoad(page, '/dashboard');
    await waitForDB(page);
    const heading = page.getByText('Total balance', { exact: true }).locator('..');
    await expect(heading).toContainText(/\d+ accounts? · [A-Z]{3}/);
  });

  async function busyMonth(page: import('@playwright/test').Page) {
    await page.clock.setFixedTime(new Date('2026-12-15T09:00:00'));
    await resetAndLoad(page, '/dashboard');
    await waitForDB(page);
    const [[cash]] = (await appSql(page, "SELECT id FROM accounts WHERE name = 'Cash'")) as string[][];
    const cats = (await appSql(
      page,
      "SELECT name, id FROM categories WHERE name IN ('Groceries', 'Transport', 'Rent', 'Bills & Utilities', 'Shopping') AND kind = 'expense'",
    )) as [string, string][];
    const id = Object.fromEntries(cats);
    // Spent this month, and each one's budget: Groceries over, Rent nearly, the rest easy.
    const plan: [string, number, number][] = [
      ['Groceries', 1_200_00, 1_000_00],
      ['Rent', 950_00, 1_000_00],
      ['Transport', 100_00, 1_000_00],
      ['Bills & Utilities', 50_00, 1_000_00],
      ['Shopping', 20_00, 1_000_00],
    ];
    for (const [i, [name, spent, budget]] of plan.entries()) {
      await appSql(
        page,
        "INSERT INTO transactions (id, account_id, category_id, amount_minor, kind, occurred_on, note, created_at) VALUES (?, ?, ?, ?, 'expense', ?, ?, '2026-12-01')",
        [`t${i}`, cash, id[name], -spent, `2026-12-0${i + 1}`, `${name} entry`],
      );
      await appSql(
        page,
        "INSERT INTO budgets (id, category_id, period, amount_minor, currency, starts_on, created_at) VALUES (?, ?, 'monthly', ?, 'INR', '2026-01-01', '2026-01-01')",
        [`b${i}`, id[name], budget],
      );
    }
    for (let i = 0; i < 4; i++) {
      await appSql(
        page,
        "INSERT INTO transactions (id, account_id, amount_minor, kind, occurred_on, note, created_at) VALUES (?, ?, -100, 'expense', '2026-12-10', ?, '2026-12-10')",
        [`x${i}`, cash, `Extra ${i}`],
      );
    }
    await reloadAfterWrites(page, '/dashboard');
    await waitForDB(page);
  }

  test('budgets: the closest to their limit, every one over, and a link to the rest', async ({ page }) => {
    await busyMonth(page);
    const card = page.getByRole('heading', { name: /^Budgets/ }).locator('xpath=../..');
    await expect(card.getByRole('heading')).toContainText('1 over');
    await expect(card.locator('.space-y-3 > div')).toHaveText([/Groceries/, /Rent/, /Transport/]);
    await card.getByRole('link', { name: 'All 5 budgets' }).click();
    await expect(page).toHaveURL(/\/budgets/);
  });

  test('on a phone: no donut, the top three categories, five recent entries', async ({ page }) => {
    await busyMonth(page);
    await page.setViewportSize({ width: 390, height: 844 });
    const glance = page.getByRole('heading', { name: 'At a glance' }).locator('xpath=../..');
    await expect(glance.getByText('Groceries', { exact: true })).toBeVisible();
    await expect(glance.getByRole('img', { name: 'Spending by category' })).toBeHidden();
    await expect(glance.getByRole('button', { name: /Shopping/ })).toBeHidden();
    const recent = page.getByRole('heading', { name: 'Recent transactions' }).locator('xpath=../..');
    await expect(recent.locator('div.py-2\\.5:visible')).toHaveCount(5);

    await page.setViewportSize({ width: 1280, height: 800 });
    await expect(recent.locator('div.py-2\\.5:visible')).toHaveCount(8);
    await expect(glance.getByRole('button', { name: /Shopping/ })).toBeVisible();
  });
});

// The kept copy's storage key carries an id of the tables' layout; find it by name.
const keptKey = (page: Page, name: string) =>
  page.evaluate((n) => Object.keys(localStorage).find((k) => k.startsWith('copper-kept:') && k.endsWith(`:${n}`)) ?? null, name);
const bigBalance = (page: Page) => page.locator('main .font-display.text-3xl.whitespace-nowrap').first();

test('the balance shows at once from the last visit, pulsing, until it is counted again', async ({ page }) => {
  await resetAndLoad(page, '/dashboard');
  await waitForDB(page);
  await appSql(page, "UPDATE accounts SET opening_balance_minor = 123400 WHERE name = 'Cash'");
  await reloadAfterWrites(page, '/dashboard');
  await waitForDB(page);
  await expect(bigBalance(page)).toHaveText('₹1,234.00');
  // Kept on the device for next time.
  await expect.poll(() => keptKey(page, 'account-balances')).not.toBeNull();
  const key = (await keptKey(page, 'account-balances'))!;
  expect(await page.evaluate((k) => localStorage.getItem(k), key)).toContain('123400');

  // Pretend last visit saw a different balance, and watch what the next open paints.
  await page.evaluate((k) => localStorage.setItem(k, localStorage.getItem(k)!.replace('123400', '999900')), key);
  await page.addInitScript(() => {
    const seen: { text: string; pulsing: boolean }[] = [];
    (window as unknown as { __seen: typeof seen }).__seen = seen;
    new MutationObserver(() => {
      const el = document.querySelector('main .font-display.text-3xl.whitespace-nowrap');
      if (!el) return;
      const last = seen[seen.length - 1];
      const now = { text: el.textContent ?? '', pulsing: el.className.includes('animate-pulse') };
      if (!last || last.text !== now.text || last.pulsing !== now.pulsing) seen.push(now);
    }).observe(document, { subtree: true, childList: true, characterData: true, attributes: true });
  });
  await page.reload();
  await waitForDB(page);
  await expect(bigBalance(page)).toHaveText('₹1,234.00');
  await expect(bigBalance(page)).not.toHaveClass(/animate-pulse/);
  const seen = await page.evaluate(() => (window as unknown as { __seen: unknown[] }).__seen);
  expect(seen[0]).toEqual({ text: '₹9,999.00', pulsing: true });
  expect(seen[seen.length - 1]).toEqual({ text: '₹1,234.00', pulsing: false });
});

test('a damaged or out-of-date kept copy is ignored', async ({ page }) => {
  await resetAndLoad(page, '/dashboard');
  await waitForDB(page);
  await expect.poll(() => keptKey(page, 'accounts')).not.toBeNull();
  const key = (await keptKey(page, 'accounts'))!;
  // Damaged: not a list.
  await page.evaluate((k) => localStorage.setItem(k, '{"oops":1}'), key);
  // From an older version of Copper, whose tables were laid out differently.
  await page.evaluate(() => localStorage.setItem('copper-kept:old:account-balances', '[{"nope":true}]'));
  await page.reload();
  await waitForDB(page);
  await expect(bigBalance(page)).toHaveText('₹0.00');
  await expect(page.locator('main').getByText('Cash', { exact: true }).first()).toBeVisible();
  // ...and the out-of-date one is cleared away.
  await expect.poll(() => page.evaluate(() => localStorage.getItem('copper-kept:old:account-balances'))).toBeNull();
});

test('balances read ahead by another page are kept for next time too', async ({ page }) => {
  // The Add page reads accounts and balances ahead; the Dashboard then reuses them.
  await resetAndLoad(page, '/add');
  await waitForDB(page);
  await page.evaluate(() => {
    for (const k of Object.keys(localStorage)) if (k.startsWith('copper-kept:')) localStorage.removeItem(k);
  });
  await page.getByRole('link', { name: 'Dashboard' }).first().click();
  await expect(bigBalance(page)).toHaveText('₹0.00');
  await expect.poll(() => keptKey(page, 'account-balances')).not.toBeNull();
  await expect.poll(() => keptKey(page, 'accounts')).not.toBeNull();
});

test('on a phone, the balance’s “?” opens its tip on screen, above the bottom menu', async ({ page }) => {
  await resetAndLoad(page, '/dashboard');
  await waitForDB(page);
  await page.setViewportSize({ width: 375, height: 800 });
  // Let the page finish settling in (its blocks fade and rise when it opens).
  await page.waitForTimeout(800);
  await page.getByRole('button', { name: 'How the balance is calculated' }).click();
  const tip = page.getByRole('tooltip').filter({ hasText: 'Balances count transactions up to today only' });
  await expect(tip).toBeVisible();
  const box = (await tip.boundingBox())!;
  expect(box.y).toBeGreaterThan(0);
  expect(box.y + box.height).toBeLessThanOrEqual(800);
});
