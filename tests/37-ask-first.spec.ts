import { test, expect, type Page } from '@playwright/test';
import { appSql, pickDate, reloadAfterWrites, resetAndLoad, selectCombobox, waitForDB } from './helpers';

// A repeating entry that asks first (a cook's pay, a salary): nothing is added
// by itself; each date waits for Add, with the amount it really was, or Skip.

const rule = (page: Page) =>
  appSql(page, 'SELECT next_run_on, last_run_on, archived_at FROM recurring_rules') as Promise<
    [string, string | null, string | null][]
  >;
const added = (page: Page) =>
  appSql(page, 'SELECT occurred_on, amount_minor FROM transactions WHERE recurring_id IS NOT NULL ORDER BY occurred_on');

test('an entry that asks first waits for Add or Skip, on the Dashboard and in Transactions', async ({ page }) => {
  await page.clock.setFixedTime(new Date('2026-12-15T09:00:00'));
  await resetAndLoad(page, '/transactions?view=recurring');
  await waitForDB(page);

  // The cook, paid on the 15th, from a month back.
  await page.getByRole('button', { name: '+ New recurring entry' }).click();
  const modal = page.getByRole('dialog', { name: 'New recurring entry' });
  await selectCombobox(modal, 'Paid from', 'Cash');
  await selectCombobox(modal, 'Category', 'Bills & Utilities');
  await modal.getByLabel('Amount', { exact: true }).fill('3000');
  await modal.getByLabel('Note').fill('Cook');
  await pickDate(modal.getByRole('button', { name: /^Date:/ }), '2026-11-15');
  await modal.getByRole('checkbox', { name: /Ask me first/ }).check();
  await modal.getByRole('button', { name: 'Create', exact: true }).click();
  await expect(modal).toBeHidden();
  await expect(page.locator('main li', { hasText: 'Cook' })).toContainText('asks first');
  // Nothing added by itself, though two dates have come.
  expect(await added(page)).toEqual([]);

  // The Dashboard's To do: the earliest date first.
  await page.goto('/dashboard');
  await waitForDB(page);
  const todo = page.getByRole('heading', { name: 'To do', exact: true }).locator('xpath=..');
  const row = todo.locator('li', { hasText: 'Cook' });
  await expect(row).toContainText('Due Nov 15 · 1 more waiting');
  // It paid a little more that month.
  await row.getByRole('button', { name: 'Add', exact: true }).click();
  await row.getByLabel('Amount for Bills & Utilities').fill('3200');
  await row.getByRole('button', { name: 'Save' }).click();
  await expect(row).toContainText('Due today');
  expect(await added(page)).toEqual([['2026-11-15', -320000]]);

  // This month's isn't needed: skipped, nothing added, on to next month.
  await row.getByRole('button', { name: 'Skip' }).click();
  await expect(page.getByRole('heading', { name: 'To do', exact: true })).toHaveCount(0);
  expect(await added(page)).toEqual([['2026-11-15', -320000]]);
  expect(await rule(page)).toEqual([['2027-01-15', '2026-12-15', null]]);

  // A month on, Transactions has it waiting at the top too; Add keeps the usual amount.
  await page.clock.setFixedTime(new Date('2027-01-16T09:00:00'));
  await reloadAfterWrites(page, '/transactions');
  await waitForDB(page);
  const waiting = page.getByRole('region', { name: 'Waiting for you' });
  await expect(waiting).toContainText('Due Jan 15');
  await waiting.getByRole('button', { name: 'Add', exact: true }).click();
  await waiting.getByRole('button', { name: 'Save' }).click();
  await expect(waiting).toHaveCount(0);
  expect(await added(page)).toEqual([
    ['2026-11-15', -320000],
    ['2027-01-15', -300000],
  ]);
});

test('turned off, it adds its dates by itself again', async ({ page }) => {
  await page.clock.setFixedTime(new Date('2026-12-15T09:00:00'));
  await resetAndLoad(page, '/dashboard');
  await waitForDB(page);
  const [[cash]] = (await appSql(page, "SELECT id FROM accounts WHERE name = 'Cash'")) as string[][];
  const [[transport]] = (await appSql(page, "SELECT id FROM categories WHERE name = 'Transport'")) as string[][];
  await appSql(
    page,
    `INSERT INTO recurring_rules (id, template_json, rrule, next_run_on, created_at) VALUES ('r', ?, ?, '2026-12-15', '2026-12-01')`,
    [
      JSON.stringify({ account_id: cash, category_id: transport, amount_minor: 50000, kind: 'expense', note: 'Driver', ask: true }),
      'DTSTART:20261215T000000Z\nFREQ=MONTHLY;INTERVAL=1',
    ],
  );
  await reloadAfterWrites(page, '/transactions?view=recurring');
  await waitForDB(page);
  expect(await added(page)).toEqual([]);
  await page.locator('main li', { hasText: 'Driver' }).click();
  const modal = page.getByRole('dialog', { name: 'Edit recurring entry' });
  await modal.getByRole('checkbox', { name: /Ask me first/ }).uncheck();
  await modal.getByRole('button', { name: 'Save', exact: true }).click();
  await expect(modal).toBeHidden();
  await expect.poll(() => added(page)).toEqual([['2026-12-15', -50000]]);
});

test('a rule kept with a minus sign shows one, and Add starts from the amount', async ({ page }) => {
  await page.clock.setFixedTime(new Date('2026-12-15T09:00:00'));
  await resetAndLoad(page, '/dashboard');
  await waitForDB(page);
  const [[cash]] = (await appSql(page, "SELECT id FROM accounts WHERE name = 'Cash'")) as string[][];
  await appSql(
    page,
    `INSERT INTO recurring_rules (id, template_json, rrule, next_run_on, created_at) VALUES ('r', ?, ?, '2026-12-13', '2026-12-01')`,
    [
      JSON.stringify({ account_id: cash, category_id: null, amount_minor: -4200, kind: 'expense', note: 'Water bill', ask: true }),
      'DTSTART:20261213T000000Z\nFREQ=MONTHLY;INTERVAL=1',
    ],
  );
  await reloadAfterWrites(page, '/dashboard');
  await waitForDB(page);
  const row = page.locator('li', { hasText: 'Water bill' });
  await expect(row).toContainText('42.00');
  expect(await row.textContent()).not.toMatch(/[−-]{2}|[−-]\s*[−-]/);
  await row.getByRole('button', { name: 'Add', exact: true }).click();
  await expect(row.getByLabel(/^Amount for/)).toHaveValue('42');

  // Waiting, it counts in the forecast as of today.
  await page.goto('/cashflow');
  await waitForDB(page);
  await expect(page.locator('main')).toContainText('Water bill');
});

test('the Add page offers “Ask me first” too: today’s entry goes in, the next dates wait', async ({ page }) => {
  await page.clock.setFixedTime(new Date('2026-12-15T09:00:00'));
  await resetAndLoad(page, '/add');
  await waitForDB(page);
  await page.keyboard.type('3000');
  await page.getByLabel('Repeat', { exact: true }).selectOption({ label: 'Repeats monthly' });
  await page.getByRole('checkbox', { name: 'Ask me first' }).check();
  await page.getByRole('button', { name: /Groceries/ }).click();
  await expect.poll(() => added(page)).toEqual([['2026-12-15', -300000]]);
  const [[tpl, next]] = (await appSql(page, 'SELECT template_json, next_run_on FROM recurring_rules')) as string[][];
  expect(JSON.parse(tpl).ask).toBe(true);
  expect(next).toBe('2027-01-15');

  // A month on, it waits rather than adding itself.
  await page.clock.setFixedTime(new Date('2027-01-16T09:00:00'));
  await page.goto('/dashboard');
  await waitForDB(page);
  await expect(page.locator('li', { hasText: 'Groceries' }).getByRole('button', { name: 'Add', exact: true })).toBeVisible();
  expect(await added(page)).toEqual([['2026-12-15', -300000]]);
});

test('month after month: skip, it comes back, add, skip again; a month-end date keeps its day', async ({ page }) => {
  await page.clock.setFixedTime(new Date('2027-01-31T09:00:00'));
  await resetAndLoad(page, '/dashboard');
  await waitForDB(page);
  const [[cash]] = (await appSql(page, "SELECT id FROM accounts WHERE name = 'Cash'")) as string[][];
  // Rent-like, on the 31st: Jan 31, then Feb 28 (no 31st), then Mar 31.
  await appSql(
    page,
    `INSERT INTO recurring_rules (id, template_json, rrule, next_run_on, created_at) VALUES ('r', ?, ?, '2027-01-31', '2027-01-01')`,
    [
      JSON.stringify({ account_id: cash, category_id: null, amount_minor: 100000, kind: 'expense', note: 'Maid', ask: true }),
      'DTSTART:20270131T000000Z\nFREQ=MONTHLY;INTERVAL=1;BYMONTHDAY=-1',
    ],
  );
  const row = page.locator('li', { hasText: 'Maid' });
  const month = async (day: string) => {
    await page.clock.setFixedTime(new Date(`${day}T09:00:00`));
    await reloadAfterWrites(page, '/dashboard');
    await waitForDB(page);
  };

  // January: skipped. Nothing added; gone from To do and from the forecast.
  await month('2027-01-31');
  await expect(row).toContainText('Due today');
  await row.getByRole('button', { name: 'Skip' }).click();
  await expect(row).toHaveCount(0);
  expect(await added(page)).toEqual([]);
  expect(await rule(page)).toEqual([['2027-02-28', '2027-01-31', null]]);
  await page.goto('/cashflow');
  await waitForDB(page);
  // Only February's is ahead; the skipped one isn't counted as of today.
  await expect(page.locator('main')).toContainText('MaidFeb 28, 2027');
  await expect(page.locator('main')).not.toContainText('MaidJan 31, 2027');

  // Nothing waits in between.
  await month('2027-02-15');
  await expect(row).toHaveCount(0);

  // February (the 28th): it's back; added with that month's amount.
  await month('2027-02-28');
  await expect(row).toContainText('Due today');
  await row.getByRole('button', { name: 'Add', exact: true }).click();
  await row.getByLabel(/^Amount for/).fill('1250');
  await row.getByRole('button', { name: 'Save' }).click();
  await expect(row).toHaveCount(0);
  expect(await added(page)).toEqual([['2027-02-28', -125000]]);

  // March (the 31st again): skipped; April's is next.
  await month('2027-03-31');
  await expect(row).toContainText('Due today');
  await row.getByRole('button', { name: 'Skip' }).click();
  await expect(row).toHaveCount(0);
  expect(await added(page)).toEqual([['2027-02-28', -125000]]);
  expect(await rule(page)).toEqual([['2027-04-30', '2027-03-31', null]]);

  // Missed April and May: both wait, oldest first; skipping one shows the next.
  await month('2027-05-31');
  await expect(row).toContainText('Due Apr 30 · 1 more waiting');
  await row.getByRole('button', { name: 'Skip' }).click();
  await expect(row).toContainText('Due today');
  await row.getByRole('button', { name: 'Add', exact: true }).click();
  await row.getByRole('button', { name: 'Save' }).click();
  await expect(row).toHaveCount(0);
  expect(await added(page)).toEqual([
    ['2027-02-28', -125000],
    ['2027-05-31', -100000],
  ]);
});
