import { test, expect, type Page, type BrowserContext } from '@playwright/test';

// Runs against the production build (port 4188, see playwright.config.ts): the
// sign-in helper exists only there. Google and the helper are stubbed.

const BASE = 'http://localhost:4188';
const SIGNED_IN_KEY = 'expense-tracker.auth.signed-in';
const EMAIL = 'partner.test@example.com';

async function stubGoogle(context: BrowserContext, refresh: 'ok' | 'signed-out') {
  const calls = { refresh: 0 };
  await context.route('**/api/auth/refresh', (r) => {
    calls.refresh++;
    return refresh === 'ok'
      ? r.fulfill({ json: { access_token: 'tok', expires_in: 3600, scope: 'openid email https://www.googleapis.com/auth/drive.file' } })
      : r.fulfill({ status: 401, json: { error: 'signed_out' } });
  });
  await context.route('https://www.googleapis.com/oauth2/v3/userinfo', (r) =>
    r.fulfill({ json: { sub: '1', email: EMAIL, name: 'Partner Test' } }),
  );
  // Sync isn't under test: keep Drive out of it.
  await context.route('https://www.googleapis.com/drive/**', (r) => r.abort());
  await context.route('https://www.googleapis.com/upload/**', (r) => r.abort());
  return calls;
}

async function onboard(page: Page) {
  await page.goto(`${BASE}/welcome`);
  await page.getByRole('button', { name: 'Start tracking' }).click();
  await page.waitForSelector('nav');
}

test('a new tab picks up the sign-in this browser holds', async ({ context }) => {
  const calls = await stubGoogle(context, 'ok');
  const one = await context.newPage();
  await onboard(one);
  // Signed in earlier in another tab, without "Trust this device": only the note is shared.
  await one.evaluate((k) => localStorage.setItem(k, '1'), SIGNED_IN_KEY);
  const two = await context.newPage();
  await two.goto(`${BASE}/settings`);
  await expect(two.getByText(EMAIL)).toBeVisible();
  expect(calls.refresh).toBeGreaterThan(0);
});

test('never signed in: a new tab asks nobody', async ({ context }) => {
  const calls = await stubGoogle(context, 'ok');
  const page = await context.newPage();
  await onboard(page);
  await page.goto(`${BASE}/settings`);
  await expect(page.getByRole('button', { name: 'Connect' }).first()).toBeVisible();
  await page.waitForTimeout(1500);
  expect(calls.refresh).toBe(0);
});

test('signed out at the helper: the tab stays signed out and stops asking', async ({ context }) => {
  const calls = await stubGoogle(context, 'signed-out');
  const page = await context.newPage();
  await onboard(page);
  await page.evaluate((k) => localStorage.setItem(k, '1'), SIGNED_IN_KEY);
  await page.goto(`${BASE}/settings`);
  await expect.poll(() => page.evaluate((k) => localStorage.getItem(k), SIGNED_IN_KEY)).toBeNull();
  await expect(page.getByRole('button', { name: 'Connect' }).first()).toBeVisible();
  expect(calls.refresh).toBe(1);
});

test('a sign-in restored after the start screen shows goes on to look for the book', async ({ context }) => {
  await stubGoogle(context, 'ok');
  const page = await context.newPage();
  await page.goto(`${BASE}/privacy`);
  await page.evaluate((k) => localStorage.setItem(k, '1'), SIGNED_IN_KEY);
  await page.goto(`${BASE}/welcome`);
  await expect(page.getByText(EMAIL)).toBeVisible();
  // A new book is still a choice, and stays on the start screen.
  await page.getByRole('button', { name: 'Start a new book' }).click();
  await expect(page.getByRole('button', { name: 'Start tracking' })).toBeVisible();
});
