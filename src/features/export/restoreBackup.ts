import { clearKept } from '@/db/kept';
import type { DB } from '@/db/wasm';
import { uuid } from '@/db/uuid';
import { SETTINGS_KEYS } from '@/db/queries/settings';
import { BACKUP_TABLES, type BackupFile } from './exportData';

export interface RestoreStats {
  tables: number;
  rows: number;
}

/** Parse and validate a backup file's text, throwing user-readable errors. */
export function parseBackup(text: string): BackupFile {
  let json: unknown;
  try {
    json = JSON.parse(text);
  } catch {
    throw new Error("That doesn't look like a Copper backup. Choose a file saved with Download backup in Settings.");
  }
  if (!json || typeof json !== 'object') {
    throw new Error('Unrecognised backup file.');
  }
  const b = json as Record<string, unknown>;
  if (b.format !== 'expense-tracker-backup') {
    throw new Error("This doesn't look like a Copper backup file.");
  }
  if (b.version !== 1) {
    throw new Error(`Unsupported backup version (${String(b.version)}). This app reads version 1.`);
  }
  if (!b.tables || typeof b.tables !== 'object') {
    throw new Error('Backup is missing its data.');
  }
  return json as BackupFile;
}

interface Statement {
  sql: string;
  params: unknown[];
}

const COLUMN_NAME = /^[A-Za-z_][A-Za-z0-9_]*$/;

// Tables that own a remappable `id` primary key. `transaction_tags` is excluded:
// it has a composite (transaction_id, tag_id) key and no id of its own.
// `devices` is excluded too: it's keyed by a stable site id, not a mintable id.
const ENTITY_TABLES = [
  'accounts',
  'categories',
  'transactions',
  'recurring_rules',
  'card_plans',
  'budgets',
  'tags',
  'review_flags',
  'themes',
  // change_log keys are append-only — minting fresh ones on restore avoids
  // resurrecting tombstoned keys (the same reason every other entity is remapped).
  'change_log',
] as const;

// change_log.entity_id is a *polymorphic* foreign key: which table it points at
// is named by the row's own `entity` column. Map that to the table whose id map
// rewrites it, so a record's history stays attached after its id is remapped.
const ENTITY_TO_TABLE: Record<string, string> = {
  transaction: 'transactions',
  account: 'accounts',
  category: 'categories',
  tag: 'tags',
  budget: 'budgets',
  recurring: 'recurring_rules',
};

// Foreign-key columns to rewrite to the freshly-minted ids, keyed by the table
// whose id they point at. The schema declares no FK *constraints* (cr-sqlite
// can't replicate them), so insert order is irrelevant — every id map is built
// before any row is emitted.
const FOREIGN_KEYS: Record<string, Record<string, string>> = {
  accounts: { pay_from_account_id: 'accounts' },
  categories: { parent_id: 'categories' },
  transactions: {
    account_id: 'accounts',
    category_id: 'categories',
    transfer_peer_id: 'transactions',
    payment_of: 'transactions',
    recurring_id: 'recurring_rules',
  },
  budgets: { category_id: 'categories' },
  card_plans: { card_id: 'accounts', transaction_id: 'transactions' },
  review_flags: { transaction_id: 'transactions', related_transaction_id: 'transactions' },
  transaction_tags: { transaction_id: 'transactions', tag_id: 'tags' },
};

// FK columns that are NOT NULL: if their parent didn't survive the remap the row
// is an orphan and gets dropped rather than inserted with a dangling reference.
const REQUIRED_FKS: Record<string, string[]> = {
  transactions: ['account_id'],
  budgets: ['category_id'],
  card_plans: ['card_id', 'transaction_id'],
  review_flags: ['transaction_id'],
  transaction_tags: ['transaction_id', 'tag_id'],
};

/**
 * Build the ordered SQL to restore a backup *in place*: wipe every table
 * (children first) then re-insert every row with a brand-new UUID, rewriting
 * foreign keys to match. Re-using the original primary keys is what corrupts
 * cr-sqlite (the deleted keys are tombstoned, and resurrecting them at scale
 * malforms the CRDT clock) — fresh ids avoid that entirely, the same way the
 * CSV import does. Pure, so the remapping is unit-testable without a DB.
 *
 * `newId` is injectable purely so tests can assert the remapping deterministically.
 */
export function planRestore(backup: BackupFile, newId: () => string = uuid): Statement[] {
  const entitySet = new Set<string>(ENTITY_TABLES);

  // Phase 1: mint a fresh id for every entity row up front.
  const idMaps: Record<string, Map<string, string>> = {};
  for (const table of ENTITY_TABLES) {
    const map = new Map<string, string>();
    for (const row of backup.tables[table] ?? []) {
      const oldId = row.id;
      if (typeof oldId === 'string' && oldId !== '') map.set(oldId, newId());
    }
    idMaps[table] = map;
  }

  const remapFk = (table: string, col: string, value: unknown): unknown => {
    const target = FOREIGN_KEYS[table]?.[col];
    if (!target) return value; // not a foreign key
    if (value == null || value === '') return value; // already absent
    return idMaps[target]?.get(value as string) ?? null; // orphan → null
  };

  const stmts: Statement[] = [];

  // Phase 2: wipe children first so nothing outlives its parent.
  for (const table of [...BACKUP_TABLES].reverse()) {
    stmts.push({ sql: `DELETE FROM ${table}`, params: [] });
  }

  // Phase 3: re-insert with remapped ids and foreign keys, one statement per
  // row. Multi-row batched INSERTs were tried for speed but corrupt cr-sqlite's
  // CRR clock at scale (~12k rows) — single-row inserts are the proven-safe form.
  for (const table of BACKUP_TABLES) {
    const isEntity = entitySet.has(table);
    const required = REQUIRED_FKS[table] ?? [];
    for (const row of backup.tables[table] ?? []) {
      const cols = Object.keys(row);
      if (cols.length === 0) continue;
      for (const c of cols) {
        // Column names are interpolated, not bound — reject anything unexpected
        // so a crafted file can't smuggle SQL through an identifier.
        if (!COLUMN_NAME.test(c)) throw new Error(`Backup has an invalid column name: ${c}`);
      }

      // An entity row with no usable id can't be referenced or remapped — skip it.
      const newOwnId = isEntity ? idMaps[table].get(row.id as string) : undefined;
      if (isEntity && !newOwnId) continue;

      const values: Record<string, unknown> = {};
      for (const c of cols) {
        if (isEntity && c === 'id') values[c] = newOwnId;
        else values[c] = remapFk(table, c, row[c] === undefined ? null : row[c]);
      }

      // change_log's foreign key is polymorphic — rewrite it through the id map
      // for the table its `entity` column names. If the referenced record isn't
      // in this backup (e.g. it was deleted), keep the original id: the entry is
      // an orphan in per-record views but still readable in the global trail.
      if (table === 'change_log') {
        const target = ENTITY_TO_TABLE[String(row.entity)];
        if (target && typeof row.entity_id === 'string' && row.entity_id !== '') {
          values.entity_id = idMaps[target]?.get(row.entity_id) ?? row.entity_id;
        }
      }

      // A recurring rule keeps the entry it adds as JSON; point that at the new
      // ids too, or every entry it adds lands in an account that no longer exists.
      // A rule whose account is gone is dropped like any other orphan.
      if (table === 'recurring_rules' && typeof row.template_json === 'string') {
        const tpl = JSON.parse(row.template_json) as { account_id?: string; category_id?: string | null; tags?: string[] };
        const accountId = tpl.account_id && idMaps.accounts.get(tpl.account_id);
        if (!accountId) continue;
        const categoryId = tpl.category_id ? (idMaps.categories.get(tpl.category_id) ?? null) : null;
        const tags = tpl.tags?.flatMap((t) => idMaps.tags.get(t) ?? []);
        values.template_json = JSON.stringify({ ...tpl, account_id: accountId, category_id: categoryId, ...(tags ? { tags } : {}) });
      }

      // Drop orphans: a required parent that vanished in the remap. A plan that
      // converts part of a statement has no entry of its own.
      const own = table === 'card_plans' && row.converted_on ? ['transaction_id'] : [];
      if (required.some((c) => !own.includes(c) && c in values && (values[c] == null || values[c] === ''))) continue;

      const placeholders = cols.map(() => '?').join(', ');
      stmts.push({
        sql: `INSERT INTO ${table} (${cols.join(', ')}) VALUES (${placeholders})`,
        params: cols.map((c) => values[c]),
      });
    }
  }

  return stmts;
}

/**
 * A backup saved by a newer Copper can hold tables or columns this version
 * doesn't have. Restoring it would wipe the book and quietly drop them (or fail
 * halfway on a raw SQL error), so refuse up front. Nothing is ever removed from
 * the schema, so anything unknown means "newer".
 */
async function assertRestorable(db: DB, backup: BackupFile): Promise<void> {
  const newer = () =>
    new Error('This backup was saved by a newer version of Copper. Update Copper (close every Copper tab and open it again), then restore.');
  for (const [table, rows] of Object.entries(backup.tables)) {
    if (!Array.isArray(rows) || rows.length === 0) continue;
    if (!(BACKUP_TABLES as readonly string[]).includes(table)) throw newer();
    const cols = await db.execO<{ name: string }>('SELECT name FROM pragma_table_info(?)', [table]);
    const known = new Set(cols.map((c) => c.name));
    for (const row of rows) for (const c of Object.keys(row)) if (!known.has(c)) throw newer();
  }
}

// How many statements to run between progress reports. The report also yields
// to the event loop (see below), so this trades UI smoothness against the cost
// of the yields — ~200 keeps a 23k-row restore's bar moving without adding
// meaningful wall-clock time.
const PROGRESS_CHUNK = 200;

/**
 * Replace all current data with the contents of a parsed backup, in place.
 *
 * `onProgress(done, total)` is called as statements execute. When it's provided,
 * the loop also yields to the event loop at each report — the restore is one big
 * synchronous burst of single-row inserts that otherwise saturates the main
 * thread and freezes the page, so without the yield the UI can't repaint a
 * progress bar. Everything stays inside the single `db.tx()`, so the restore
 * remains all-or-nothing even across those yields.
 */
export async function restoreBackup(
  db: DB,
  backup: BackupFile,
  onProgress?: (done: number, total: number) => void,
): Promise<RestoreStats> {
  await assertRestorable(db, backup);
  const stmts = planRestore(backup);
  const total = stmts.length;
  await db.tx(async (tx) => {
    for (let i = 0; i < stmts.length; i++) {
      const s = stmts[i];
      await tx.exec(s.sql, s.params);
      if (onProgress && (i % PROGRESS_CHUNK === 0 || i === stmts.length - 1)) {
        onProgress(i + 1, total);
        await new Promise((resolve) => setTimeout(resolve));
      }
    }
    // The restored book is real data, so make sure setup is marked complete.
    await tx.exec(
      `INSERT INTO meta (key, value) VALUES (?, 'true')
       ON CONFLICT(key) DO UPDATE SET value = excluded.value`,
      [SETTINGS_KEYS.ONBOARDED],
    );
  });

  // Balances kept for a quick start came from the book just replaced.
  clearKept();

  const inserts = stmts.filter((s) => s.sql.startsWith('INSERT'));
  const tables = new Set(inserts.map((s) => s.sql.match(/INTO (\w+)/)![1]));
  return { tables: tables.size, rows: inserts.length };
}
