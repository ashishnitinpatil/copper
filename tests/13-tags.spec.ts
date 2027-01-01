import { test, expect, type Page } from '@playwright/test';
import { appSql, resetAndLoad, waitForDB } from './helpers';

// Adds an expense through the quick-entry keypad: type each digit, then tap the
// category tile to commit.
async function addExpense(page: Page, digits: string, category: RegExp) {
  await page.goto('/add');
  await waitForDB(page);
  for (const d of digits) {
    await page.getByRole('button', { name: d, exact: true }).click();
  }
  await page.getByRole('button', { name: category }).click();
  await page.waitForTimeout(800);
}

test.describe('Tags', () => {
  test.beforeEach(async ({ page }) => {
    await resetAndLoad(page, '/tags');
    await waitForDB(page);
  });

  test('create a tag and see it listed', async ({ page }) => {
    // Empty: one way in, not two.
    await expect(page.getByRole('button', { name: 'New tag' })).toHaveCount(1);
    await page.getByRole('button', { name: 'New tag' }).click();
    await expect(page.getByRole('heading', { name: 'New tag' })).toBeVisible();

    await page.getByLabel('Name').fill('Goa trip');
    await page.getByRole('button', { name: 'Create', exact: true }).click();

    await expect(page.getByRole('heading', { name: 'New tag' })).not.toBeVisible();
    await expect(page.getByText('Goa trip')).toBeVisible();
  });

  test('assign a tag to a transaction via select mode', async ({ page }) => {
    // Need a transaction to tag.
    await addExpense(page, '750', /Groceries/);

    // Create the tag.
    await page.goto('/tags');
    await waitForDB(page);
    await page.getByRole('button', { name: 'New tag' }).first().click();
    await page.getByLabel('Name').fill('Goa trip');
    await page.getByRole('button', { name: 'Create', exact: true }).click();
    await expect(page.getByRole('heading', { name: 'New tag' })).not.toBeVisible();

    // Tag the transaction in bulk-select mode.
    await page.goto('/transactions');
    await waitForDB(page);
    await page.getByRole('button', { name: 'Select' }).click();
    await page.locator('main li', { hasText: 'Groceries' }).first().click();
    await expect(page.getByText(/1 selected/)).toBeVisible();
    // The floating toolbar shows a pill per tag; click ours to assign immediately.
    await page.getByRole('button', { name: /Goa trip/ }).click();
    await page.waitForTimeout(500);
    await page.getByRole('button', { name: 'Done' }).click();

    // The tag's detail/list now reflects the tagged spend.
    await page.goto('/tags');
    await waitForDB(page);
    await page.getByText('Goa trip').click();
    await expect(page.getByText('₹750.00').first()).toBeVisible();
  });

  const day = (n: number) => {
    const d = new Date();
    d.setDate(d.getDate() + n);
    return `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}-${String(d.getDate()).padStart(2, '0')}`;
  };
  const links = (page: Page) =>
    appSql(page, 'SELECT t.note, g.name FROM transaction_tags l JOIN transactions t ON t.id = l.transaction_id JOIN tags g ON g.id = l.tag_id ORDER BY t.note, g.name');
  /** A tag, and entries straight into the book: [id, note, amount, kind, date, recurring rule]. */
  const seed = async (page: Page, dates: [string, string] | null, entries: [string, string, number, string, string, string?][], tagged: string[] = []) => {
    await appSql(page, `INSERT INTO tags (id, name, currency, starts_on, ends_on, budget_minor, created_at) VALUES ('goa', 'Goa trip', 'INR', ${dates ? `'${dates[0]}', '${dates[1]}'` : 'NULL, NULL'}, 100000, 'x')`);
    for (const [id, note, amount, kind, on, rule] of entries) {
      await appSql(page, `INSERT INTO transactions (id, account_id, amount_minor, kind, occurred_on, note, recurring_id, created_at) SELECT '${id}', id, ${amount}, '${kind}', '${on}', '${note}', ${rule ? `'${rule}'` : 'NULL'}, 'x' FROM accounts LIMIT 1`);
    }
    for (const id of tagged) await appSql(page, `INSERT INTO transaction_tags (transaction_id, tag_id, created_at) VALUES ('${id}', 'goa', 'x')`);
    await page.reload();
    await waitForDB(page);
  };

  test('a tag made while adding stays on, in view, and undo takes the entry and its tag', async ({ page }) => {
    await page.goto('/add');
    await waitForDB(page);
    const tags = page.getByRole('group', { name: 'Tags' });
    await tags.getByRole('button', { name: 'Tag' }).click();
    await page.getByLabel('New tag’s name').fill('Goa trip');
    await page.getByLabel('New tag’s name').press('Enter');
    const chosen = tags.getByRole('button', { name: 'Tags: Goa trip' });
    await expect(chosen).toBeVisible();

    await page.getByLabel('Note', { exact: true }).fill('Taxi');
    await page.keyboard.press('Tab');
    await page.getByRole('button', { name: '5', exact: true }).click();
    await page.getByRole('button', { name: /^Transport/ }).click();
    await expect(page.getByText(/Transport.*· Goa trip/)).toBeVisible();
    await expect(chosen).toBeVisible();
    expect(await links(page)).toEqual([['Taxi', 'Goa trip']]);

    // The same name again is the same tag.
    await chosen.click();
    await tags.getByRole('button', { name: 'New tag' }).click();
    await page.getByLabel('New tag’s name').fill('goa TRIP');
    await page.getByLabel('New tag’s name').press('Enter');
    await expect(chosen).toBeVisible();
    expect(await appSql(page, 'SELECT COUNT(*) FROM tags')).toEqual([[1]]);

    await chosen.click();
    await tags.getByRole('button', { name: 'Goa trip', exact: true }).click();
    await expect(chosen).toHaveCount(0);
    await page.keyboard.press('Control+z');
    await expect.poll(() => appSql(page, 'SELECT COUNT(*) FROM transactions')).toEqual([[0]]);
  });

  test('on a phone, a chosen tag leaves the category button in view', async ({ page }) => {
    await seed(page, null, []);
    await page.setViewportSize({ width: 390, height: 844 });
    await page.goto('/add');
    await waitForDB(page);
    const inView = async () => {
      const button = (await page.getByRole('button', { name: 'Type an amount' }).boundingBox())!;
      const nav = (await page.locator('nav:visible').last().boundingBox())!;
      expect(button.y + button.height / 2).toBeLessThan(nav.y);
    };
    await inView();
    await page.getByRole('group', { name: 'Tags' }).getByRole('button', { name: 'Tag' }).click();
    await page.getByRole('button', { name: 'Goa trip' }).click();
    await expect(page.getByRole('button', { name: 'Tags: Goa trip' })).toBeVisible();
    await inView();
  });

  test('a repeating entry tags everything it adds, from Add and from its own form', async ({ page }) => {
    await seed(page, null, []);
    await page.goto('/add');
    await waitForDB(page);
    await page.getByRole('group', { name: 'Tags' }).getByRole('button', { name: 'Tag' }).click();
    await page.getByRole('button', { name: 'Goa trip' }).click();
    await page.getByLabel('Note', { exact: true }).fill('Locker');
    await page.getByLabel('Repeat').selectOption({ label: 'Repeats daily' });
    await page.keyboard.press('Tab');
    await page.getByRole('button', { name: '5', exact: true }).first().click();
    await page.getByRole('button', { name: /^Transport/ }).click();
    await expect.poll(() => links(page)).toEqual([['Locker', 'Goa trip']]);

    // Undo takes the lot, its tag included.
    await page.keyboard.press('Control+z');
    await expect.poll(() => appSql(page, 'SELECT (SELECT COUNT(*) FROM recurring_rules), (SELECT COUNT(*) FROM transaction_tags)')).toEqual([[0, 0]]);
    const rule = (id: string, note: string, ask: boolean) =>
      appSql(page, `INSERT INTO recurring_rules (id, template_json, rrule, next_run_on, created_at) SELECT '${id}', json_object('account_id', id, 'category_id', (SELECT id FROM categories WHERE name = 'Transport'), 'amount_minor', 500, 'kind', 'expense', 'note', '${note}', 'ask', json('${ask}'), 'tags', json('["goa","gone"]')), 'FREQ=DAILY;INTERVAL=1', '${day(0)}', 'x' FROM accounts LIMIT 1`);
    await rule('r1', 'Locker', false);
    await rule('r2', 'Cook', true);

    // The next one, added when its day comes.
    await page.goto('/dashboard');
    await page.waitForFunction(() => '__copperDb' in window);
    await expect.poll(() => links(page)).toEqual([['Locker', 'Goa trip']]);
    // One that asks first, once it's added.
    const cook = page.locator('li', { hasText: 'Cook' }).first();
    await cook.getByRole('button', { name: 'Add', exact: true }).click();
    await cook.getByRole('button', { name: 'Save' }).click();
    await expect.poll(() => links(page)).toEqual([['Cook', 'Goa trip'], ['Locker', 'Goa trip']]);

    await page.goto('/transactions?view=recurring');
    await waitForDB(page);
    await page.locator('main li', { hasText: 'Locker' }).getByRole('button').click();
    const tag = page.getByRole('dialog').getByRole('button', { name: 'Goa trip' });
    await expect(tag).toHaveAttribute('aria-pressed', 'true');
    await tag.click();
    await page.getByRole('dialog').getByRole('button', { name: 'Save' }).click();
    await expect.poll(async () => JSON.parse(String(((await appSql(page, "SELECT template_json FROM recurring_rules WHERE id = 'r1'")) as string[][])[0][0])).tags).not.toContain('goa');
    // Ones already added keep theirs.
    expect(await links(page)).toEqual([['Cook', 'Goa trip'], ['Locker', 'Goa trip']]);
  });

  test('a new tag typed but not confirmed still goes on the entry; an archived one doesn’t', async ({ page }) => {
    await page.goto('/add');
    await waitForDB(page);
    await page.getByRole('button', { name: '5', exact: true }).click();
    await page.getByRole('group', { name: 'Tags' }).getByRole('button', { name: 'Tag' }).click();
    await page.getByLabel('New tag’s name').fill('Goa trip');
    await page.getByRole('button', { name: /^Transport/ }).click();
    await expect.poll(() => links(page)).toEqual([[null, 'Goa trip']]);

    await page.goto('/add/several');
    await waitForDB(page);
    await page.getByLabel('Amount, row 1').fill('10');
    await page.getByLabel('Category, row 1').selectOption({ index: 1 });
    await page.getByRole('group', { name: 'Tags' }).getByRole('button', { name: 'Tag' }).click();
    await page.getByRole('button', { name: 'Goa trip' }).click();
    await expect(page.getByRole('button', { name: 'Tags: Goa trip' })).toBeVisible();
    await appSql(page, "UPDATE tags SET archived_at = 'x'");
    await page.reload();
    await waitForDB(page);
    await expect(page.getByLabel('Account, row 1')).toHaveValue(/./);
    await page.getByRole('button', { name: 'Add 1 entry' }).click();
    await expect(page.getByText('Added 1 entry.')).toBeVisible();
    expect(await links(page)).toHaveLength(1);
  });

  test('a trip’s entries are picked from a list, with rent and salary left unticked', async ({ page }) => {
    await seed(page, [day(-5), day(-2)], [
      ['a', 'Hotel', -50000, 'expense', day(-4)],
      ['b', 'Dinner', -20000, 'expense', day(-3)],
      ['c', 'Rent', -900000, 'expense', day(-3), 'rule'],
      ['d', 'Salary', 5000000, 'income', day(-3)],
      ['plan:x:1', 'Interest 1/12', -900, 'expense', day(-3)],
    ]);
    await page.getByText('Goa trip').click();
    await expect(page.getByText('2 entries from these dates don’t have this tag.')).toBeVisible();
    await page.getByRole('button', { name: 'Choose' }).click();
    const dialog = page.getByRole('dialog');
    await expect(dialog.getByRole('checkbox')).toHaveCount(5);
    await expect(dialog.getByRole('checkbox', { checked: true })).toHaveCount(2);
    await dialog.getByRole('checkbox', { name: /Dinner/ }).uncheck();
    await dialog.getByRole('button', { name: 'Tag 1 entry' }).click();
    await expect.poll(() => links(page)).toEqual([['Hotel', 'Goa trip']]);
    await expect(page.getByText('₹500.00 left of ₹1,000.00')).toBeVisible();
  });

  test('later entries and transfers don’t count as spent; entries open, and Back returns', async ({ page }) => {
    await seed(page, null, [
      ['a', 'Hotel', -50000, 'expense', day(-4)],
      ['b', 'Flight home', -30000, 'expense', day(3)],
      ['c', 'Cash out', -10000, 'transfer', day(-4)],
    ], ['a', 'b', 'c']);
    await expect(page.getByText('₹500.00 left')).toBeVisible();
    await page.getByText('Goa trip').click();
    await expect(page.getByText('1 entry dated after today, not counted yet')).toBeVisible();
    await expect(page.getByText('3 entries')).toBeVisible();
    await expect(page.getByText('Nothing tagged yet')).toHaveCount(0);
    await page.getByRole('link', { name: /Hotel/ }).click();
    await expect(page.getByRole('dialog').getByLabel('Amount')).toHaveValue('500');
    await page.keyboard.press('Escape');
    await page.goBack();
    await expect(page.getByRole('heading', { name: 'Goa trip' })).toBeVisible();
    await page.goBack();
    await expect(page.getByRole('heading', { name: 'Tags', exact: true })).toBeVisible();
  });

  test('archived tags can be restored, and names and dates are checked', async ({ page }) => {
    await seed(page, [day(-5), day(-2)], []);
    await page.getByText('Goa trip').click();
    await page.getByRole('button', { name: 'Edit' }).click();
    await page.getByRole('button', { name: 'Archive' }).click();
    await expect(page.getByRole('heading', { name: 'Tags', exact: true })).toBeVisible();
    await page.getByRole('button', { name: 'Restore Goa trip' }).click();
    await expect(page.getByRole('heading', { name: 'Archived' })).toHaveCount(0);

    await page.getByRole('button', { name: 'New tag' }).click();
    const dialog = page.getByRole('dialog');
    await dialog.getByLabel('Name').fill('goa trip ');
    await expect(dialog.getByText('You already have a tag called goa trip.')).toBeVisible();
    await expect(dialog.getByRole('button', { name: 'Create', exact: true })).toBeDisabled();
    await dialog.getByLabel('Name').fill('Wedding');
    await dialog.getByLabel('Budget').fill('abc');
    await expect(dialog.getByText('The budget needs to be an amount more than 0.')).toBeVisible();
    await dialog.getByLabel('Budget').fill('');
    await expect(dialog.getByRole('button', { name: 'Create', exact: true })).toBeEnabled();
  });

  test('Add several puts a tag on every row', async ({ page }) => {
    await seed(page, null, []);
    await page.goto('/add/several');
    await waitForDB(page);
    for (const [row, note] of [[1, 'Hotel'], [2, 'Lunch']] as const) {
      if (row === 2) await page.getByRole('button', { name: 'Add a row' }).click();
      await page.getByLabel(`Amount, row ${row}`).fill('10');
      await page.getByLabel(`Category, row ${row}`).selectOption({ index: 1 });
      await page.getByLabel(`Note, row ${row}`).fill(note);
    }
    await page.getByRole('group', { name: 'Tags' }).getByRole('button', { name: 'Tag' }).click();
    await page.getByRole('button', { name: 'Goa trip' }).click();
    await page.getByRole('button', { name: 'Add 2 entries' }).click();
    await expect(page.getByText('Added 2 entries.')).toBeVisible();
    expect(await links(page)).toEqual([['Hotel', 'Goa trip'], ['Lunch', 'Goa trip']]);
    await page.keyboard.press('Control+z');
    await expect.poll(() => appSql(page, 'SELECT COUNT(*) FROM transactions')).toEqual([[0]]);
  });
});
