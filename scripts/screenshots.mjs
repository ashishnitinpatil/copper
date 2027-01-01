// Takes the app screenshots shown on the landing page, from a made-up household
// so no real data is ever in them. Run against the dev server:
//
//   npm run dev          (in another terminal)
//   node scripts/screenshots.mjs
//
// It onboards a fresh browser, imports a generated CSV (a few months of
// ordinary spending) and saves WebP images to public/screens/.
import { mkdir } from 'node:fs/promises';
import { chromium } from '@playwright/test';
import sharp from 'sharp';

const BASE = process.env.BASE_URL ?? 'http://localhost:2929';
const OUT = 'public/screens';
const MONTHS = 6;

// The app and the made-up entries both take it to be the latest 23rd, so a month
// is well under way whatever day this is run.
const TODAY = new Date();
if (TODAY.getDate() < 23) TODAY.setMonth(TODAY.getMonth(), 0);
TODAY.setDate(23);
TODAY.setHours(12, 0, 0, 0);

// Same numbers on every run.
function random(seed) {
  return () => {
    seed = (seed + 0x6d2b79f5) | 0;
    let t = Math.imul(seed ^ (seed >>> 15), 1 | seed);
    t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}
const rand = random(7);
const between = (lo, hi) => Math.round((lo + rand() * (hi - lo)) * 100) / 100;
const pick = (list) => list[Math.floor(rand() * list.length)];

function bookCsv() {
  const rows = [];
  const today = new Date(TODAY);
  today.setHours(0, 0, 0, 0);
  const row = (d, type, account, to, category, amount, note) => {
    if (d <= today) rows.push([d.toLocaleDateString('en-CA'), type, account, to, category, amount.toFixed(2), note]);
  };
  const add = (d, account, category, amount, note = '') =>
    row(d, amount < 0 ? 'expense' : 'income', account, '', category, Math.abs(amount), note);
  const transfer = (d, from, to, amount, note) => row(d, 'transfer', from, to, '', amount, note);

  const start = new Date(today.getFullYear(), today.getMonth() - MONTHS + 1, 1);
  for (let m = 0; m < MONTHS; m++) {
    const day = (n) => new Date(start.getFullYear(), start.getMonth() + m, n);
    const month = day(1).toLocaleString('en-US', { month: 'long' });
    add(day(1), 'Checking', 'Salary', 4800, `${month} salary`);
    add(day(2), 'Checking', 'Rent', -1450, 'Rent');
    add(day(6), 'Checking', 'Utility bills', -between(70, 115), 'Electricity');
    add(day(9), 'Checking', 'Utility bills', -55, 'Internet');
    add(day(12), 'Credit card', 'Entertainment', -15.99, 'Streaming');
    add(day(14), 'Credit card', 'Mobile', -25, 'Phone plan');
    add(day(3), 'Credit card', 'Bus / metro', -45, 'Monthly transit pass');
    transfer(day(4), 'Checking', 'Cash', 200, 'ATM');
    transfer(day(25), 'Checking', 'Savings', 400, 'Monthly saving');
    transfer(day(21), 'Checking', 'Credit card', Math.round(between(650, 900)), 'Card payment');
    for (const d of [5, 12, 19, 26]) add(day(d), 'Credit card', 'Groceries', -between(55, 135), pick(['Weekly shop', 'Weekly shop', 'Farmers market']));
    for (let i = 0; i < 5; i++) add(day(1 + Math.floor(rand() * 28)), 'Credit card', 'Eating out', -between(14, 58), pick(['Lunch', 'Pizza night', 'Dinner out', 'Brunch', 'Takeaway']));
    for (let i = 0; i < 6; i++) add(day(1 + Math.floor(rand() * 28)), 'Cash', 'Drinks & snacks', -between(3, 9), pick(['Coffee', 'Coffee', 'Smoothie', 'Snacks']));
    add(day(1 + Math.floor(rand() * 28)), 'Credit card', 'Clothes', -between(30, 95), pick(['Shoes', 'Jacket', 'T-shirts']));
    add(day(1 + Math.floor(rand() * 28)), 'Credit card', 'Misc. purchases', -between(15, 60), pick(['Home bits', 'Books', 'Kitchen stuff']));
    add(day(16), 'Credit card', 'Entertainment', -between(24, 60), pick(['Movie tickets', 'Bowling', 'Concert']));
    if (m % 2 === 0) add(day(18), 'Credit card', 'Health', -between(15, 40), 'Pharmacy');
    add(day(11), 'Credit card', 'Fuel', -between(35, 55), 'Fuel');
  }
  add(new Date(start.getFullYear(), start.getMonth() + 2, 8), 'Credit card', 'Vacation', -386, 'Weekend away');
  add(new Date(start.getFullYear(), start.getMonth() + 3, 15), 'Checking', 'Salary', 600, 'Quarterly bonus');
  add(new Date(start.getFullYear(), start.getMonth() + 4, 23), 'Credit card', 'Gifts', -72, 'Birthday present');

  rows.sort((a, b) => a[0].localeCompare(b[0]));
  const header = 'Date,Type,Account,To account,Category,Amount,Note';
  return [header, ...rows.map((r) => r.map((c) => (/[,"]/.test(c) ? `"${c.replace(/"/g, '""')}"` : c)).join(','))].join('\n');
}

async function onboard(page) {
  await page.goto(`${BASE}/welcome`);
  await page.getByLabel('Your currency', { exact: true }).click();
  await page.locator('input:focus').fill('USD');
  await page.locator('input:focus').press('Enter');
  await page.getByRole('button', { name: 'Start tracking' }).click();
  await page.waitForSelector('nav');
}

async function importBook(page) {
  await page.goto(`${BASE}/settings#data`);
  await page.getByRole('button', { name: 'Import CSV' }).click();
  await page
    .locator('input[type="file"][accept*="csv"]')
    .setInputFiles({ name: 'household.csv', mimeType: 'text/csv', buffer: Buffer.from(bookCsv()) });
  await page.getByLabel('Import a CSV file').getByRole('button', { name: 'Import', exact: true }).click();
  await page.getByText(/^Imported .*entries/).waitFor({ timeout: 60_000 });
  // What each account held before the first entry.
  await page.evaluate(async () => {
    const db = await window.__copperDb;
    for (const [name, minor] of [['Checking', 320000], ['Savings', 850000], ['Cash', 12000]]) {
      await db.exec(`UPDATE accounts SET opening_balance_minor = ?, starts_on = '' WHERE name = ?`, [minor, name]);
    }
  });
}

async function open(page, path) {
  await page.goto(`${BASE}${path}`);
  await page.locator('main').first().waitFor();
  await page.waitForLoadState('networkidle');
  await page.waitForTimeout(1200);
}

/**
 * What's owed, in the same book: the card gets a statement day, a due day and
 * the account its bill is paid from; a laptop on it goes on 12 instalments;
 * and a car loan is paid monthly from Checking.
 */
async function addDebts(page) {
  const today = TODAY;
  const laptopOn = new Date(today.getFullYear(), today.getMonth(), today.getDate() - 3).toLocaleDateString('en-CA');
  await page.evaluate(async (on) => {
    const db = await window.__copperDb;
    await db.exec(
      `UPDATE accounts SET statement_day = 3, due_day = 24,
         pay_from_account_id = (SELECT id FROM accounts WHERE name = 'Checking')
       WHERE name = 'Credit card'`,
    );
    await db.exec(
      `INSERT INTO transactions (id, account_id, category_id, amount_minor, kind, occurred_on, note, created_at)
       SELECT 'laptop', a.id, (SELECT id FROM categories WHERE name = 'Misc. purchases'), -144000, 'expense', ?, 'New laptop', ?
       FROM accounts a WHERE a.name = 'Credit card'`,
      [on, on],
    );
  }, laptopOn);

  await open(page, '/transactions');
  await page.locator('main li', { hasText: 'New laptop' }).click();
  const edit = page.getByRole('dialog', { name: 'Edit transaction' });
  await edit.getByRole('button', { name: 'Pay in instalments…' }).click();
  await edit.getByLabel('Months').fill('12');
  // The plan is saved with the entry.
  await edit.getByRole('button', { name: 'Save', exact: true }).click();
  await edit.waitFor({ state: 'hidden' });

  // A household that keeps up: the last card bill paid in full, and salary and
  // rent set to repeat, so the forecast shows what's coming in as well.
  await page.evaluate(async () => {
    const db = await window.__copperDb;
    const { getCreditCardStatements } = await import('/src/features/creditCards/statementEngine.ts');
    const { createTransfer } = await import('/src/db/queries/transactions.ts');
    const { createRecurringRule } = await import('/src/db/queries/recurring.ts');
    const [[checking]] = await db.execA("SELECT id FROM accounts WHERE name = 'Checking'");
    for (const st of await getCreditCardStatements(db)) {
      if (st.isPastDue && st.statementBalance > 0) {
        await createTransfer(db, {
          from_account_id: checking, to_account_id: st.account.id, amount_minor: st.statementBalance,
          occurred_on: st.dueDate, note: 'Card payment',
        });
      }
    }
    const now = new Date();
    const first = new Date(now.getFullYear(), now.getMonth() + 1, 1).toLocaleDateString('en-CA');
    const second = new Date(now.getFullYear(), now.getMonth() + 1, 2).toLocaleDateString('en-CA');
    const category = async (name) => (await db.execA('SELECT id FROM categories WHERE name = ?', [name]))[0][0];
    await createRecurringRule(db, {
      template: { account_id: checking, category_id: await category('Salary'), amount_minor: 480000, kind: 'income', note: 'Salary' },
      rrule: `DTSTART:${first.replace(/-/g, '')}T000000Z\nFREQ=MONTHLY;INTERVAL=1`, next_run_on: first,
    });
    await createRecurringRule(db, {
      template: { account_id: checking, category_id: await category('Rent'), amount_minor: -145000, kind: 'expense', note: 'Rent' },
      rrule: `DTSTART:${second.replace(/-/g, '')}T000000Z\nFREQ=MONTHLY;INTERVAL=1`, next_run_on: second,
    });
  });

  await open(page, '/accounts');
  await page.getByRole('button', { name: '+ New account' }).click();
  const form = page.getByRole('dialog');
  await form.getByLabel('Name', { exact: true }).fill('Car loan');
  await form.getByLabel('Type').selectOption('loan');
  await form.getByLabel('Amount borrowed').fill('22000');
  await form.getByLabel('Term (months)').fill('48');
  // A year and a half in.
  await form.getByRole('textbox', { name: /^Still owed/ }).fill('14650');
  await form.getByLabel('Interest rate (% a year)').fill('6.5');
  await form.getByLabel('Payment day').fill('15');
  await form.getByLabel('Paid from').click();
  await page.locator('input:focus').fill('Checking');
  await page.locator('input:focus').press('Enter');
  await form.getByLabel('Add each payment automatically on its day').check();
  await form.getByRole('button', { name: 'Create' }).click();
  await page.getByRole('dialog').waitFor({ state: 'detached' });
}

/** A water bill set to ask first, due two days ago: it waits in the Dashboard's To do. */
async function addAskFirst(page) {
  await page.evaluate(async () => {
    const db = await window.__copperDb;
    const { createRecurringRule } = await import('/src/db/queries/recurring.ts');
    const [[checking]] = await db.execA("SELECT id FROM accounts WHERE name = 'Checking'");
    const [[bills]] = await db.execA("SELECT id FROM categories WHERE name = 'Utility bills'");
    const d = new Date();
    d.setDate(d.getDate() - 2);
    const on = d.toLocaleDateString('en-CA');
    await createRecurringRule(db, {
      template: { account_id: checking, category_id: bills, amount_minor: -4200, kind: 'expense', note: 'Water bill', ask: true },
      rrule: `DTSTART:${on.replace(/-/g, '')}T000000Z\nFREQ=MONTHLY;INTERVAL=1`, next_run_on: on,
    });
  });
}

/** Monthly limits: most with room left, one nearly used up, one gone over. */
async function addBudgets(page) {
  await page.evaluate(async () => {
    const db = await window.__copperDb;
    const { createBudget } = await import('/src/db/queries/budgets.ts');
    for (const [name, amount] of [['Groceries', 550], ['Eating out', 220], ['Entertainment', 90], ['Clothes', 60], ['Utility bills', 180], ['Fuel', 80]]) {
      const [[id]] = await db.execA('SELECT id FROM categories WHERE name = ?', [name]);
      await createBudget(db, { category_id: id, period: 'monthly', amount_minor: amount * 100, currency: 'USD', starts_on: '2026-01-01' });
    }
  });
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
  await onboard(page);
  await importBook(page);
  await addAskFirst(page);
  await addBudgets(page);
  await open(page, '/dashboard');
  // A new book's getting-started checklist and its back-up reminder aren't what
  // the app looks like in use.
  await page.getByRole('button', { name: 'Dismiss getting started' }).click();
  await page.getByRole('button', { name: 'Dismiss', exact: true }).click();
  await shoot(page, 'dashboard');
  // Shown at half the page's width: a smaller window keeps their text readable.
  await page.setViewportSize({ width: 1024, height: 640 });
  await open(page, '/reports');
  await shoot(page, 'reports');
  await open(page, '/budgets');
  await shoot(page, 'budgets');
  await page.setViewportSize({ width: 1280, height: 800 });

  await addDebts(page);
  // Just the forecast, the part that shows what's coming, at a width where its
  // text stays readable on the landing page.
  const narrow = await context.newPage();
  await narrow.setViewportSize({ width: 560, height: 1500 });
  await open(narrow, '/cashflow');
  await narrow.getByRole('button', { name: '60 days' }).click();
  await narrow.waitForTimeout(800);
  await shoot(narrow, 'cashflow', narrow.getByRole('heading', { name: /Forecast for the next 60 days/ }).locator('xpath=../..'));
  await narrow.close();
  await open(page, '/accounts');
  await shoot(page, 'loan', page.locator('div.rounded-xl', { hasText: 'Car loan' }).first());

  // The same book on a phone (same origin, so the same data): an expense being
  // added — amount, keypad, account, date and note — just before its category.
  const phone = await context.newPage();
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
