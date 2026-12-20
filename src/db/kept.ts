import { SCHEMA_SQL } from './schema';

// Query results kept between visits (useQuery's `keep`), in localStorage.
const PREFIX = 'copper-kept:';

// Tied to the tables' layout: after an update that changes it, old copies are
// never read back (their shape may no longer fit the page).
function layoutId(): string {
  let h = 0;
  for (let i = 0; i < SCHEMA_SQL.length; i++) h = (h * 31 + SCHEMA_SQL.charCodeAt(i)) | 0;
  return (h >>> 0).toString(36);
}
const storageKey = (key: string) => `${PREFIX}${layoutId()}:${key}`;

/** What an earlier visit read under this key, or null. Only arrays are kept. */
export function readKept(key: string): unknown[] | null {
  try {
    const data = JSON.parse(localStorage.getItem(storageKey(key)) ?? 'null');
    return Array.isArray(data) ? data : null;
  } catch {
    return null;
  }
}

let pruned = false;
export function writeKept(key: string, data: unknown): void {
  try {
    // Copies from before an update that changed the layout are never read again.
    if (!pruned) {
      pruned = true;
      const current = `${PREFIX}${layoutId()}:`;
      for (const k of Object.keys(localStorage)) if (k.startsWith(PREFIX) && !k.startsWith(current)) localStorage.removeItem(k);
    }
    localStorage.setItem(storageKey(key), JSON.stringify(data));
  } catch {
    /* storage full or blocked: only the next open is slower */
  }
}

/** Forget every kept result: the book they came from is gone or replaced. */
export function clearKept(): void {
  if (typeof localStorage === 'undefined') return;
  for (const key of Object.keys(localStorage)) if (key.startsWith(PREFIX)) localStorage.removeItem(key);
}
