// Set just before reloading into a new version, so the reloaded app can offer
// what's new (the old version can't show it: its changelog is the old one).
const JUST_UPDATED_KEY = 'copper-just-updated';

/** Whether this load follows reloadToUpdate. Read freely; clear with clearJustUpdated. */
export function wasJustUpdated(): boolean {
  try {
    return sessionStorage.getItem(JUST_UPDATED_KEY) === '1';
  } catch {
    return false;
  }
}

export function clearJustUpdated(): void {
  try {
    sessionStorage.removeItem(JUST_UPDATED_KEY);
  } catch {
    /* ignore */
  }
}

const ACTIVATE_WAIT_MS = 10_000;

/**
 * Load the newest Copper. A plain reload isn't enough: while the old service
 * worker controls the page it keeps serving the old version, and a downloaded
 * update only takes over once every Copper tab closes — or when told to skip
 * waiting, which is what this does.
 *
 * It reloads itself once the new version is active, rather than waiting for
 * the page to hear that it changed: a tab the old version didn't control (opened
 * with a hard refresh), or one whose update another tab already applied, never
 * hears it, and its button did nothing.
 */
export async function reloadToUpdate(): Promise<void> {
  const reg = await navigator.serviceWorker?.getRegistration().catch(() => undefined);
  if (reg) {
    // Look for a newer one only when none is ready: downloading one can take
    // minutes on a slow connection, and the button would seem to do nothing.
    if (!reg.waiting) {
      await reg.update().catch(() => {});
      const installing = reg.installing;
      if (installing) await untilState(installing, (s) => s !== 'installing');
    }
    const waiting = reg.waiting;
    if (waiting) {
      // Noted first: a tab the old version controls may reload as soon as the
      // new one takes over, before the wait below ends.
      try {
        sessionStorage.setItem(JUST_UPDATED_KEY, '1');
      } catch {
        // Only the "what's new" note is lost.
      }
      const active = untilState(waiting, (s) => s === 'activated' || s === 'redundant');
      waiting.postMessage({ type: 'SKIP_WAITING' });
      await Promise.race([active, new Promise((r) => setTimeout(r, ACTIVATE_WAIT_MS))]);
    }
  }
  window.location.reload();
}

function untilState(sw: ServiceWorker, done: (s: ServiceWorkerState) => boolean): Promise<void> {
  return new Promise((resolve) => {
    const check = () => done(sw.state) && resolve();
    sw.addEventListener('statechange', check);
    check();
  });
}
