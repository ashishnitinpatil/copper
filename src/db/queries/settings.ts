import type { DB } from '../wasm';

export const SETTINGS_KEYS = {
  DUP_SCAN_WINDOW_DAYS: 'dup_scan_window_days',
  ONBOARDED: 'onboarded',
  DEFAULT_CURRENCY: 'default_currency',
  FX_RATES: 'fx_rates',
  // How many Drive backups (copies of the shared book) to keep before pruning the oldest.
  BACKUP_RETENTION: 'backup.retention',
  // Days between scheduled Drive backups (weekly by default).
  BACKUP_INTERVAL_DAYS: 'backup.interval_days',
} as const;

export const SETTINGS_DEFAULTS = {
  [SETTINGS_KEYS.DUP_SCAN_WINDOW_DAYS]: '30',
} as const;

export async function getSetting(db: DB, key: string): Promise<string | null> {
  const rows = await db.execO<{ value: string }>('SELECT value FROM meta WHERE key = ?', [key]);
  return rows[0]?.value ?? null;
}

export async function getSettingNumber(db: DB, key: string, fallback: number): Promise<number> {
  const v = await getSetting(db, key);
  if (v == null) return fallback;
  const n = Number(v);
  return Number.isFinite(n) ? n : fallback;
}

/**
 * Several settings in one read (each statement is a trip to storage, ~30 ms).
 * Missing ones come back null.
 */
export async function getSettings<K extends string>(db: DB, keys: readonly K[]): Promise<Record<K, string | null>> {
  const rows = await db.execO<{ key: K; value: string }>(
    `SELECT key, value FROM meta WHERE key IN (${keys.map(() => '?').join(', ')})`,
    [...keys],
  );
  const out = Object.fromEntries(keys.map((k) => [k, null])) as Record<K, string | null>;
  for (const r of rows) out[r.key] = r.value;
  return out;
}

/** Several settings in one write. */
export async function setSettings(db: DB, values: Record<string, string>): Promise<void> {
  const entries = Object.entries(values);
  if (entries.length === 0) return;
  await db.exec(
    `INSERT INTO meta (key, value) VALUES ${entries.map(() => '(?, ?)').join(', ')}
     ON CONFLICT(key) DO UPDATE SET value = excluded.value`,
    entries.flat(),
  );
}

export async function setSetting(db: DB, key: string, value: string): Promise<void> {
  await db.exec(
    `INSERT INTO meta (key, value) VALUES (?, ?)
     ON CONFLICT(key) DO UPDATE SET value = excluded.value`,
    [key, value],
  );
}
