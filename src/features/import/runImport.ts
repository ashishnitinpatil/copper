import type { DB } from '@/db/wasm';
import type { AccountType, CategoryKind } from '@/db/types';
import { uuid } from '@/db/uuid';
import { nowIso } from '@/lib/dates';
import { logCreateSnapshot, newBatchId } from '@/db/changeLog';
import type { ImportPlan, PlanAccount } from './planImport';

const ACCOUNT_TYPE_EMOJI: Record<AccountType, string> = {
  cash: '💵',
  bank: '🏦',
  credit_card: '💳',
  wallet: '👛',
  loan: '🤝',
  other: '📦',
};

const CATEGORY_EMOJI: Record<string, string> = {
  groceries: '🛒',
  'eating out': '🍔',
  'drinks & snacks': '🥤',
  house: '🏠',
  taxi: '🚕',
  health: '🩺',
  'hygiene / grooming': '🧼',
  'fees / charges': '💸',
  utility: '💡',
  entertainment: '🎬',
  clothes: '👕',
  'misc. purchases': '🛍️',
  'balance correction': '⚖️',
  investment: '📈',
  gifts: '🎁',
  'sports / gym': '🏋️',
  party: '🎉',
  outing: '🚶',
  'bus / metro': '🚌',
  cashback: '💰',
  mobile: '📱',
  salary: '💼',
  water: '💧',
  vacation: '✈️',
  interest: '📊',
  refund: '↩️',
  car: '🚗',
  gift: '🎁',
  rent: '🏘️',
  education: '📚',
  fuel: '⛽',
  pets: '🐾',
  family: '👨‍👩‍👧',
  crypto: '₿',
  'capital appreciation': '📈',
  prize: '🏆',
  offer: '🎟️',
};

function guessCategoryEmoji(name: string, kind: CategoryKind): string {
  const lower = name.toLowerCase();
  if (CATEGORY_EMOJI[lower]) return CATEGORY_EMOJI[lower];
  for (const [k, v] of Object.entries(CATEGORY_EMOJI)) {
    if (lower.includes(k)) return v;
  }
  return kind === 'income' ? '💰' : '🏷️';
}

export interface ImportOptions {
  /** Types chosen for the new accounts, by the name in the file. */
  types: Record<string, AccountType>;
  /** Delete everything in the book first. */
  replace: boolean;
}

export interface ImportResult {
  accountsCreated: number;
  categoriesCreated: number;
  transactionsCreated: number;
  transfersCreated: number;
}

export async function runImport(
  db: DB,
  plan: ImportPlan,
  options: ImportOptions,
  /** Reports how many of the plan's entries are written so far (about every 100). */
  onProgress?: (done: number, total: number) => void,
): Promise<ImportResult> {
  const now = nowIso();
  const total = plan.transactions.length + plan.transfers.length;
  let done = 0;
  const step = () => {
    done++;
    if (done % 100 === 0 || done === total) onProgress?.(done, total);
  };
  const accountIds = new Map<string, string>();
  const categoryIds = new Map<string, string>();
  // Every row created by this import shares one batch + source, so the audit
  // trail can show "imported 4,000 rows" as a collapsible group while still
  // holding a per-row entry — each transaction keeps its own history.
  const batchId = newBatchId();
  let accountsCreated = 0;
  let categoriesCreated = 0;
  const log = { batchId, source: 'csv-import' as const };

  await db.tx(async (tx) => {
    if (options.replace) {
      await tx.exec('DELETE FROM review_flags');
      await tx.exec('DELETE FROM transaction_tags');
      await tx.exec('DELETE FROM tags');
      await tx.exec('DELETE FROM budgets');
      await tx.exec('DELETE FROM card_plans');
      await tx.exec('DELETE FROM recurring_rules');
      await tx.exec('DELETE FROM transactions');
      await tx.exec('DELETE FROM categories');
      await tx.exec('DELETE FROM accounts');
    }

    // Only what the entries need: an account whose rows were all left out isn't made.
    const used = new Set([
      ...plan.transactions.map((t) => t.account),
      ...plan.transfers.flatMap((t) => [t.from, t.to]),
    ]);
    for (const acct of plan.accounts) {
      if (acct.existingId) accountIds.set(acct.name, acct.existingId);
    }
    const newAccounts = plan.accounts.filter((a) => !a.existingId && used.has(a.name));
    accountsCreated = newAccounts.length;
    // Starting over, the main account is the first one everyday money sits in.
    const typeOf = (a: PlanAccount) => options.types[a.name] ?? a.type;
    const main = options.replace
      ? (newAccounts.find((a) => ['cash', 'bank', 'wallet'].includes(typeOf(a))) ?? newAccounts[0])
      : null;
    for (const acct of newAccounts) {
      const id = uuid();
      accountIds.set(acct.name, id);
      const type = typeOf(acct);
      const isMain = acct === main ? 1 : 0;
      // A loan stays out of the total balance, as when one is added by hand.
      const includeInTotal = type === 'loan' ? 0 : 1;
      const icon = ACCOUNT_TYPE_EMOJI[type];
      await tx.exec(
        `INSERT INTO accounts (
          id, name, type, currency, opening_balance_minor, is_main, include_in_total,
          credit_limit_minor, statement_day, due_day, pay_from_account_id,
          color, icon, starts_on, created_at
        ) VALUES (?, ?, ?, ?, ?, ?, ?, NULL, NULL, NULL, NULL, NULL, ?, ?, ?)`,
        [id, acct.name, type, acct.currency, 0, isMain, includeInTotal, icon, '', now],
      );
      await logCreateSnapshot(
        db,
        'account',
        id,
        {
          id,
          name: acct.name,
          type,
          currency: acct.currency,
          opening_balance_minor: 0,
          is_main: isMain,
          include_in_total: includeInTotal,
          credit_limit_minor: null,
          statement_day: null,
          due_day: null,
          pay_from_account_id: null,
          color: null,
          icon,
          starts_on: '',
          archived_at: null,
          created_at: now,
        },
        { ...log, exec: tx },
      );
    }

    const newCategories = plan.categories.filter((c) => !c.existingId);
    categoriesCreated = newCategories.length;
    for (const cat of plan.categories) {
      if (cat.existingId) categoryIds.set(cat.key, cat.existingId);
    }
    let catSort = 0;
    for (const cat of newCategories) {
      const id = uuid();
      categoryIds.set(cat.key, id);
      const icon = guessCategoryEmoji(cat.name, cat.kind);
      await tx.exec(
        `INSERT INTO categories (id, parent_id, name, kind, icon, color, sort_order, created_at)
         VALUES (?, NULL, ?, ?, ?, NULL, ?, ?)`,
        [id, cat.name, cat.kind, icon, catSort, now],
      );
      await logCreateSnapshot(
        db,
        'category',
        id,
        {
          id,
          parent_id: null,
          name: cat.name,
          kind: cat.kind,
          icon,
          color: null,
          sort_order: catSort,
          archived_at: null,
          created_at: now,
        },
        { ...log, exec: tx },
      );
      catSort++;
    }

    for (const t of plan.transactions) {
      step();
      const accountId = accountIds.get(t.account);
      const categoryId = t.category ? categoryIds.get(t.category)! : null;
      if (!accountId) continue;
      const signed = t.kind === 'expense' ? -t.amountMinor : t.amountMinor;
      const txId = uuid();
      await tx.exec(
        `INSERT INTO transactions (
          id, account_id, category_id, amount_minor, kind,
          transfer_peer_id, occurred_on, note, recurring_id, created_at
        ) VALUES (?, ?, ?, ?, ?, NULL, ?, ?, NULL, ?)`,
        [txId, accountId, categoryId, signed, t.kind, t.date, t.note ?? null, now],
      );
      await logCreateSnapshot(
        db,
        'transaction',
        txId,
        {
          id: txId,
          account_id: accountId,
          category_id: categoryId,
          amount_minor: signed,
          kind: t.kind,
          transfer_peer_id: null,
          occurred_on: t.date,
          note: t.note ?? null,
          recurring_id: null,
          created_at: now,
        },
        { ...log, exec: tx },
      );
    }

    for (const tr of plan.transfers) {
      step();
      const fromId = accountIds.get(tr.from);
      const toId = accountIds.get(tr.to);
      if (!fromId || !toId) continue;
      const a = uuid();
      const b = uuid();
      await tx.exec(
        `INSERT INTO transactions (id, account_id, category_id, amount_minor, kind, transfer_peer_id, occurred_on, note, recurring_id, created_at)
         VALUES (?, ?, NULL, ?, 'transfer', ?, ?, ?, NULL, ?)`,
        [a, fromId, -tr.amountMinor, b, tr.date, tr.note ?? null, now],
      );
      await tx.exec(
        `INSERT INTO transactions (id, account_id, category_id, amount_minor, kind, transfer_peer_id, occurred_on, note, recurring_id, created_at)
         VALUES (?, ?, NULL, ?, 'transfer', ?, ?, ?, NULL, ?)`,
        [b, toId, tr.amountMinor, a, tr.date, tr.note ?? null, now],
      );
      await logCreateSnapshot(
        db,
        'transaction',
        a,
        {
          id: a,
          account_id: fromId,
          category_id: null,
          amount_minor: -tr.amountMinor,
          kind: 'transfer',
          transfer_peer_id: b,
          occurred_on: tr.date,
          note: tr.note ?? null,
          recurring_id: null,
          created_at: now,
        },
        { ...log, exec: tx },
      );
      await logCreateSnapshot(
        db,
        'transaction',
        b,
        {
          id: b,
          account_id: toId,
          category_id: null,
          amount_minor: tr.amountMinor,
          kind: 'transfer',
          transfer_peer_id: a,
          occurred_on: tr.date,
          note: tr.note ?? null,
          recurring_id: null,
          created_at: now,
        },
        { ...log, exec: tx },
      );
    }
  });

  return {
    accountsCreated,
    categoriesCreated,
    transactionsCreated: plan.transactions.length,
    transfersCreated: plan.transfers.length,
  };
}
