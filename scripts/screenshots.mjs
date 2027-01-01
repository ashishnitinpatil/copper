// Takes the app screenshots shown on the landing page, from a made-up household
// so no real data is ever in them. Run against the dev server:
//
//   npm run dev          (in another terminal)
//   node scripts/screenshots.mjs
//
// It opens the sample household (src/demo/sampleData.ts) and saves WebP images
// to public/screens/.
import { mkdir } from 'node:fs/promises';
import { chromium } from '@playwright/test';
import sharp from 'sharp';

const BASE = process.env.BASE_URL ?? 'http://localhost:2929';
const OUT = 'public/screens';

// The app takes it to be the latest 23rd, so a month is well under way whatever
// day this is run.
const TODAY = new Date();
if (TODAY.getDate() < 23) TODAY.setMonth(TODAY.getMonth(), 0);
TODAY.setDate(23);
TODAY.setHours(12, 0, 0, 0);

async function open(page, path) {
  await page.goto(`${BASE}${path}`);
  await page.locator('main').first().waitFor();
  await page.waitForLoadState('networkidle');
  // What says it's the sample isn't part of the app.
  await page.getByRole('region', { name: 'Sample data' }).evaluate((bar) => bar.remove());
  await page.waitForTimeout(1200);
}

/** Saves what's on screen now (or just `part` of it) as WebP. */
async function shoot(page, name, part) {
  const png = await (part ?? page).screenshot();
  await sharp(png).webp({ quality: 82 }).toFile(`${OUT}/${name}.webp`);
  console.log(`saved ${OUT}/${name}.webp`);
}

await mkdir(OUT, { recursive: true });
const browser = await chromium.launch();
try {
  const context = await browser.newContext({ viewport: { width: 1280, height: 800 }, deviceScaleFactor: 2, serviceWorkers: 'block' });
  await context.clock.setFixedTime(TODAY);
  const page = await context.newPage();
  await open(page, '/demo');
  await shoot(page, 'dashboard');
  // Shown at half the page's width: a smaller window keeps their text readable.
  await page.setViewportSize({ width: 1024, height: 640 });
  await open(page, '/reports');
  await shoot(page, 'reports');
  await open(page, '/budgets');
  await shoot(page, 'budgets');
  await page.setViewportSize({ width: 1280, height: 800 });

  // Just the forecast, the part that shows what's coming, at a width where its
  // text stays readable on the landing page.
  const narrow = await context.newPage();
  await narrow.goto(`${BASE}/demo`);
  await narrow.setViewportSize({ width: 560, height: 1500 });
  await open(narrow, '/cashflow');
  await narrow.getByRole('button', { name: '60 days' }).click();
  await narrow.waitForTimeout(800);
  await shoot(narrow, 'cashflow', narrow.getByRole('heading', { name: /Forecast for the next 60 days/ }).locator('xpath=../..'));
  await narrow.close();
  await open(page, '/accounts');
  await shoot(page, 'loan', page.locator('div.rounded-xl', { hasText: 'Car loan' }).first());

  // The same household on a phone: an expense being
  // added — amount, keypad, account, date and note — just before its category.
  const phone = await context.newPage();
  await phone.goto(`${BASE}/demo`);
  await phone.setViewportSize({ width: 390, height: 844 });
  await open(phone, '/add');
  for (const key of ['1', '8', '.', '5']) await phone.getByRole('button', { name: key, exact: true }).click();
  await phone.getByLabel('Note', { exact: true }).fill('Lunch with Sam');
  await phone.getByLabel('Note', { exact: true }).blur();
  await phone.mouse.move(0, 0);
  await phone.waitForTimeout(600);
  await shoot(phone, 'add-phone');
} finally {
  await browser.close();
}
