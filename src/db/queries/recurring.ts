import type { DB } from '../wasm';
import type { RecurringRule, TransactionKind } from '../types';
import { uuid } from '../uuid';
import { nowIso, toDateString } from '@/lib/dates';
import { logCreate, logUpdate, snapshotEntity } from '../changeLog';
import { tagNewEntry } from './tags';
import { dueOccurrences, occurrenceAfter } from '@/features/recurring/frequencies';

export interface RecurringTemplate {
  account_id: string;
  category_id: string | null;
  amount_minor: number;
  kind: TransactionKind;
  note: string | null;
  /**
   * Asks first: nothing is added by itself. On each date the entry waits for
   * Add (with the amount it really was) or Skip. For money that comes or goes
   * regularly but not always the same, like a salary or paying a cook.
   */
  ask?: boolean;
  /** Put on every entry it adds. */
  tags?: string[];
}

export interface RecurringRuleInput {
  template: RecurringTemplate;
  rrule: string;
  next_run_on: string;
}

export async function listRecurringRules(db: DB, includeArchived = false): Promise<RecurringRule[]> {
  const sql = includeArchived
    ? 'SELECT * FROM recurring_rules ORDER BY next_run_on'
    : 'SELECT * FROM recurring_rules WHERE archived_at IS NULL ORDER BY next_run_on';
  return db.execO<RecurringRule>(sql);
}

export async function createRecurringRule(db: DB, input: RecurringRuleInput): Promise<string> {
  const id = uuid();
  await db.exec(
    `INSERT INTO recurring_rules (id, template_json, rrule, next_run_on, created_at)
     VALUES (?, ?, ?, ?, ?)`,
    [id, JSON.stringify(input.template), input.rrule, input.next_run_on, nowIso()],
  );
  await logCreate(db, 'recurring', id);
  // Add anything already due (e.g. today's) now, not on the next app start.
  await materializeDueRecurrences(db);
  return id;
}

export async function updateRecurringRule(
  db: DB,
  id: string,
  input: RecurringRuleInput,
): Promise<void> {
  const before = await snapshotEntity(db, 'recurring', id);
  // Moving the start back before the last run means the dates in between are
  // due now; forget the last run so they're added rather than skipped.
  await db.exec(
    `UPDATE recurring_rules SET template_json = ?, rrule = ?, next_run_on = ?,
       last_run_on = CASE WHEN last_run_on >= ? THEN NULL ELSE last_run_on END
     WHERE id = ?`,
    [JSON.stringify(input.template), input.rrule, input.next_run_on, input.next_run_on, id],
  );
  await logUpdate(db, 'recurring', id, before);
  await materializeDueRecurrences(db);
}

export async function archiveRecurringRule(db: DB, id: string): Promise<void> {
  const before = await snapshotEntity(db, 'recurring', id);
  await db.exec('UPDATE recurring_rules SET archived_at = ? WHERE id = ?', [nowIso(), id]);
  await logUpdate(db, 'recurring', id, before);
}

/** The id of the transaction a rule adds on `date` (stable across devices). */
export function occurrenceId(ruleId: string, date: string): string {
  return `rec:${ruleId}:${date}`;
}

export async function materializeDueRecurrences(db: DB): Promise<number> {
  const today = toDateString();
  const rules = await db.execO<RecurringRule>(
    'SELECT * FROM recurring_rules WHERE archived_at IS NULL AND next_run_on <= ?',
    [today],
  );

  let created = 0;
  const lib = await import('rrule');

  for (const rule of rules) {
    const tpl: RecurringTemplate = JSON.parse(rule.template_json);
    // Waits for Add or Skip instead (see listWaiting).
    if (tpl.ask) continue;
    const { dates, nextRun } = dueOccurrences(lib, rule, today);

    await db.tx(async (tx) => {
      for (const occDate of dates) {
        // Deterministic PK per (rule, occurrence date). If two devices both
        // materialize this occurrence, they generate the SAME id, so cr-sqlite
        // merges them into one row instead of keeping two duplicates. OR IGNORE
        // keeps a re-run on the same device idempotent.
        const txId = occurrenceId(rule.id, occDate);
        // Already here (its start was moved back): its tags may have been changed since.
        const had = (await tx.execO('SELECT 1 FROM transactions WHERE id = ?', [txId])).length > 0;
        const signedAmount = tpl.kind === 'expense' ? -Math.abs(tpl.amount_minor) : Math.abs(tpl.amount_minor);
        await tx.exec(
          `INSERT OR IGNORE INTO transactions (id, account_id, category_id, amount_minor, kind, occurred_on, note, recurring_id, created_at)
           VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)`,
          [txId, tpl.account_id, tpl.category_id, signedAmount, tpl.kind, occDate, tpl.note, rule.id, nowIso()],
        );
        if (!had) await tagNewEntry(tx, txId, tpl.tags);
        created++;
      }

      if (nextRun) {
        await tx.exec('UPDATE recurring_rules SET next_run_on = ?, last_run_on = ? WHERE id = ?', [
          nextRun,
          today,
          rule.id,
        ]);
      } else {
        await tx.exec('UPDATE recurring_rules SET archived_at = ?, last_run_on = ? WHERE id = ?', [
          nowIso(),
          today,
          rule.id,
        ]);
      }
    });
  }

  return created;
}

/** A repeating entry that asks first, due and waiting for Add or Skip. */
export interface Waiting {
  rule: RecurringRule;
  template: RecurringTemplate;
  /** The earliest date waiting; the later ones come after it's settled. */
  date: string;
  /** How many dates are waiting, this one included. */
  count: number;
}

/** Entries that ask first and are due by `today`, soonest first: one per rule, its earliest date. */
export async function listWaiting(db: DB, today = toDateString()): Promise<Waiting[]> {
  const rules = await db.execO<RecurringRule>(
    'SELECT * FROM recurring_rules WHERE archived_at IS NULL AND next_run_on <= ?',
    [today],
  );
  const asking = rules
    .map((rule) => ({ rule, template: JSON.parse(rule.template_json) as RecurringTemplate }))
    .filter((r) => r.template.ask);
  if (asking.length === 0) return [];
  const lib = await import('rrule');
  const out: Waiting[] = [];
  for (const { rule, template } of asking) {
    const { dates } = dueOccurrences(lib, rule, today);
    if (dates.length > 0) out.push({ rule, template, date: dates[0], count: dates.length });
  }
  return out.sort((a, b) => a.date.localeCompare(b.date));
}

/**
 * Settles one waiting date: Add (as `amountMinor`, positive) puts the entry in,
 * Skip doesn't; either way the rule moves on to its next date. Both phones of a
 * couple settling the same date end up with one entry: its id is the same on
 * every device, and the rule only ever moves forward.
 */
export async function settleWaiting(
  db: DB,
  ruleId: string,
  date: string,
  add: { amountMinor: number } | null,
): Promise<string | null> {
  const [rule] = await db.execO<RecurringRule>('SELECT * FROM recurring_rules WHERE id = ?', [ruleId]);
  if (!rule) return null;
  const tpl: RecurringTemplate = JSON.parse(rule.template_json);
  const next = occurrenceAfter(await import('rrule'), rule.rrule, date);
  const txId = add ? occurrenceId(rule.id, date) : null;
  await db.tx(async (tx) => {
    if (txId) {
      const amount = Math.abs(add!.amountMinor);
      // The other phone may have added it already, and its tags been changed since.
      const had = (await tx.execO('SELECT 1 FROM transactions WHERE id = ?', [txId])).length > 0;
      await tx.exec(
        `INSERT OR IGNORE INTO transactions (id, account_id, category_id, amount_minor, kind, occurred_on, note, recurring_id, created_at)
         VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)`,
        [txId, tpl.account_id, tpl.category_id, tpl.kind === 'expense' ? -amount : amount, tpl.kind, date, tpl.note, rule.id, nowIso()],
      );
      if (!had) await tagNewEntry(tx, txId, tpl.tags);
    }
    await tx.exec(
      `UPDATE recurring_rules SET next_run_on = COALESCE(?, next_run_on), last_run_on = ?,
         archived_at = CASE WHEN ? IS NULL THEN ? ELSE archived_at END
       WHERE id = ? AND (last_run_on IS NULL OR last_run_on < ?)`,
      [next, date, next, nowIso(), rule.id, date],
    );
  });
  if (txId) await logCreate(db, 'transaction', txId);
  return txId;
}
