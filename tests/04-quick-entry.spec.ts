import { test, expect } from '@playwright/test';
import { appSql, resetAndLoad, waitForDB } from './helpers';

test.describe('Quick Entry', () => {
  test.beforeEach(async ({ page }) => {
    await resetAndLoad(page, '/add');
    await waitForDB(page);
  });

  test('shows keypad buttons', async ({ page }) => {
    for (const d of ['0', '1', '5', '9']) {
      await expect(page.getByRole('button', { name: d, exact: true })).toBeVisible();
    }
    await expect(page.getByRole('button', { name: '⌫' })).toBeVisible();
  });

  test('tap keypad to enter amount', async ({ page }) => {
    await page.getByRole('button', { name: '2', exact: true }).click();
    await page.getByRole('button', { name: '5', exact: true }).click();
    await page.getByRole('button', { name: '0', exact: true }).click();

    await expect(page.locator('main').getByText('₹250')).toBeVisible();
  });

  test('add an expense via category tap', async ({ page }) => {
    await page.getByRole('button', { name: '1', exact: true }).click();
    await page.getByRole('button', { name: '0', exact: true }).click();
    await page.getByRole('button', { name: '0', exact: true }).click();

    await page.getByRole('button', { name: /Food & Dining/ }).click();
    await page.waitForTimeout(800);

    await expect(page.locator('main').getByText('₹0')).toBeVisible();
  });

  test('add income entry', async ({ page }) => {
    await page.locator('main button', { hasText: 'Income' }).click();

    await page.getByRole('button', { name: '5', exact: true }).click();
    await page.getByRole('button', { name: '0', exact: true }).click();
    await page.getByRole('button', { name: '0', exact: true }).click();
    await page.getByRole('button', { name: '0', exact: true }).click();
    await page.getByRole('button', { name: '0', exact: true }).click();

    await page.getByRole('button', { name: /Salary/ }).click();
    await page.waitForTimeout(800);

    await expect(page.locator('main').getByText('₹0')).toBeVisible();
  });

  test('suggests notes used before, and taps one in', async ({ page }) => {
    const note = page.getByRole('textbox', { name: 'Note' });
    await page.getByRole('button', { name: '5', exact: true }).click();
    await note.fill('Coffee with Sam');
    await page.getByRole('button', { name: /Food & Dining/ }).click();
    await expect(note).toHaveValue('');

    await note.fill('cof');
    const chips = page.getByLabel("Notes you've used before");
    await chips.getByRole('button', { name: 'Coffee with Sam' }).click();
    await expect(note).toHaveValue('Coffee with Sam');
    await expect(chips).toHaveCount(0);
    // The category it went under last time is marked.
    const usual = page.getByRole('button', { name: /Food & Dining/ });
    await expect(usual.getByText('Last time')).toBeVisible();
    await expect(page.getByText('Last time')).toHaveCount(1);

    // With something else used since, both come first: last time's, then the last used.
    await note.fill('');
    await page.getByRole('button', { name: '5', exact: true }).click();
    await page.getByRole('button', { name: /Transport/ }).click();
    await expect(page.getByText(/Saved: Transport/)).toBeVisible();
    await note.fill('Coffee with Sam');
    const tiles = page
      .getByRole('radiogroup', { name: 'Order categories' })
      .locator('xpath=following-sibling::div[1]')
      .getByRole('button');
    await expect(tiles.nth(0)).toContainText('Last time');
    await expect(tiles.nth(0)).toContainText('Food & Dining');
    await expect(tiles.nth(1)).toContainText('Last used');
    await expect(tiles.nth(1)).toContainText('Transport');
  });

  test('on a computer, search narrows the categories and Enter saves to the best match', async ({ page }) => {
    // One line for the note with a keyboard (two on phones).
    expect((await page.getByRole('textbox', { name: 'Note' }).boundingBox())!.height).toBeLessThan(50);

    await page.keyboard.type('120');
    const search = page.getByRole('searchbox', { name: 'Search categories' });
    await search.fill('fod');
    await expect(page.getByRole('button', { name: /Food & Dining/ })).toBeVisible();
    await expect(page.getByRole('button', { name: /Salary|Transport/ })).toHaveCount(0);
    await search.press('Enter');
    await expect(page.getByText('Saved: Food & Dining')).toBeVisible();
    await expect(search).toHaveValue('');
    await expect(page.getByRole('button', { name: /Transport/ })).toBeVisible();

    await search.fill('zzzz');
    await expect(page.getByText('No expense category matches')).toBeVisible();
  });

  test('the keypad does sums, and saves the answer', async ({ page }) => {
    for (const k of ['1', '2', '0', 'Plus', '3', '5', 'Multiply', '2']) {
      await page.getByRole('button', { name: k, exact: true }).click();
    }
    await expect(page.locator('main').getByText('120+35×2')).toBeVisible();
    await expect(page.getByText('= ₹190.00')).toBeVisible();
    // Typed on a keyboard too; "/" divides rather than opening search.
    await page.keyboard.type('/2');
    await expect(page.getByText('= ₹155.00')).toBeVisible();
    await page.getByRole('button', { name: /Food & Dining/ }).click();
    await expect(page.getByText('Saved: Food & Dining  ₹155.00')).toBeVisible();
  });

  test('categories go A–Z, or most used first, and the choice is remembered', async ({ page }) => {
    const tiles = page
      .getByRole('radiogroup', { name: 'Order categories' })
      .locator('xpath=following-sibling::div[1]')
      .getByRole('button');
    const names = async () =>
      (await tiles.allTextContents()).map((t) => t.replace('Last used', '').replace(/^[^A-Za-z]+/, '').trim());
    // A–Z, after the one used last.
    const az = (await names()).slice(1);
    expect(az).toEqual([...az].sort((a, b) => a.localeCompare(b)));

    for (let i = 0; i < 2; i++) {
      await page.getByRole('button', { name: '5', exact: true }).click();
      await page.getByRole('button', { name: /Transport/ }).click();
      await expect(page.getByText(/Saved: Transport/)).toBeVisible();
    }
    await page.getByRole('radio', { name: 'Most used' }).click();
    expect((await names())[0]).toBe('Transport');

    await page.reload();
    await waitForDB(page);
    await expect(page.getByRole('radio', { name: 'Most used' })).toHaveAttribute('aria-checked', 'true');
    await expect(tiles.first()).toContainText('Transport');
  });

  test('the category used last comes first; a category with subcategories opens them', async ({ page }) => {
    const [[food]] = (await appSql(page, "SELECT id FROM categories WHERE name = 'Food & Dining'")) as string[][];
    await appSql(
      page,
      `INSERT INTO categories (id, parent_id, name, kind, icon, color, sort_order, created_at)
       VALUES ('snacks', ?, 'Snacks', 'expense', '🍿', '#f59e0b', 99, '2026-01-01')`,
      [food],
    );
    const tiles = page
      .getByRole('radiogroup', { name: 'Order categories' })
      .locator('xpath=following-sibling::div[1]')
      .getByRole('button');

    await page.getByRole('button', { name: '5', exact: true }).click();
    await page.getByRole('button', { name: /Transport/ }).click();
    await expect(page.getByText(/Saved: Transport/)).toBeVisible();
    await expect(tiles.first()).toContainText('Transport');
    await expect(tiles.first()).toContainText('Last used');

    // Food & Dining has Snacks under it: tapping it offers both.
    await page.getByRole('button', { name: '8', exact: true }).click();
    await page.getByRole('button', { name: /Food & Dining ›/ }).click();
    await expect(page.getByText('Food & Dining, or one under it')).toBeVisible();
    await page.getByRole('button', { name: /Snacks/ }).click();
    await expect(page.getByText('Saved: Snacks  ₹8.00')).toBeVisible();
    expect(await appSql(page, "SELECT count(*) FROM transactions WHERE category_id = 'snacks'")).toEqual([[1]]);

    // Back to all of them, Snacks first (saying what it's under), in either order.
    await expect(tiles.first()).toContainText('Snacks');
    await expect(tiles.first()).toContainText('Food & Dining');
    await page.getByRole('radio', { name: 'Most used' }).click();
    await expect(tiles.first()).toContainText('Snacks');

    // The parent itself can still be picked.
    await page.getByRole('button', { name: '3', exact: true }).click();
    await page.getByRole('button', { name: /Food & Dining ›/ }).click();
    await page.getByRole('button', { name: /^\W*Food & Dining$/ }).click();
    await expect(page.getByText('Saved: Food & Dining  ₹3.00')).toBeVisible();

    // Search finds subcategories by name.
    await page.keyboard.type('4');
    const search = page.getByRole('searchbox', { name: 'Search categories' });
    await search.fill('snac');
    await search.press('Enter');
    await expect(page.getByText('Saved: Snacks  ₹4.00')).toBeVisible();
  });

  test('tapping the amount points at the keypad', async ({ page }) => {
    const seven = page.getByRole('button', { name: '7', exact: true });
    await expect(seven).not.toHaveClass(/animate-key-nudge/);
    await page.locator('main').getByText('0', { exact: true }).first().click();
    await expect(seven).toHaveClass(/animate-key-nudge/);
    expect(await seven.evaluate((el) => getComputedStyle(el).animationName)).toBe('key-nudge');
  });

  test('backspace removes last digit', async ({ page }) => {
    await page.getByRole('button', { name: '1', exact: true }).click();
    await page.getByRole('button', { name: '2', exact: true }).click();
    await page.getByRole('button', { name: '3', exact: true }).click();
    await expect(page.locator('main').getByText('₹123')).toBeVisible();

    await page.getByRole('button', { name: '⌫' }).click();
    await expect(page.locator('main').getByText('₹12')).toBeVisible();
  });

  test('transaction appears in transactions list after adding', async ({ page }) => {
    await page.getByRole('button', { name: '7', exact: true }).click();
    await page.getByRole('button', { name: '5', exact: true }).click();
    await page.getByRole('button', { name: '0', exact: true }).click();
    await page.getByRole('button', { name: /Groceries/ }).click();
    await page.waitForTimeout(800);

    await page.getByRole('link', { name: 'Transactions', exact: true }).first().click();
    await page.waitForTimeout(500);

    await expect(page.locator('main li').getByText('Groceries').first()).toBeVisible();
  });
});

test.describe('Quick Entry on a phone', () => {
  test('Choose category opens the categories and saves', async ({ page }) => {
    await resetAndLoad(page, '/add');
    await waitForDB(page);
    await page.setViewportSize({ width: 390, height: 844 });
    const choose = page.getByRole('button', { name: 'Type an amount' });
    await expect(choose).toBeDisabled();
    await expect(choose).toBeInViewport();

    await page.getByRole('button', { name: '4', exact: true }).click();
    await page.getByRole('textbox', { name: 'Note' }).fill('Lunch');
    await page.screenshot({ path: test.info().outputPath('phone-add.png') });
    await page.getByRole('button', { name: 'Choose category' }).click();
    const sheet = page.getByRole('dialog');
    await expect(sheet).toContainText('choose a category');
    await page.screenshot({ path: test.info().outputPath('phone-sheet.png') });
    await sheet.getByRole('button', { name: /Food & Dining/ }).click();

    await expect(sheet).toHaveCount(0);
    await expect(page.getByText(/Saved: Food & Dining/)).toBeVisible();
    await expect(page.locator('main').getByText('₹0', { exact: true })).toBeVisible();
  });
});
