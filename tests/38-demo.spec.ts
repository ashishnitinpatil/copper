import { test, expect, chromium } from '@playwright/test';
import { appSql, resetAndLoad, waitForDB } from './helpers';

const bar = { name: 'Demo' };

test('the sample opens from the home page, shows what Copper does, and keeps nothing', async ({ page }) => {
  await page.goto('/');
  await page.getByRole('link', { name: 'Try the demo' }).click();
  await expect(page).toHaveURL(/\/dashboard$/);
  await expect(page.getByRole('region', bar)).toContainText('nothing is saved');
  const main = page.locator('main');
  // A card bill and a bill that asks first are waiting; both currencies show.
  await expect(main.getByText('Water bill')).toBeVisible();
  await expect(main.getByText(/^Due in \d days/)).toBeVisible();
  await expect(main.getByText(/^€/).first()).toBeVisible();
  await expect(main.getByText('Welcome to Copper')).toHaveCount(0);

  await page.getByRole('link', { name: 'Accounts', exact: true }).first().click();
  await expect(main.getByText(/^2 running · /)).toBeVisible();
  await page.getByRole('link', { name: 'Activity', exact: true }).first().click();
  await expect(main.getByText('Sam', { exact: true }).first()).toBeVisible();

  await page.getByRole('link', { name: 'Tags', exact: true }).first().click();
  await expect(main.getByText('€53.50 left')).toBeVisible();

  // Nothing of theirs to undo yet; what they do can be.
  const entries = async () => ((await appSql(page, 'SELECT COUNT(*) FROM transactions')) as number[][])[0][0];
  const before = await entries();
  await page.keyboard.press('Control+z');
  await expect(page.getByRole('status').filter({ hasText: 'Nothing to undo' })).toBeVisible();
  await page.getByRole('link', { name: 'Budgets', exact: true }).first().click();
  await page.getByRole('button', { name: 'Edit budget for Groceries' }).click();
  await page.getByRole('button', { name: 'Remove', exact: true }).click();
  const groceries = main.getByRole('button', { name: 'Edit budget for Groceries' });
  await expect(groceries).toHaveCount(0);
  await page.keyboard.press('Control+z');
  await expect(groceries).toBeVisible();
  await appSql(page, "DELETE FROM transactions WHERE id = 's0'");
  expect(await entries()).toBe(before - 1);
  // A refresh stays in the sample, as it was.
  await page.reload();
  await expect(page.getByRole('region', bar)).toBeVisible();
  expect(await entries()).toBe(before);

  // A repeating entry can be changed like any other.
  await page.goto('/transactions?view=recurring');
  await main.locator('li', { hasText: 'Water bill' }).getByRole('button').click();
  await expect(page.getByRole('dialog').getByLabel('Amount')).toHaveValue('42');
  await page.keyboard.press('Escape');

  // Off in the sample: anything that would reach Google, a file or the person's own data.
  await page.goto('/settings');
  await expect(main.getByText(/they’re off in the demo/)).toBeVisible();
  await expect(page.getByRole('button', { name: 'Connect' })).toHaveCount(0);
  await page.getByRole('tab', { name: 'Your data' }).click();
  await expect(main.getByText(/they’re off in the demo/)).toBeVisible();
  await expect(page.getByRole('button', { name: /Erase/ })).toHaveCount(0);

  // On to their own, which starts empty, with nothing left behind.
  await page.getByRole('button', { name: 'Start my own' }).click();
  await expect(page.getByRole('button', { name: 'Start tracking' })).toBeVisible();
  expect(await page.evaluate(() => [Object.keys(localStorage), Object.keys(sessionStorage)].flat().filter((k) => /demo|returning|dismissed|kept/.test(k)))).toEqual([]);
  await page.getByRole('button', { name: 'Start tracking' }).click();
  await expect(page).toHaveURL(/\/add$/);
  await expect(page.getByRole('region', bar)).toHaveCount(0);
  expect(await entries()).toBe(0);
});

test('someone with a book of their own can look at the sample, and theirs is untouched', async ({ page, context }) => {
  await resetAndLoad(page, '/dashboard');
  await waitForDB(page);
  await appSql(page, "INSERT INTO accounts (id, name, type, currency, created_at) VALUES ('mine', 'My own bank', 'bank', 'INR', '2026-01-01')");
  const stored = () => page.evaluate(() => JSON.stringify(Object.entries(localStorage).filter(([k]) => !k.startsWith('copper-kept')).sort()));
  const before = await stored();

  const sample = await context.newPage();
  await sample.goto('/demo');
  await expect(sample.getByRole('region', bar)).toBeVisible();
  await sample.goto('/accounts');
  await expect(sample.locator('main').getByText('Car loan')).toBeVisible();
  await expect(sample.getByText('My own bank')).toHaveCount(0);
  await sample.goto('/settings#preferences');
  await sample.getByRole('button').filter({ hasText: 'Slate' }).click();
  await expect(sample.locator('html')).toHaveAttribute('data-theme', 'slate');

  expect(await stored()).toBe(before);
  await page.reload();
  await expect(page.getByText('My own bank').first()).toBeVisible();
  expect(await appSql(page, 'SELECT name FROM accounts ORDER BY name')).toEqual([['Cash'], ['My own bank']]);

  await sample.getByRole('button', { name: 'Back to my own' }).click();
  await expect(sample).toHaveURL(/\/dashboard$/);
  await expect(sample.getByText('My own bank').first()).toBeVisible();
});

test('erasing this device in another tab isn’t held up by the sample', async ({ page, context }) => {
  await resetAndLoad(page, '/settings#data');
  await waitForDB(page);
  const sample = await context.newPage();
  await sample.goto('/demo');
  await expect(sample.getByRole('region', bar)).toBeVisible();
  await page.evaluate(async () => {
    const { requestLocalReset } = await import('/src/db/client.ts' as string);
    requestLocalReset();
  });
  await expect(page.getByRole('button', { name: 'Start tracking' })).toBeVisible({ timeout: 15000 });
  await expect(sample).toHaveURL(/\/$/);
});

test('an invite opened in a tab showing the sample goes to the person’s own Copper', async ({ page }) => {
  await page.goto('/demo');
  await expect(page.getByRole('region', bar)).toBeVisible();
  await page.goto('/join/abc123');
  await expect(page).toHaveURL(/\/welcome$/);
  await expect(page.getByRole('region', bar)).toHaveCount(0);
});

test('Back from the sample, then a refresh, is still the person’s own Copper', async () => {
  // Playwright turns off the browser's memory of pages gone back to, and its
  // cut-down browser hasn't got one; people's browsers do.
  const browser = await chromium.launch({ channel: 'chromium', ignoreDefaultArgs: ['--disable-back-forward-cache'] });
  try {
    const page = await (await browser.newContext({ serviceWorkers: 'block' })).newPage();
    // The production build: the dev server's live connection keeps pages out of that memory.
    await page.goto('http://localhost:4188/');
    await page.evaluate(() => {
      window.addEventListener('pageshow', (e) => ((window as { cameBack?: boolean }).cameBack = e.persisted));
    });
    await page.getByRole('link', { name: 'Try the demo' }).click();
    await expect(page.getByRole('region', bar)).toBeVisible();
    // A page brought back from memory doesn't load again, so there's no load to wait for.
    await page.goBack({ waitUntil: 'commit' });
    await expect(page.getByRole('link', { name: 'Try the demo' })).toBeVisible();
    expect(await page.evaluate(() => (window as { cameBack?: boolean }).cameBack)).toBe(true);
    await page.getByRole('link', { name: 'Get started' }).first().click();
    await page.getByRole('button', { name: 'Start tracking' }).click();
    await expect(page).toHaveURL(/\/add$/);
    await page.reload();
    await expect(page.getByRole('heading', { name: 'Add transaction' })).toBeVisible();
    await expect(page.getByRole('region', bar)).toHaveCount(0);
  } finally {
    await browser.close();
  }
});

for (const day of ['2027-01-03', '2027-01-21', '2027-01-31', '2027-02-28', '2028-02-29', '2027-03-01']) {
  test(`the sample holds together on ${day}`, async ({ page }) => {
    await page.clock.setFixedTime(new Date(`${day}T10:00:00`));
    await page.goto('/demo/');
    await expect(page.getByRole('region', bar)).toBeVisible();
    await expect(page.locator('main').getByText(/^Due in \d days/)).toBeVisible();
    // Nothing ahead of its day, no bill left unpaid but the latest, and the month under way.
    const [[future, thisMonth]] = (await appSql(
      page,
      `SELECT SUM(occurred_on > '${day}'), SUM(occurred_on >= '${day.slice(0, 8)}01') FROM transactions`,
    )) as number[][];
    expect(future).toBe(0);
    expect(thisMonth).toBeGreaterThan(7);
    await expect(page.locator('main').getByText(/overdue/i)).toHaveCount(0);
  });
}
