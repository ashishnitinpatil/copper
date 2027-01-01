import type { Account, AccountType, Category } from '@/db/types';
import { parseAmount } from '@/lib/money';
import {
  findAlreadyAdded,
  matchAccount,
  matchCategory,
  norm,
  type Candidate,
  type Existing,
  type Kind,
  type SheetRow,
} from '@/features/bulkAdd/pasteRows';

// Works out what a CSV file would add to the book, before anything is written:
// which accounts and categories are already there, which are new, and which
// rows are already in or can't be read.

/** The template people can download: every column Copper reads, by example. */
export const TEMPLATE_CSV = `Date,Amount,Type,Account,To account,Category,Note,Currency
2026-11-01,3200,income,Bank,,Salary,November salary,USD
2026-11-02,45.90,expense,Credit card,,Groceries,"Milk, eggs, bread",USD
2026-11-03,200,transfer,Bank,Cash,,From the ATM,USD
`;

export interface PlanAccount {
  /** As written in the file. */
  name: string;
  currency: string;
  /** The account in Copper its rows go to, or null to make a new one. */
  existingId: string | null;
  type: AccountType;
}

export interface PlanCategory {
  key: string;
  name: string;
  kind: Kind;
  existingId: string | null;
}

export interface PlanTransaction {
  date: string;
  account: string;
  /** PlanCategory.key, or null for none. */
  category: string | null;
  amountMinor: number;
  kind: Kind;
  note: string | null;
}

export interface PlanTransfer {
  date: string;
  from: string;
  to: string;
  amountMinor: number;
  note: string | null;
}

export interface ImportPlan {
  accounts: PlanAccount[];
  categories: PlanCategory[];
  transactions: PlanTransaction[];
  transfers: PlanTransfer[];
  /** Rows left out, each with why. */
  skipped: { row: string; reason: string }[];
  /** Rows left out because the book has the same entry on the same day. */
  alreadyIn: number;
  /**
   * Rows that look like an entry a few days apart (a card purchase typed in on
   * the day, posted by the bank later), or transfers whose receiving side is in
   * already. Left out unless asked for.
   */
  near: { date: string; account: string; amountMinor: number; currency: string; bookDate: string }[];
  /** Accounts whose balance leaves out entries this old, and how many there are. */
  beforeStart: { name: string; startsOn: string; rows: number }[];
}

export interface PlanContext {
  /** What's in the book now; empty when it's being replaced. */
  accounts: Account[];
  categories: Category[];
  transactions: Existing[];
  /** Where rows that name no account go. */
  defaultAccount: string;
  defaultCurrency: string;
  /** The person's own choice per account name: an account's id, or null for a new one. */
  links: Record<string, string | null>;
  /** Money in and money out the other way round, as some card files have them. */
  flip?: boolean;
  /** Import the `near` rows too. */
  includeNear?: boolean;
}

/** Why a file can't be imported at all, or null when it has what's needed. */
export function missingColumns(rows: SheetRow[], columns: string[]): string | null {
  if (rows.length === 0) return 'This file has no rows.';
  const missing = [
    !columns.includes('date') && 'a Date column',
    !columns.includes('amount') && !columns.includes('out') && !columns.includes('in') && 'an Amount column',
  ].filter(Boolean);
  return missing.length > 0 ? `Couldn’t find ${missing.join(' or ')}. Name the columns as in the template and try again.` : null;
}

function guessAccountType(name: string): AccountType {
  const n = name.toLowerCase();
  if (/(^|\s)cc$|\bcredit\b|\bcard\b|\bamex\b|\bvisa\b|mastercard/.test(n)) return 'credit_card';
  if (/\bcash\b/.test(n)) return 'cash';
  if (/\bloan\b|mortgage/.test(n)) return 'loan';
  if (/wallet|paypal|paytm/.test(n)) return 'wallet';
  if (/savings?|bank|checking|chequing|current/.test(n)) return 'bank';
  return 'other';
}

const sameAccount = (a: PlanAccount, b: PlanAccount) => a === b || (!!a.existingId && a.existingId === b.existingId);

const TWO_CURRENCIES = 'a transfer between two currencies: add it in Copper, with both amounts';

/** An entry to import, signed as it leaves `acct`; a transfer also has `to`. */
interface Draft {
  acct: PlanAccount;
  to: PlanAccount | null;
  date: string;
  minor: number;
  category: string;
  note: string | null;
}

export function planImport(rows: SheetRow[], ctx: PlanContext): ImportPlan {
  const accounts = new Map<string, PlanAccount>();
  const skipped: ImportPlan['skipped'] = [];
  const drafts: Draft[] = [];

  // One in use wins over an archived one of the same name.
  const active = ctx.accounts.filter((a) => !a.archived_at);
  const activeCategories = ctx.categories.filter((c) => !c.archived_at);

  /** The account a row names. `fallback`: a new one's currency when the row gives none for it. */
  const accountFor = (written: string, currency: string, fallback = ctx.defaultCurrency): PlanAccount => {
    const name = written.trim() || ctx.defaultAccount;
    const key = norm(name);
    const known = accounts.get(key);
    if (known) return known;
    const id = name in ctx.links ? ctx.links[name] : (matchAccount(name, active) ?? matchAccount(name, ctx.accounts));
    const existing = ctx.accounts.find((a) => a.id === id);
    const acct: PlanAccount = {
      name,
      currency: existing?.currency ?? (currency || fallback),
      existingId: existing?.id ?? null,
      type: existing?.type ?? guessAccountType(name),
    };
    accounts.set(key, acct);
    return acct;
  };

  // Transfers written as two rows (money out of one account, into another), as
  // Copper's own CSV export has them: paired up once every row is read.
  const halves: { row: SheetRow; draft: Draft }[] = [];

  for (const row of rows) {
    const skip = (reason: string) => skipped.push({ row: row.text, reason });
    if (!row.date) {
      skip('no date Copper can read');
      continue;
    }
    const currency = row.currency.trim().toUpperCase();
    if (currency && !/^[A-Z]{3}$/.test(currency)) {
      skip(`“${row.currency}” isn’t a currency code like USD`);
      continue;
    }
    const acct = accountFor(row.account, currency);
    if (currency && currency !== acct.currency) {
      skip(`${acct.name} is in ${acct.currency}, not ${currency}`);
      continue;
    }
    const amount = Math.abs(parseAmount(row.amount, acct.currency) ?? 0);
    if (!amount) {
      skip('no amount');
      continue;
    }
    const isOut = (row.kind !== 'income') !== !!ctx.flip;
    const draft: Draft = {
      acct,
      to: null,
      date: row.date,
      minor: isOut ? -amount : amount,
      category: row.category.trim(),
      note: row.note.trim() || null,
    };
    if (!row.transfer) {
      drafts.push(draft);
    } else if (!row.toAccount.trim()) {
      halves.push({ row, draft });
    } else {
      const to = accountFor(row.toAccount, '', acct.currency);
      if (sameAccount(to, acct)) skip('a transfer needs two different accounts');
      else if (to.currency !== acct.currency) skip(TWO_CURRENCIES);
      else drafts.push({ ...draft, to, minor: -amount });
    }
  }

  // Money in, waiting for its money out: by day, then the same amount and currency.
  const incoming = new Map<string, typeof halves>();
  for (const h of halves) {
    if (h.draft.minor > 0) incoming.set(h.draft.date, [...(incoming.get(h.draft.date) ?? []), h]);
  }
  const takePeer = (out: Draft, fits: (d: Draft) => boolean) => {
    const pool = incoming.get(out.date) ?? [];
    const i = pool.findIndex((h) => !sameAccount(h.draft.acct, out.acct) && fits(h.draft));
    return i < 0 ? null : pool.splice(i, 1)[0];
  };
  const alone: typeof halves = [];
  for (const h of halves) {
    const out = h.draft;
    if (out.minor > 0) continue;
    const peer = takePeer(out, (d) => d.minor === -out.minor && d.acct.currency === out.acct.currency);
    if (peer) drafts.push({ ...out, to: peer.draft.acct, note: out.note ?? peer.draft.note });
    else alone.push(h);
  }
  for (const h of alone) {
    const peer = takePeer(h.draft, (d) => d.acct.currency !== h.draft.acct.currency);
    if (peer) {
      skipped.push({ row: h.row.text, reason: TWO_CURRENCIES }, { row: peer.row.text, reason: TWO_CURRENCIES });
    } else {
      // A bank's "transfer" to or from someone else: money out or in like any other.
      drafts.push(h.draft);
    }
  }
  for (const pool of incoming.values()) drafts.push(...pool.map((h) => h.draft));

  // What the book has already. A transfer's other side is matched too, so it
  // doesn't vouch for some other row.
  const candidates: Candidate[] = [];
  drafts.forEach((d, i) => {
    if (d.acct.existingId) {
      candidates.push({ key: i * 2, accountId: d.acct.existingId, date: d.date, amountMinor: d.minor });
    }
    if (d.to?.existingId) {
      candidates.push({ key: i * 2 + 1, accountId: d.to.existingId, date: d.date, amountMinor: -d.minor });
    }
  });
  const found = findAlreadyAdded(candidates, ctx.transactions);

  const categories = new Map<string, PlanCategory>();
  const transactions: PlanTransaction[] = [];
  const transfers: PlanTransfer[] = [];
  const near: ImportPlan['near'] = [];
  const beforeStart = new Map<string, ImportPlan['beforeStart'][number]>();
  let alreadyIn = 0;

  drafts.forEach((d, i) => {
    const { acct, to, date, minor, note } = d;
    const match = found.get(i * 2);
    // Only the receiving side is in: most likely entered there on its own.
    const received = match ? undefined : found.get(i * 2 + 1);
    if (match?.occurred_on === date) {
      alreadyIn++;
      return;
    }
    if (match || received) {
      near.push({
        date,
        account: received ? to!.name : acct.name,
        amountMinor: received ? -minor : minor,
        currency: acct.currency,
        bookDate: (match ?? received)!.occurred_on,
      });
      if (!ctx.includeNear) return;
    }
    for (const a of to ? [acct, to] : [acct]) {
      const startsOn = ctx.accounts.find((x) => x.id === a.existingId)?.starts_on;
      if (!startsOn || date >= startsOn) continue;
      const entry = beforeStart.get(a.existingId!) ?? { name: a.name, startsOn, rows: 0 };
      entry.rows++;
      beforeStart.set(a.existingId!, entry);
    }
    if (to) {
      transfers.push({ date, from: acct.name, to: to.name, amountMinor: -minor, note });
      return;
    }
    const kind: Kind = minor < 0 ? 'expense' : 'income';
    const key = d.category ? `${kind}|${norm(d.category)}` : null;
    if (key && !categories.has(key)) {
      const existingId =
        matchCategory(d.category, activeCategories, kind) ?? matchCategory(d.category, ctx.categories, kind);
      categories.set(key, { key, name: d.category, kind, existingId });
    }
    transactions.push({ date, account: acct.name, category: key, amountMinor: Math.abs(minor), kind, note });
  });

  return {
    accounts: [...accounts.values()],
    categories: [...categories.values()],
    transactions,
    transfers,
    skipped,
    alreadyIn,
    near,
    beforeStart: [...beforeStart.values()],
  };
}
