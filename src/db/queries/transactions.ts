import type { DB } from '../wasm';
import type { AccountType, Transaction, TransactionKind } from '../types';
import { uuid } from '../uuid';
import { nowIso, toDateString } from '@/lib/dates';
import { logCreate, logCreateSnapshot, logUpdate, logDelete, newBatchId, snapshotEntity } from '../changeLog';
import { fuzzyScore } from '@/lib/fuzzy';
import { parseAmount, getCurrency } from '@/lib/money';
import type { PastNote } from '@/lib/noteSuggestions';
import { followPlanTransaction } from './cardPlans';
import { tagNewEntry } from './tags';

export interface TransactionInput {
  account_id: string;
  category_id: string | null;
  amount_minor: number;
  kind: TransactionKind;
  occurred_on?: string;
  note?: string | null;
  recurring_id?: string | null;
}

export interface TransactionWithMeta extends Transaction {
  account_name: string;
  account_currency: string;
  account_type: AccountType;
  account_icon: string | null;
  category_name: string | null;
  category_icon: string | null;
  category_color: string | null;
  // The other side of a transfer (absent from queries that don't join it).
  peer_account_name?: string | null;
  peer_account_currency?: string | null;
  peer_amount_minor?: number | null;
  /** The other side is a loan with its terms set (1), so this is a payment into it. */
  peer_is_loan?: number | null;
  /** This row's account is a loan with its terms set (1). */
  account_is_loan?: number | null;
  /** On a loan payment's outgoing leg: its interest, insurance and fees (negative), shown with it. */
  interest_minor?: number | null;
  /** The insurance part of interest_minor (negative), when there is any. */
  insurance_minor?: number | null;
  /** The fees part of interest_minor (negative), when there are any. */
  fee_minor?: number | null;
}

// A loan with its terms filled in. A loan account without them is a plain
// balance (say, a debt brought over from another app) and its transfers stay transfers.
const termedLoan = (a: string) =>
  `(${a}.type = 'loan' AND (${a}.loan_principal_minor IS NOT NULL OR ${a}.loan_payment_minor IS NOT NULL OR ${a}.loan_rate_bp IS NOT NULL))`;

// A transfer is two rows, one per account. Joined to its other leg so a row
// can say "Cash → HDFC".
const PEER_COLUMNS = `pa.name AS peer_account_name, pa.currency AS peer_account_currency, p.amount_minor AS peer_amount_minor,
  ${termedLoan('pa')} AS peer_is_loan`;
const PEER_JOIN = `LEFT JOIN transactions p ON p.id = t.transfer_peer_id LEFT JOIN accounts pa ON pa.id = p.account_id`;
// Listing every account, a transfer shows once: keep the sending leg (the
// negative one; the lower id if a legacy pair has equal amounts).
const ONE_ROW_PER_TRANSFER = `NOT (p.id IS NOT NULL AND (t.amount_minor > p.amount_minor OR (t.amount_minor = p.amount_minor AND t.id > p.id)))`;
// Filtered to one account, its own leg is the one to show; a tag sits on one
// leg only, so dropping either could hide the transfer altogether.
const showsBothLegs = (filter: TransactionFilter) => !!filter.accountId || !!filter.tagId;

/**
 * A loan payment is shown as one entry: its interest folds into the transfer leg
 * it belongs to when both are in the list. Shown without it (filtered to the
 * interest's category, say), the interest stays a row of its own.
 */
function foldLoanInterest(rows: TransactionWithMeta[]): TransactionWithMeta[] {
  const ids = new Set(rows.map((r) => r.id));
  // Leg id → its interest, insurance and fees. New rows, not edits: a row may be folded again.
  const interest = new Map<string, number>();
  const insurance = new Map<string, number>();
  const fee = new Map<string, number>();
  const add = (m: Map<string, number>, id: string, n: number) => m.set(id, (m.get(id) ?? 0) + n);
  for (const r of rows) {
    if (r.payment_of && ids.has(r.payment_of)) {
      add(interest, r.payment_of, r.amount_minor);
      if (r.payment_part === 'insurance') add(insurance, r.payment_of, r.amount_minor);
      if (r.payment_part === 'fee') add(fee, r.payment_of, r.amount_minor);
    }
  }
  if (interest.size === 0) return rows;
  return rows
    .filter((r) => !(r.payment_of && ids.has(r.payment_of)))
    .map((r) =>
      interest.has(r.id)
        ? { ...r, interest_minor: interest.get(r.id)!, insurance_minor: insurance.get(r.id) ?? null, fee_minor: fee.get(r.id) ?? null }
        : r,
    );
}

/** `ids` plus every row entered with them: a transfer's other leg, a loan payment's interest. */
async function withLinkedRows(db: DB, ids: string[]): Promise<string[]> {
  const all = new Set(ids);
  // Two rounds reach from a payment's interest to its legs, and from either leg to the rest.
  for (let round = 0; round < 2; round++) {
    const list = [...all];
    const ph = list.map(() => '?').join(', ');
    const linked = await db.execO<{ id: string | null }>(
      `SELECT transfer_peer_id AS id FROM transactions WHERE id IN (${ph})
       UNION SELECT payment_of FROM transactions WHERE id IN (${ph})
       UNION SELECT id FROM transactions WHERE payment_of IN (${ph})`,
      [...list, ...list, ...list],
    );
    for (const l of linked) if (l.id) all.add(l.id);
  }
  return [...all];
}

export interface TransactionFilter {
  /** Just this entry. */
  id?: string;
  accountId?: string;
  categoryId?: string;
  tagId?: string;
  kind?: TransactionKind;
  dateFrom?: string;
  dateTo?: string;
  search?: string;
  limit?: number;
  offset?: number;
  /**
   * Largest first instead of newest: what one minor unit of each currency is
   * worth in the main one, so amounts in different currencies compare fairly.
   * A currency left out counts one for one.
   */
  byAmount?: Record<string, number>;
}

// Largest first across every account leaves transfers out: they move your own
// money, they aren't money in or out. For one account they are, so they stay
// (and asking for transfers shows them).
const hidesTransfers = (f: TransactionFilter) => !!f.byAmount && !f.accountId && f.kind !== 'transfer';

// Whether a loan payment's parts (interest, insurance, fees) are listed inside
// it: when its paying leg is listed too. Then they're read with it, so a page
// counts the payment once and (largest first) it ranks by all it cost.
const foldsParts = (f: TransactionFilter) => !f.categoryId && !f.kind && !f.tagId && !hidesTransfers(f);
const NOT_A_LISTED_PART = `NOT (t.payment_of IS NOT NULL AND EXISTS (SELECT 1 FROM transactions l WHERE l.id = t.payment_of))`;

// ORDER BY for TransactionFilter.byAmount: the entry's size in the main currency.
function amountOrder(weights: Record<string, number>, withParts: boolean, params: (string | number)[]): string {
  const cases = Object.entries(weights).map(([currency, w]) => {
    params.push(currency, w);
    return 'WHEN ? THEN ?';
  });
  const weight = cases.length ? `(CASE a.currency ${cases.join(' ')} ELSE 1 END)` : '1';
  const amount = withParts
    ? 't.amount_minor + COALESCE((SELECT SUM(x.amount_minor) FROM transactions x WHERE x.payment_of = t.id), 0)'
    : 't.amount_minor';
  return `ABS(${amount}) * ${weight} DESC, t.occurred_on DESC, t.created_at DESC`;
}

/** The same order, for rows already read and folded (search ranks in JS). */
function byWeightedAmount(weights: Record<string, number>) {
  const size = (t: TransactionWithMeta) =>
    Math.abs(t.amount_minor + (t.interest_minor ?? 0)) * (weights[t.account_currency] ?? 1);
  return (x: TransactionWithMeta, y: TransactionWithMeta) =>
    size(y) - size(x) || y.occurred_on.localeCompare(x.occurred_on);
}

// A just-written entry, read inside the write, for its Activity line.
async function snapshotIn(tx: Parameters<Parameters<DB['tx']>[0]>[0], id: string): Promise<Record<string, unknown>> {
  const [row] = await tx.execO<Record<string, unknown>>('SELECT * FROM transactions WHERE id = ?', [id]);
  return row;
}

export async function createTransaction(db: DB, input: TransactionInput, tagIds: string[] = []): Promise<string> {
  const id = uuid();
  const signedAmount = input.kind === 'expense' ? -Math.abs(input.amount_minor) : Math.abs(input.amount_minor);
  // The entry and its Activity line in one write: saved the moment it's in,
  // not after whatever the new entry made the open pages re-read.
  await db.tx(async (tx) => {
    await tx.exec(
      `INSERT INTO transactions (
        id, account_id, category_id, amount_minor, kind,
        occurred_on, note, recurring_id, created_at
      ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)`,
      [
        id,
        input.account_id,
        input.category_id,
        input.kind === 'transfer' ? input.amount_minor : signedAmount,
        input.kind,
        input.occurred_on ?? toDateString(),
        input.note ?? null,
        input.recurring_id ?? null,
        nowIso(),
      ],
    );
    await tagNewEntry(tx, id, tagIds);
    await logCreateSnapshot(db, 'transaction', id, await snapshotIn(tx, id), { exec: tx });
  });
  return id;
}

/** Entries on these accounts between two dates, to spot a pasted row that's already in. */
export async function listEntriesBetween(
  db: DB,
  accountIds: string[],
  from: string,
  to: string,
): Promise<{ id: string; account_id: string; occurred_on: string; amount_minor: number; note: string | null; category_name: string | null }[]> {
  if (accountIds.length === 0) return [];
  return db.execO(
    `SELECT t.id, t.account_id, t.occurred_on, t.amount_minor, t.note, c.name AS category_name
     FROM transactions t LEFT JOIN categories c ON c.id = t.category_id
     WHERE t.account_id IN (${accountIds.map(() => '?').join(', ')}) AND t.occurred_on BETWEEN ? AND ?`,
    [...accountIds, from, to],
  );
}

/** Add many entries at once, as one change in the Activity log (and one Undo). */
export async function createTransactions(db: DB, inputs: TransactionInput[], tagIds: string[] = []): Promise<string[]> {
  const ids = inputs.map(() => uuid());
  const now = nowIso();
  await db.tx(async (tx) => {
    for (const [i, input] of inputs.entries()) {
      const amount = input.kind === 'expense' ? -Math.abs(input.amount_minor) : Math.abs(input.amount_minor);
      await tx.exec(
        `INSERT INTO transactions (id, account_id, category_id, amount_minor, kind, occurred_on, note, created_at)
         VALUES (?, ?, ?, ?, ?, ?, ?, ?)`,
        [ids[i], input.account_id, input.category_id, amount, input.kind, input.occurred_on ?? toDateString(), input.note ?? null, now],
      );
      await tagNewEntry(tx, ids[i], tagIds);
    }
  });
  const log = { batchId: ids.length > 1 ? newBatchId() : null, source: 'bulk-add' };
  for (const id of ids) await logCreate(db, 'transaction', id, log);
  return ids;
}

export async function updateTransaction(
  db: DB,
  id: string,
  input: TransactionInput,
): Promise<void> {
  const before = await snapshotEntity(db, 'transaction', id);
  const signedAmount = input.kind === 'expense' ? -Math.abs(input.amount_minor) : Math.abs(input.amount_minor);
  await db.exec(
    `UPDATE transactions SET
      account_id = ?, category_id = ?, amount_minor = ?, kind = ?,
      occurred_on = ?, note = ?
     WHERE id = ?`,
    [
      input.account_id,
      input.category_id,
      input.kind === 'transfer' ? input.amount_minor : signedAmount,
      input.kind,
      input.occurred_on ?? toDateString(),
      input.note ?? null,
      id,
    ],
  );
  await logUpdate(db, 'transaction', id, before);
  await followPlanTransaction(db, id, before as Transaction | null);
}

export async function deleteTransaction(db: DB, id: string): Promise<void> {
  const ids = await withLinkedRows(db, [id]);
  const ph = ids.map(() => '?').join(', ');
  const rows = await db.execO<Transaction>(`SELECT * FROM transactions WHERE id IN (${ph})`, ids);
  if (rows.length === 0) return;
  // One batch ties a transfer's legs (and a loan payment's interest) together.
  const batchId = rows.length > 1 ? newBatchId() : null;
  const source = rows.some((r) => r.payment_of) ? 'loan-payment' : undefined;
  await db.tx(async (tx) => {
    await tx.exec(`DELETE FROM transactions WHERE id IN (${ph})`, ids);
    for (const row of rows) {
      await logDelete(db, 'transaction', row as unknown as Record<string, unknown>, { exec: tx, batchId, source });
    }
  });
}

/** Set the category on many transactions at once. Transfers are skipped (they carry no category). */
export async function bulkSetCategory(
  db: DB,
  ids: string[],
  categoryId: string | null,
): Promise<void> {
  if (ids.length === 0) return;
  const placeholders = ids.map(() => '?').join(', ');
  // Only rows of the category's own kind change: an income category on an
  // expense would count it in the wrong reports.
  const kindMatches = categoryId ? 'kind = (SELECT kind FROM categories WHERE id = ?)' : "kind != 'transfer'";
  const kindParams = categoryId ? [categoryId] : [];
  // Snapshot the rows that will actually change (transfers are excluded) so we
  // can log a per-row update for each — keeping every transaction's history
  // complete even when the category is set in bulk.
  const before = await db.execO<Transaction>(
    `SELECT * FROM transactions WHERE id IN (${placeholders}) AND ${kindMatches}`,
    [...ids, ...kindParams],
  );
  await db.exec(
    `UPDATE transactions SET category_id = ?
     WHERE id IN (${placeholders}) AND ${kindMatches}`,
    [categoryId, ...ids, ...kindParams],
  );
  const batchId = before.length > 1 ? newBatchId() : null;
  for (const row of before) {
    await logUpdate(db, 'transaction', row.id, row as unknown as Record<string, unknown>, {
      batchId,
      source: 'bulk-category',
    });
  }
}

/** Delete many transactions, pulling in a transfer's other leg and a loan payment's interest. */
export async function bulkDeleteTransactions(db: DB, ids: string[]): Promise<void> {
  if (ids.length === 0) return;
  const allIds = await withLinkedRows(db, ids);
  const delPlaceholders = allIds.map(() => '?').join(', ');
  // Snapshot every row (including pulled-in transfer peers) before deleting, so
  // each delete keeps its last-known state in the audit trail.
  const before = await db.execO<Transaction>(
    `SELECT * FROM transactions WHERE id IN (${delPlaceholders})`,
    allIds,
  );
  const batchId = before.length > 1 ? newBatchId() : null;
  await db.tx(async (tx) => {
    await tx.exec(`DELETE FROM transactions WHERE id IN (${delPlaceholders})`, allIds);
    for (const row of before) {
      await logDelete(db, 'transaction', row as unknown as Record<string, unknown>, {
        exec: tx,
        batchId,
        source: 'bulk-delete',
      });
    }
  });
}

export async function listTransactions(
  db: DB,
  filter: TransactionFilter = {},
): Promise<TransactionWithMeta[]> {
  const where: string[] = [];
  const params: (string | number)[] = [];

  if (filter.id) {
    where.push('t.id = ?');
    params.push(filter.id);
  }
  if (filter.accountId) {
    where.push('t.account_id = ?');
    params.push(filter.accountId);
  }
  if (filter.categoryId) {
    where.push('t.category_id = ?');
    params.push(filter.categoryId);
  }
  if (filter.tagId) {
    where.push(
      'EXISTS (SELECT 1 FROM transaction_tags tt WHERE tt.transaction_id = t.id AND tt.tag_id = ?)',
    );
    params.push(filter.tagId);
  }
  if (filter.kind) {
    where.push('t.kind = ?');
    params.push(filter.kind);
  }
  if (filter.dateFrom) {
    where.push('t.occurred_on >= ?');
    params.push(filter.dateFrom);
  }
  if (filter.dateTo) {
    where.push('t.occurred_on <= ?');
    params.push(filter.dateTo);
  }
  // One asked for by id is wanted whichever side of a transfer it is.
  if (!filter.id && !showsBothLegs(filter)) where.push(ONE_ROW_PER_TRANSFER);
  if (hidesTransfers(filter)) where.push("t.kind != 'transfer'");
  const withParts = foldsParts(filter);
  if (withParts) where.push(NOT_A_LISTED_PART);
  if (filter.search) {
    where.push('(t.note LIKE ? OR c.name LIKE ?)');
    const q = `%${filter.search}%`;
    params.push(q, q);
  }

  const limit = filter.limit ?? 200;
  const offset = filter.offset ?? 0;
  const orderParams: (string | number)[] = [];
  const order = filter.byAmount
    ? amountOrder(filter.byAmount, withParts, orderParams)
    : 't.occurred_on DESC, t.created_at DESC';

  const sql = `${LIST_SELECT}
    ${where.length ? 'WHERE ' + where.join(' AND ') : ''}
    ORDER BY ${order}
    LIMIT ? OFFSET ?
  `;
  params.push(...orderParams, limit, offset);
  const rows = await db.execO<TransactionWithMeta>(sql, params);
  if (!withParts) return foldLoanInterest(rows);
  // The loan payments' parts, read for the payments on this page.
  const legs = rows.filter((r) => r.kind === 'transfer').map((r) => r.id);
  const parts = legs.length
    ? await db.execO<TransactionWithMeta>(`${LIST_SELECT} WHERE t.payment_of IN (${legs.map(() => '?').join(', ')})`, legs)
    : [];
  return foldLoanInterest([...rows, ...parts]);
}

// Each entry with what the list shows beside it: account, category, the other side of a transfer.
const LIST_SELECT = `
    SELECT t.*, a.name AS account_name, a.currency AS account_currency, a.type AS account_type, a.icon AS account_icon, ${termedLoan('a')} AS account_is_loan,
           c.name AS category_name, c.icon AS category_icon, c.color AS category_color, ${PEER_COLUMNS}
    FROM transactions t
    JOIN accounts a ON a.id = t.account_id
    LEFT JOIN categories c ON c.id = t.category_id
    ${PEER_JOIN}`;

/**
 * How many minor units to collapse so an amount query matches at the precision
 * the user typed. `48` (0 decimals) → divisor 100 (match the whole unit); `48.9`
 * (1 decimal) → divisor 10; `48.99` (2 decimals) → divisor 1 (exact). Never
 * finer than the currency's own precision.
 */
function amountDivisorFor(query: string, currency: string): number {
  const { decimals } = getCurrency(currency);
  const frac = query.replace(/[, _]/g, '').split('.')[1] ?? '';
  const typed = Math.min(frac.length, decimals);
  return 10 ** (decimals - typed);
}

/**
 * Search transactions by free text (typo-tolerant, fuzzy-ranked) and/or amount.
 * A numeric query matches transactions whose absolute amount equals it; text is
 * matched fuzzily across note, category and account name. The structured filters
 * still apply and narrow the candidate set first; ranking happens in JS since
 * SQLite here has no full-text or edit-distance support. Returns the best
 * matches, highest relevance first.
 */
export async function searchTransactions(
  db: DB,
  query: string,
  filter: TransactionFilter = {},
  currency = 'USD',
): Promise<TransactionWithMeta[]> {
  const q = query.trim();
  if (!q) return listTransactions(db, filter);

  const where: string[] = [];
  const params: (string | number)[] = [];
  if (filter.accountId) {
    where.push('t.account_id = ?');
    params.push(filter.accountId);
  }
  if (filter.categoryId) {
    where.push('t.category_id = ?');
    params.push(filter.categoryId);
  }
  if (filter.tagId) {
    where.push(
      'EXISTS (SELECT 1 FROM transaction_tags tt WHERE tt.transaction_id = t.id AND tt.tag_id = ?)',
    );
    params.push(filter.tagId);
  }
  if (filter.kind) {
    where.push('t.kind = ?');
    params.push(filter.kind);
  }
  if (filter.dateFrom) {
    where.push('t.occurred_on >= ?');
    params.push(filter.dateFrom);
  }
  if (filter.dateTo) {
    where.push('t.occurred_on <= ?');
    params.push(filter.dateTo);
  }
  if (!showsBothLegs(filter)) where.push(ONE_ROW_PER_TRANSFER);
  if (hidesTransfers(filter)) where.push("t.kind != 'transfer'");

  // Pull the filtered candidates (capped for safety) and rank them in JS.
  const candidates = await db.execO<TransactionWithMeta>(
    `SELECT t.*, a.name AS account_name, a.currency AS account_currency, a.type AS account_type, a.icon AS account_icon, ${termedLoan('a')} AS account_is_loan,
            c.name AS category_name, c.icon AS category_icon, c.color AS category_color, ${PEER_COLUMNS}
     FROM transactions t
     JOIN accounts a ON a.id = t.account_id
     LEFT JOIN categories c ON c.id = t.category_id
     ${PEER_JOIN}
     ${where.length ? 'WHERE ' + where.join(' AND ') : ''}
     ORDER BY t.occurred_on DESC, t.created_at DESC
     LIMIT 20000`,
    params,
  );

  const amountMinor = parseAmount(q, currency);
  const absAmount = amountMinor != null ? Math.abs(amountMinor) : null;
  // Match amounts at the precision the user typed: "1467" finds 1467.00–1467.99,
  // "48.9" finds 48.90–48.99, "48.99" matches exactly. We compare both values
  // truncated to the typed number of decimals (`amountDivisor` drops the rest).
  const amountDivisor = amountDivisorFor(q, currency);

  const scored: { row: TransactionWithMeta; score: number }[] = [];
  for (const row of candidates) {
    let score = 0;
    if (absAmount != null) {
      const rowAbs = Math.abs(row.amount_minor);
      if (Math.floor(rowAbs / amountDivisor) === Math.floor(absAmount / amountDivisor)) {
        score = 1;
      }
    }
    const text = `${row.note ?? ''} ${row.category_name ?? ''} ${row.account_name} ${row.peer_account_name ?? ''}`;
    const textScore = fuzzyScore(q, text);
    if (textScore > score) score = textScore;
    if (score > 0) scored.push({ row, score });
  }
  scored.sort(
    (x, y) => y.score - x.score || y.row.occurred_on.localeCompare(x.row.occurred_on),
  );
  // Folded before the page is cut: a payment and its interest count as one entry.
  const matches = foldLoanInterest(scored.map((s) => s.row));
  // Largest first: every match by size (what it cost all told), not just the closest few.
  if (filter.byAmount) matches.sort(byWeightedAmount(filter.byAmount));
  return matches.slice(0, filter.limit ?? 500);
}

export async function countTransactions(db: DB, filter: TransactionFilter = {}): Promise<number> {
  const where: string[] = [];
  const params: (string | number)[] = [];

  if (filter.accountId) {
    where.push('account_id = ?');
    params.push(filter.accountId);
  }
  if (filter.categoryId) {
    where.push('category_id = ?');
    params.push(filter.categoryId);
  }
  if (filter.dateFrom) {
    where.push('occurred_on >= ?');
    params.push(filter.dateFrom);
  }
  if (filter.kind) {
    where.push('kind = ?');
    params.push(filter.kind);
  }
  if (filter.dateTo) {
    where.push('occurred_on <= ?');
    params.push(filter.dateTo);
  }

  const rows = await db.execO<{ c: number }>(
    `SELECT COUNT(*) AS c FROM transactions ${where.length ? 'WHERE ' + where.join(' AND ') : ''}`,
    params,
  );
  return rows[0]?.c ?? 0;
}

export interface TransferInput {
  from_account_id: string;
  to_account_id: string;
  /** Amount sent, in the from-account's currency. */
  amount_minor: number;
  /** Amount received, in the to-account's currency. Defaults to the amount sent
   *  — only differs when the two accounts hold different currencies. */
  to_amount_minor?: number;
  occurred_on?: string;
  note?: string | null;
}

export interface TransferLegs {
  /** The leg that left an account (negative amount). */
  from: Transaction;
  /** The leg that arrived (positive amount). */
  to: Transaction;
}

/** Both legs of the transfer that `id` (either leg) belongs to. */
export async function getTransfer(db: DB, id: string): Promise<TransferLegs | null> {
  const [leg] = await db.execO<Transaction>('SELECT * FROM transactions WHERE id = ?', [id]);
  if (!leg || leg.kind !== 'transfer' || !leg.transfer_peer_id) return null;
  const [peer] = await db.execO<Transaction>('SELECT * FROM transactions WHERE id = ?', [
    leg.transfer_peer_id,
  ]);
  if (!peer) return null;
  return leg.amount_minor < 0 ? { from: leg, to: peer } : { from: peer, to: leg };
}

/** Change a transfer: both legs move together, logged as one change. */
export async function updateTransfer(db: DB, id: string, input: TransferInput): Promise<void> {
  const legs = await getTransfer(db, id);
  if (!legs) throw new Error('Transfer not found');
  const amount = Math.abs(input.amount_minor);
  const toAmount = Math.abs(input.to_amount_minor ?? input.amount_minor);
  const occurred = input.occurred_on ?? legs.from.occurred_on;
  const beforeFrom = await snapshotEntity(db, 'transaction', legs.from.id);
  const beforeTo = await snapshotEntity(db, 'transaction', legs.to.id);
  await db.tx(async (tx) => {
    await tx.exec(
      'UPDATE transactions SET account_id = ?, amount_minor = ?, occurred_on = ?, note = ? WHERE id = ?',
      [input.from_account_id, -amount, occurred, input.note ?? null, legs.from.id],
    );
    await tx.exec(
      'UPDATE transactions SET account_id = ?, amount_minor = ?, occurred_on = ?, note = ? WHERE id = ?',
      [input.to_account_id, toAmount, occurred, input.note ?? null, legs.to.id],
    );
  });
  const batchId = newBatchId();
  await logUpdate(db, 'transaction', legs.from.id, beforeFrom, { batchId, source: 'transfer' });
  await logUpdate(db, 'transaction', legs.to.id, beforeTo, { batchId, source: 'transfer' });
  await followPlanTransaction(db, legs.from.id, legs.from);
}

export async function createTransfer(db: DB, input: TransferInput): Promise<[string, string]> {
  const fromId = uuid();
  const toId = uuid();
  const occurred = input.occurred_on ?? toDateString();
  const now = nowIso();
  const amount = Math.abs(input.amount_minor);
  const toAmount = Math.abs(input.to_amount_minor ?? input.amount_minor);

  await db.tx(async (tx) => {
    await tx.exec(
      `INSERT INTO transactions (id, account_id, category_id, amount_minor, kind, transfer_peer_id, occurred_on, note, created_at)
       VALUES (?, ?, NULL, ?, 'transfer', ?, ?, ?, ?)`,
      [fromId, input.from_account_id, -amount, toId, occurred, input.note ?? null, now],
    );
    await tx.exec(
      `INSERT INTO transactions (id, account_id, category_id, amount_minor, kind, transfer_peer_id, occurred_on, note, created_at)
       VALUES (?, ?, NULL, ?, 'transfer', ?, ?, ?, ?)`,
      [toId, input.to_account_id, toAmount, fromId, occurred, input.note ?? null, now],
    );
    // Both legs share one batch so the UI can show them as a single transfer.
    const log = { exec: tx, batchId: newBatchId(), source: 'transfer' };
    await logCreateSnapshot(db, 'transaction', fromId, await snapshotIn(tx, fromId), log);
    await logCreateSnapshot(db, 'transaction', toId, await snapshotIn(tx, toId), log);
  });

  return [fromId, toId];
}

/** Notes used before for this kind of entry, for suggesting while typing one. */
export async function listPastNotes(db: DB, kind: TransactionKind): Promise<PastNote[]> {
  return db.execO<PastNote>(
    // With a single MAX(), SQLite takes bare columns (category_id) from that
    // row: the category this note was last used with.
    `SELECT TRIM(note) AS note, COUNT(*) AS uses, MAX(occurred_on) AS last_on, category_id
     FROM transactions
     WHERE kind = ? AND note IS NOT NULL AND TRIM(note) <> ''
     GROUP BY TRIM(note)
     ORDER BY last_on DESC
     LIMIT 500`,
    [kind],
  );
}

/** Entries matching a filter (and search), counted and summed per kind and currency. */
export interface TransactionSummaryRow {
  kind: TransactionKind;
  currency: string;
  n: number;
  total: number;
}

export async function summarizeTransactions(
  db: DB,
  filter: TransactionFilter,
  query: string,
  currency: string,
): Promise<TransactionSummaryRow[]> {
  const add = (map: Map<string, TransactionSummaryRow>, kind: TransactionKind, cur: string, amount: number) => {
    const key = `${kind}|${cur}`;
    const row = map.get(key) ?? { kind, currency: cur, n: 0, total: 0 };
    row.n += 1;
    row.total += Math.abs(amount);
    map.set(key, row);
  };
  if (query.trim()) {
    // Search ranks in JS, so sum what it matched.
    const rows = await searchTransactions(db, query, { ...filter, limit: 1_000_000 }, currency);
    const map = new Map<string, TransactionSummaryRow>();
    for (const r of rows) {
      add(map, r.kind, r.account_currency, r.amount_minor);
      // A payment's interest is folded into its row, but it's still spending.
      if (r.interest_minor) add(map, 'expense', r.account_currency, r.interest_minor);
    }
    return [...map.values()];
  }
  const where: string[] = [];
  const params: (string | number)[] = [];
  if (filter.accountId) {
    where.push('t.account_id = ?');
    params.push(filter.accountId);
  }
  if (filter.categoryId) {
    where.push('t.category_id = ?');
    params.push(filter.categoryId);
  }
  if (filter.tagId) {
    where.push('EXISTS (SELECT 1 FROM transaction_tags tt WHERE tt.transaction_id = t.id AND tt.tag_id = ?)');
    params.push(filter.tagId);
  }
  if (filter.kind) {
    where.push('t.kind = ?');
    params.push(filter.kind);
  }
  if (filter.dateFrom) {
    where.push('t.occurred_on >= ?');
    params.push(filter.dateFrom);
  }
  if (filter.dateTo) {
    where.push('t.occurred_on <= ?');
    params.push(filter.dateTo);
  }
  if (!showsBothLegs(filter)) where.push(ONE_ROW_PER_TRANSFER);
  return db.execO<TransactionSummaryRow>(
    `SELECT t.kind AS kind, a.currency AS currency, COUNT(*) AS n, SUM(ABS(t.amount_minor)) AS total
     FROM transactions t JOIN accounts a ON a.id = t.account_id
     ${PEER_JOIN}
     ${where.length ? 'WHERE ' + where.join(' AND ') : ''}
     GROUP BY t.kind, a.currency`,
    params,
  );
}
