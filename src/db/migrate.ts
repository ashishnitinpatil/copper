import { cryb64 } from '@vlcn.io/xplat-api';
import type { SQLite3 } from '@vlcn.io/crsqlite-wasm';
import type { DB } from './wasm';

type Column = { name: string; type: string; notnull: number; dflt_value: string | null; pk: number };

const TABLES = `SELECT name FROM sqlite_master
  WHERE type = 'table' AND name NOT LIKE 'sqlite_%' AND name NOT LIKE '%crsql%'`;

/**
 * Any change to the schema's text makes cr-sqlite's automigrateTo run a sync
 * alter over every table (seconds per big table) and then rewrite the whole
 * database; on a phone with a big book that held the app on its loading screen
 * for minutes. The usual change is a column added to a table, or only the
 * text (a comment): those are done here, touching just the tables that changed,
 * and the schema is recorded as current so automigrateTo has nothing to do.
 * Anything else (a table added or removed, a column removed) is left to it.
 */
export async function addNewColumns(sqlite: SQLite3, db: DB, name: string, schema: string): Promise<void> {
  const version = cryb64(schema);
  const stored = new Map(
    await db.execA<[string, string | number | bigint]>(
      "SELECT key, value FROM crsql_master WHERE key IN ('schema_name', 'schema_version')",
    ),
  );
  // A new book, or one in another format: automigrateTo sets it up.
  if (stored.get('schema_name') !== name || stored.get('schema_version') == null) return;
  if (BigInt(stored.get('schema_version')!) === version) return;

  // The schema as it should be, built in memory to compare against.
  const target = await sqlite.open();
  try {
    await target.exec(schema);
    const wanted = (await target.execA<[string]>(TABLES)).map(([t]) => t);
    const have = new Set((await db.execA<[string]>(TABLES)).map(([t]) => t));
    if (wanted.length !== have.size || wanted.some((t) => !have.has(t))) return;

    const additions: { table: string; columns: Column[] }[] = [];
    for (const table of wanted) {
      const columns = await target.execO<Column>('SELECT * FROM pragma_table_info(?)', [table]);
      const existing = new Set((await db.execA<[string]>('SELECT name FROM pragma_table_info(?)', [table])).map(([c]) => c));
      const names = new Set(columns.map((c) => c.name));
      if ([...existing].some((c) => !names.has(c))) return;
      const missing = columns.filter((c) => !existing.has(c.name));
      if (missing.some((c) => c.pk)) return;
      if (missing.length > 0) additions.push({ table, columns: missing });
    }

    await db.tx(async (tx) => {
      for (const { table, columns } of additions) {
        await tx.exec('SELECT crsql_begin_alter(?)', [table]);
        for (const c of columns) {
          const def = [`"${c.name}"`, c.type, c.notnull ? 'NOT NULL' : '', c.dflt_value != null ? `DEFAULT ${c.dflt_value}` : '']
            .filter(Boolean)
            .join(' ');
          await tx.exec(`ALTER TABLE "${table}" ADD COLUMN ${def}`);
        }
        await tx.exec('SELECT crsql_commit_alter(?)', [table]);
      }
      await tx.exec("INSERT OR REPLACE INTO crsql_master (key, value) VALUES ('schema_version', ?)", [version]);
    });
  } finally {
    await target.close();
  }
}
