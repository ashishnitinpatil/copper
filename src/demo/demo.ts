// "Try with sample data": a made-up household to look around in. Nothing about
// it is kept or can reach someone's own book: its database is in memory, and so
// is everything that would otherwise go to the browser's storage. main.tsx loads
// this before anything else reads that storage.
//
// It belongs to one tab, until that tab starts a book of its own. A refresh
// brings the sample back as it was.

const FLAG = 'copper-demo';

function memoryStorage(): Storage {
  const items = new Map<string, string>();
  return {
    get length() {
      return items.size;
    },
    key: (i) => [...items.keys()][i] ?? null,
    getItem: (k) => items.get(k) ?? null,
    setItem: (k, v) => void items.set(k, String(v)),
    removeItem: (k) => void items.delete(k),
    clear: () => items.clear(),
  };
}

/** The tab's real storage, whichever Copper it's showing. */
export let tabStorage: Storage | null = null;
let own = false;
/** How the person's own Copper looks, which the sample keeps to. */
const looks: [string, string][] = [];
function start(): boolean {
  // As the router reads it: /demo/ and /Demo are /demo.
  const path = window.location.pathname.toLowerCase().replace(/(.)\/+$/, '$1');
  try {
    tabStorage = window.sessionStorage;
    if (path === '/demo') tabStorage.setItem(FLAG, '1');
    // Opening one of these means the person's own Copper.
    else if (path === '/' || path === '/welcome' || path.startsWith('/join/')) tabStorage.removeItem(FLAG);
    own = window.localStorage.getItem('copper-returning') === '1';
    for (const key of ['et-theme', 'et-theme-auto', 'et-theme-custom']) {
      const value = window.localStorage.getItem(key);
      if (value !== null) looks.push([key, value]);
    }
    return tabStorage.getItem(FLAG) === '1';
  } catch {
    // Storage blocked. The sample still works, for as long as the page is open.
    return path === '/demo';
  }
}

export const isDemo = start();
/** There's a book of their own on this device already. */
export const hasOwnBook = own;

/** Out of the sample, to `to` in the person's own Copper. */
export function leaveDemo(to: string): void {
  try {
    tabStorage?.removeItem(FLAG);
  } catch {
    /* it was never stored */
  }
  window.location.replace(to);
}

// Back and Forward can bring a page back just as it was, without loading it
// again. The tab then shows that page's Copper, so a refresh has to as well:
// otherwise the person's own would turn into the sample, as if it were gone.
window.addEventListener('pageshow', (e) => {
  if (!e.persisted) return;
  try {
    if (isDemo) tabStorage?.setItem(FLAG, '1');
    else tabStorage?.removeItem(FLAG);
  } catch {
    /* it was never stored */
  }
});

if (isDemo) {
  const local = memoryStorage();
  for (const [key, value] of looks) local.setItem(key, value);
  // Notices about keeping your data safe and setting up don't apply here.
  for (const key of [
    'et-sync-warning-dismissed',
    'et-getting-started-dismissed',
    'copper-install-dismissed',
    'copper-name-device-dismissed',
  ]) {
    local.setItem(key, '1');
  }
  const session = memoryStorage();
  Object.defineProperty(window, 'localStorage', { configurable: true, get: () => local });
  Object.defineProperty(window, 'sessionStorage', { configurable: true, get: () => session });

  // The storage layer opens its database on loading, used or not. Another tab
  // erasing this device needs it closed, so step aside (see db/client.ts).
  if (typeof BroadcastChannel !== 'undefined') {
    new BroadcastChannel('copper-db').addEventListener('message', (e: MessageEvent<{ type: string }>) => {
      if (e.data.type === 'release') leaveDemo('/');
    });
  }
}
