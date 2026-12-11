import { test, expect } from '@playwright/test';
import { resetAndLoad } from './helpers';

// reloadToUpdate leaves this note for the reloaded app (src/pwa/update.ts).
const JUST_UPDATED_KEY = 'copper-just-updated';

test('after an update, a note links to what is new, once', async ({ page }) => {
  await resetAndLoad(page, '/dashboard');
  await page.evaluate((k) => sessionStorage.setItem(k, '1'), JUST_UPDATED_KEY);
  await page.reload();
  const note = page.getByText('Copper is up to date.');
  await expect(note).toBeVisible();
  await page.reload();
  await expect(page.getByRole('heading', { name: 'Dashboard' })).toBeVisible();
  await page.waitForTimeout(500);
  await expect(note).toHaveCount(0);
});

test('What’s new opens the changelog', async ({ page }) => {
  await resetAndLoad(page, '/dashboard');
  await page.evaluate((k) => sessionStorage.setItem(k, '1'), JUST_UPDATED_KEY);
  await page.reload();
  await page.getByRole('link', { name: "What's new" }).click();
  await expect(page).toHaveURL(/\/changelog$/);
});
