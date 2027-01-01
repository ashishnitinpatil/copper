import { test, expect } from '@playwright/test';
import { resetAndLoad } from './helpers';

test.describe('Landing', () => {
  test('a first-time visitor sees it at once, without the book opening', async ({ page }) => {
    // Note whether the loading screen ever shows, however briefly.
    await page.addInitScript(() => {
      new MutationObserver(() => {
        if (document.body?.innerText.includes('Getting your data ready')) {
          sessionStorage.setItem('saw-loading', '1');
        }
      }).observe(document, { childList: true, subtree: true, characterData: true });
    });
    await page.goto('/');
    await expect(page.getByRole('heading', { level: 1 })).toBeVisible();
    await page.waitForTimeout(2000);
    expect(await page.evaluate(() => sessionStorage.getItem('saw-loading'))).toBeNull();
    // Nothing was created on the device just by looking.
    expect(await page.evaluate(() => indexedDB.databases().then((d) => d.length))).toBe(0);

    // Privacy and back, still without the book.
    await page.getByRole('link', { name: 'Privacy' }).first().click();
    await expect(page).toHaveURL(/\/privacy$/);
    await page.getByRole('link', { name: 'Home' }).click();
    await expect(page.getByRole('heading', { level: 1 })).toBeVisible();
    expect(await page.evaluate(() => sessionStorage.getItem('saw-loading'))).toBeNull();
  });

  test('What’s new lists the latest release first, links the code, and opens without the book', async ({ page }) => {
    await page.goto('/');
    // How Copper is built, with where to check it.
    const made = page.getByRole('region', { name: 'Built in the open.' });
    await expect(made.getByRole('link', { name: 'GitHub' })).toHaveAttribute('href', 'https://github.com/ashishnitinpatil/copper');
    await made.getByRole('link', { name: 'What’s new' }).click();
    await expect(page).toHaveURL(/\/changelog$/);
    await expect(page.getByRole('heading', { name: 'What’s new', level: 1 })).toBeVisible();
    const releases = page.getByRole('region');
    await expect(releases.first().getByRole('heading', { level: 2 })).toBeVisible();
    const [newest, before] = await releases.getByRole('heading', { level: 2 }).allInnerTexts();
    expect(Date.parse(newest)).toBeGreaterThan(Date.parse(before));
    await expect(page.getByRole('link', { name: 'GitHub' })).toHaveAttribute('href', 'https://github.com/ashishnitinpatil/copper');
    expect(await page.evaluate(() => indexedDB.databases().then((d) => d.length))).toBe(0);
  });

  test('someone who uses Copper here goes straight to their dashboard', async ({ page }) => {
    await resetAndLoad(page, '/dashboard');
    await page.goto('/');
    await expect(page).toHaveURL(/\/dashboard$/);
    await expect(page.locator('nav').first()).toBeVisible();

    // From the app to Privacy (Settings links there) and back: the book stays open.
    await page.goto('/settings');
    await page.getByRole('link', { name: 'Privacy' }).click();
    await expect(page).toHaveURL(/\/privacy$/);
    await page.goBack();
    await expect(page.getByRole('heading', { name: 'Settings', level: 1 })).toBeVisible();
  });
  test('a device whose book is gone sees the landing page again, not the app', async ({ page }) => {
    // Used here once, then its data was cleared: the reminder outlived the book.
    await page.goto('/privacy');
    await page.evaluate(() => localStorage.setItem('copper-returning', '1'));
    await page.goto('/');
    await expect(page).toHaveURL(/\/welcome$/);
    await page.goto('/');
    await expect(page.getByRole('link', { name: 'I have a backup' })).toBeVisible();
    // And it stays: no hop to the app a moment later.
    await page.waitForTimeout(1000);
    await expect(page).toHaveURL(/\/$/);
  });

  test('every screenshot loads, and each start button leads to setup', async ({ page }) => {
    await page.goto('/');
    const shots = page.locator('img[src^="/screens/"]');
    await expect(shots).toHaveCount(6);
    for (const src of await shots.evaluateAll((all) => all.map((i) => i.getAttribute('src')!))) {
      expect((await page.request.get(src)).headers()['content-type'], src).toBe('image/webp');
    }
    for (const link of await page.getByRole('link', { name: 'Get started' }).all()) {
      await expect(link).toHaveAttribute('href', '/welcome');
    }
  });

  test('questions are answered on the page, and the guides open without the book', async ({ page }) => {
    await page.goto('/');
    const faq = page.getByRole('region', { name: 'Questions people ask' });
    await faq.getByText('Can my partner and I use it together?').click();
    await expect(faq.getByText(/each sign in with your own Google account/)).toBeVisible();
    // The same answers, as search engines read them.
    const data = JSON.parse((await page.locator('script[type="application/ld+json"]').last().textContent())!);
    expect(data['@type']).toBe('FAQPage');
    expect(data.mainEntity.length).toBeGreaterThanOrEqual(5);

    await faq.getByRole('link', { name: 'Copper for couples' }).click();
    await expect(page).toHaveURL(/\/for-couples$/);
    await expect(page).toHaveTitle('A shared expense tracker for couples · Copper');
    await page.getByRole('link', { name: 'Importing a CSV' }).click();
    await expect(page.getByRole('heading', { level: 1 })).toHaveText('Importing a CSV file');
    expect(await page.evaluate(() => indexedDB.databases().then((d) => d.length))).toBe(0);
  });
});
