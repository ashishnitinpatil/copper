import type { DB } from '@/db/wasm';
import { createBudget } from '@/db/queries/budgets';
import { createCardPlan } from '@/db/queries/cardPlans';
import { createRecurringRule } from '@/db/queries/recurring';
import { setSetting, SETTINGS_KEYS } from '@/db/queries/settings';
import { bulkAddTag, createTag } from '@/db/queries/tags';
import { addDays, parseDateString, toDateString } from '@/lib/dates';

// The made-up household behind "Try the demo" and the landing page's
// screenshots: two people, half a year of ordinary spending up to today, and
// one of everything Copper keeps track of.

const MONTHS = 6;
const PARTNER_SITE = '5A4D000000000000000000000000DE40';

// The same numbers every time; only the dates follow today.
function random(seed: number) {
  return () => {
    seed = (seed + 0x6d2b79f5) | 0;
    let t = Math.imul(seed ^ (seed >>> 15), 1 | seed);
    t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

interface Row {
  id: string;
  account_id: string;
  category_id: string | null;
  amount_minor: number;
  kind: 'expense' | 'income' | 'transfer';
  transfer_peer_id: string | null;
  occurred_on: string;
  note: string;
  created_at: string;
}

export async function addSampleData(db: DB): Promise<void> {
  const rand = random(7);
  const between = (lo: number, hi: number) => Math.round((lo + rand() * (hi - lo)) * 100);
  const pick = (list: string[]) => list[Math.floor(rand() * list.length)];

  const now = new Date();
  const today = toDateString(now);
  const date = (d: Date) => toDateString(d);
  /** The nth of a month, counted back from this one. */
  const on = (monthsAgo: number, day: number) => new Date(now.getFullYear(), now.getMonth() - monthsAgo, day);
  const start = date(on(MONTHS - 1, 1));

  await setSetting(db, SETTINGS_KEYS.DEFAULT_CURRENCY, 'USD');
  await setSetting(db, SETTINGS_KEYS.FX_RATES, JSON.stringify({ EUR: 1.1 }));

  // The card's bill always closed about a week ago and is due in about another,
  // so there's one waiting to be paid. Days 29-31 don't exist in every month.
  const statementDay = Math.min(28, addDays(now, -8).getDate());
  const dueDay = Math.min(28, addDays(now, 9).getDate());

  const account = (id: string, name: string, type: string, icon: string, opening: number, more: Record<string, unknown> = {}) =>
    insert(db, 'accounts', {
      id, name, type, icon, currency: 'USD', opening_balance_minor: opening, starts_on: start, created_at: `${start}T08:00:00.000Z`, ...more,
    });
  await account('checking', 'Checking', 'bank', '🏦', 320000, { is_main: 1 });
  await account('savings', 'Savings', 'bank', '🐷', 850000);
  await account('cash', 'Cash', 'cash', '💵', 12000);
  await account('card', 'Credit card', 'credit_card', '💳', 0, {
    credit_limit_minor: 600000, statement_day: statementDay, due_day: dueDay, pay_from_account_id: 'checking',
  });
  await account('euro', 'Euro account', 'bank', '✈️', 64000, { currency: 'EUR' });
  // A car bought a year and a half ago. Its payments add themselves as they fall due.
  await account('loan', 'Car loan', 'loan', '🚗', -1600000, {
    include_in_total: 0, due_day: 15, pay_from_account_id: 'checking', loan_principal_minor: 2200000, loan_rate_bp: 650,
    loan_interest_method: 'reducing', loan_term_months: 48, loan_payment_minor: 52173,
    starts_on: date(on(3, 1)), loan_autopay_from: date(on(3, 1)),
  });

  const names = new Map(
    (await db.execO<{ id: string; name: string }>('SELECT id, name FROM categories')).map((c) => [c.name, c.id]),
  );
  for (const [name, icon] of [['Eating out', '🍽️'], ['Coffee & snacks', '☕']]) {
    const id = `cat:${name}`;
    await insert(db, 'categories', {
      id, parent_id: names.get('Food & Dining')!, name, kind: 'expense', icon, color: null, created_at: `${start}T08:00:00.000Z`,
    });
    names.set(name, id);
  }

  const rows: Row[] = [];
  const stamp = (day: string) => {
    const at = new Date(`${day}T${String(8 + Math.floor(rand() * 12)).padStart(2, '0')}:${String(Math.floor(rand() * 60)).padStart(2, '0')}:00`);
    return (at > now ? new Date(now.getTime() - 60_000) : at).toISOString();
  };
  const put = (row: Omit<Row, 'id' | 'created_at'>) => {
    const full = { ...row, id: `s${rows.length}`, created_at: stamp(row.occurred_on) };
    rows.push(full);
    return full;
  };
  const add = (d: Date, accountId: string, category: string, minor: number, note: string) => {
    const day = date(d);
    if (day < start || day > today) return null;
    return put({
      account_id: accountId, category_id: names.get(category)!, amount_minor: minor, kind: minor < 0 ? 'expense' : 'income',
      transfer_peer_id: null, occurred_on: day, note,
    });
  };
  const transfer = (day: string, from: string, to: string, minor: number, note: string) => {
    if (day < start || day > today) return;
    const a = put({ account_id: from, category_id: null, amount_minor: -minor, kind: 'transfer', transfer_peer_id: '', occurred_on: day, note });
    const b = put({ account_id: to, category_id: null, amount_minor: minor, kind: 'transfer', transfer_peer_id: a.id, occurred_on: day, note });
    a.transfer_peer_id = b.id;
    b.created_at = a.created_at;
  };

  for (let m = MONTHS - 1; m >= 0; m--) {
    const any = () => on(m, 1 + Math.floor(rand() * 28));
    add(on(m, 1), 'checking', 'Salary', 480000, 'Salary');
    add(on(m, 1), 'checking', 'Rent', -145000, 'Rent');
    add(on(m, 6), 'checking', 'Bills & Utilities', -between(60, 95), 'Electricity');
    add(on(m, 9), 'checking', 'Bills & Utilities', -5500, 'Internet');
    add(on(m, 12), 'card', 'Subscriptions', -1599, 'Streaming');
    add(on(m, 3), 'card', 'Transport', -4500, 'Monthly transit pass');
    add(on(m, 11), 'card', 'Transport', -between(35, 55), 'Fuel');
    transfer(date(on(m, 4)), 'checking', 'cash', 20000, 'ATM');
    transfer(date(on(m, 25)), 'checking', 'savings', 40000, 'Monthly saving');
    for (const d of [2, 9, 16, 23]) add(on(m, d), 'card', 'Groceries', -between(55, 125), pick(['Weekly shop', 'Weekly shop', 'Farmers market']));
    for (let i = 0; i < 5; i++) add(any(), 'card', 'Eating out', -between(14, 58), pick(['Lunch', 'Pizza night', 'Dinner out', 'Brunch', 'Takeaway']));
    for (let i = 0; i < 6; i++) add(any(), 'cash', 'Coffee & snacks', -between(3, 9), pick(['Coffee', 'Coffee', 'Smoothie', 'Snacks']));
    add(any(), 'card', 'Shopping', -between(30, 85), pick(['Shoes', 'Jacket', 'T-shirts']));
    add(any(), 'card', 'Shopping', -between(15, 50), pick(['Home bits', 'Books', 'Kitchen stuff']));
    add(on(m, 16), 'card', 'Entertainment', -between(24, 60), pick(['Movie tickets', 'Bowling', 'Concert']));
    if (m % 2 === 0) add(on(m, 18), 'card', 'Health', -between(15, 40), 'Pharmacy');
  }
  // Something from today and yesterday, whatever day it is.
  add(now, 'cash', 'Coffee & snacks', -480, 'Coffee');
  add(now, 'card', 'Groceries', -6235, 'Weekly shop');
  add(addDays(now, -1), 'card', 'Eating out', -3140, 'Pizza night');
  // Early in a month there'd be little else to see in it yet.
  if (now.getDate() < 8) {
    const lately = () => on(0, 1 + Math.floor(rand() * now.getDate()));
    add(lately(), 'card', 'Transport', -4120, 'Fuel');
    add(lately(), 'card', 'Entertainment', -3600, 'Movie tickets');
    add(lately(), 'card', 'Shopping', -5490, 'Kitchen stuff');
    add(lately(), 'card', 'Eating out', -4270, 'Brunch');
    add(lately(), 'card', 'Health', -2180, 'Pharmacy');
    add(lately(), 'checking', 'Bills & Utilities', -7840, 'Electricity');
  }
  // A weekend away, paid in euros.
  const weekend = [
    add(on(1, 19), 'euro', 'Travel', -14200, 'Hotel in Lisbon')!,
    add(on(1, 20), 'euro', 'Eating out', -3650, 'Dinner by the river')!,
    add(on(1, 20), 'euro', 'Travel', -1800, 'Tram passes')!,
  ];

  // Two things bought on the card and paid in instalments.
  const laptop = add(on(3, 10), 'card', 'Shopping', -144000, 'New laptop')!;
  const sofa = add(addDays(now, -50), 'card', 'Shopping', -90000, 'Sofa')!;
  const plans = [
    { row: laptop, months: 12 },
    { row: sofa, months: 6 },
  ];
  /** The card's statement dates, oldest first. */
  const closed: string[] = [];
  for (let m = MONTHS; m >= 0; m--) {
    const day = date(on(m, statementDay));
    if (day < today) closed.push(day);
  }
  const firstStatement = (row: Row) => closed.find((s) => s >= row.occurred_on)!;

  // Every bill but the latest was paid in full on the day it was due.
  closed.slice(0, -1).forEach((s, i) => {
    const since = closed[i - 1] ?? '';
    const spent = rows
      .filter((r) => r.account_id === 'card' && r.kind === 'expense' && r.occurred_on > since && r.occurred_on <= s)
      .filter((r) => !plans.some((p) => p.row === r))
      .reduce((sum, r) => sum - r.amount_minor, 0);
    const instalments = plans.reduce((sum, p) => sum + (firstStatement(p.row) <= s ? -p.row.amount_minor / p.months : 0), 0);
    const due = parseDateString(s);
    if (dueDay <= statementDay) due.setMonth(due.getMonth() + 1, dueDay);
    else due.setDate(dueDay);
    if (spent + instalments > 0) transfer(date(due), 'checking', 'card', spent + instalments, 'Card payment');
  });

  // Both of them add things: Sam does most of the groceries and the coffees.
  const people: [string, string, string][] = [[db.siteid, 'Alex’s laptop', 'Alex'], [PARTNER_SITE, 'Sam’s phone', 'Sam']];
  for (const [site_id, name, person] of people) await insert(db, 'devices', { site_id, name, person, last_seen: now.toISOString() });
  await db.tx(async (tx) => {
    for (const row of rows) {
      await insert(tx, 'transactions', { ...row });
      const bySam = /shop|market|Coffee|Pharmacy|Pizza/.test(row.note);
      await insert(tx, 'change_log', {
        id: `log:${row.id}`, entity: 'transaction', entity_id: row.id, op: 'insert', site_id: bySam ? PARTNER_SITE : db.siteid,
        at: row.created_at, diff: JSON.stringify({ after: row }), batch_id: row.kind === 'transfer' ? `batch:${[row.id, row.transfer_peer_id].sort()[0]}` : null,
      });
    }
  });

  const trip = await createTag(db, {
    name: 'Lisbon weekend', icon: '✈️', color: '#0ea5e9', starts_on: date(on(1, 19)), ends_on: date(on(1, 20)), budget_minor: 25000, currency: 'EUR',
  });
  await bulkAddTag(db, weekend.map((r) => r.id), trip);
  for (const { row, months } of plans) {
    await createCardPlan(db, {
      card_id: 'card', transaction_id: row.id, principal_minor: -row.amount_minor, months, rate_bp: 0, method: 'reducing',
      fee_minor: 0, first_statement: firstStatement(row), interest_upfront: null, share_bp: null,
    });
  }
  for (const [name, limit] of [['Groceries', 450], ['Food & Dining', 260], ['Entertainment', 80], ['Shopping', 120], ['Bills & Utilities', 180], ['Transport', 110]] as const) {
    await createBudget(db, { category_id: names.get(name)!, period: 'monthly', amount_minor: limit * 100, currency: 'USD', starts_on: start });
  }
  const repeat = (next: string, category: string, minor: number, note: string, ask = false) =>
    createRecurringRule(db, {
      template: { account_id: 'checking', category_id: names.get(category)!, amount_minor: Math.abs(minor), kind: minor < 0 ? 'expense' : 'income', note, ask },
      rrule: `DTSTART:${next.replace(/-/g, '')}T000000Z\nFREQ=MONTHLY;INTERVAL=1`,
      next_run_on: next,
    });
  await repeat(date(on(-1, 1)), 'Salary', 480000, 'Salary');
  await repeat(date(on(-1, 1)), 'Rent', -145000, 'Rent');
  // A bill that changes: it waits to be added with what it came to.
  await repeat(date(addDays(now, -2)), 'Bills & Utilities', -4200, 'Water bill', true);

  await setSetting(db, SETTINGS_KEYS.ONBOARDED, 'true');
}

/** What set the sample up is dated to its start: Undo and the top of Activity are for what the visitor does. */
export async function settleSampleHistory(db: DB): Promise<void> {
  await db.exec("UPDATE change_log SET at = (SELECT MIN(created_at) FROM accounts) WHERE id NOT LIKE 'log:%'");
}

function insert(db: Pick<DB, 'exec'>, table: string, row: Record<string, unknown>): Promise<void> {
  const columns = Object.keys(row);
  return db.exec(
    `INSERT INTO ${table} (${columns.join(', ')}) VALUES (${columns.map(() => '?').join(', ')})`,
    Object.values(row) as never[],
  );
}
