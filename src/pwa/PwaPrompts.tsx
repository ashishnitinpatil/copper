import { useEffect, useState } from 'react';
import { Link } from 'react-router-dom';
import { useRegisterSW } from 'virtual:pwa-register/react';
import { promptInstall, useInstall } from './install';
import { clearJustUpdated, reloadToUpdate, wasJustUpdated } from './update';

// The browser looks for a new version only when the app is opened fresh. A tab
// or installed window left open for days would never hear of one, so look
// again at most once a day: when the person comes back to it, or while it's in
// use. Updates are rare, and each look is a request to the host.
// Every notice here reads the same way: what happened, one filled button for
// the thing to do, and a plain word to dismiss it.
const PRIMARY = 'rounded-md bg-brand-500 px-3 py-1 text-xs font-semibold text-white hover:bg-brand-400';
const DISMISS = 'text-xs text-slate-400 hover:text-slate-200';

const UPDATE_CHECK_MS = 24 * 60 * 60_000;

function checkForUpdates(reg: ServiceWorkerRegistration) {
  let lastCheck = Date.now();
  const check = () => {
    if (document.visibilityState !== 'visible' || Date.now() - lastCheck < UPDATE_CHECK_MS) return;
    lastCheck = Date.now();
    reg.update().catch(() => {});
  };
  document.addEventListener('visibilitychange', check);
  setInterval(check, UPDATE_CHECK_MS);
}

// "Not now" on the install notice is remembered on this device; Settings →
// Preferences still offers installing.
const INSTALL_DISMISSED_KEY = 'copper-install-dismissed';
const HINT_MS = 8000;

function installDismissed(): boolean {
  try {
    return localStorage.getItem(INSTALL_DISMISSED_KEY) === '1';
  } catch {
    return false;
  }
}

export function PwaPrompts() {
  const {
    needRefresh: [needRefresh, setNeedRefresh],
    offlineReady: [offlineReady, setOfflineReady],
  } = useRegisterSW({ onRegisteredSW: (_url, reg) => reg && checkForUpdates(reg) });

  const { canPrompt } = useInstall();
  const [installHidden, setInstallHidden] = useState(installDismissed);
  const [installHint, setInstallHint] = useState(false);
  const [updating, setUpdating] = useState(false);
  const [justUpdated, setJustUpdated] = useState(wasJustUpdated);
  // Shown once: cleared after the first render, not while reading it (React may
  // run a state initializer twice).
  useEffect(clearJustUpdated, []);
  const showInstall = canPrompt && !installHidden;
  useEffect(() => {
    if (!installHint) return;
    const t = setTimeout(() => setInstallHint(false), HINT_MS);
    return () => clearTimeout(t);
  }, [installHint]);

  const dismissInstall = () => {
    try {
      localStorage.setItem(INSTALL_DISMISSED_KEY, '1');
    } catch {
      // Not saved: the notice comes back next time, which is all that's lost.
    }
    setInstallHidden(true);
    setInstallHint(true);
  };

  if (!needRefresh && !offlineReady && !showInstall && !installHint && !justUpdated) return null;

  return (
    <div className="pointer-events-none fixed inset-x-0 bottom-16 z-50 flex flex-col items-center gap-2 px-4 lg:bottom-4">
      {needRefresh && (
        <div className="pointer-events-auto flex items-center gap-3 rounded-lg border border-brand-500/40 bg-slate-900/95 px-4 py-2 text-sm shadow-lg backdrop-blur">
          <span className="text-slate-200">New version available</span>
          <button
            type="button"
            disabled={updating}
            onClick={() => {
              setUpdating(true);
              void reloadToUpdate();
            }}
            className={`${PRIMARY} disabled:opacity-70`}
          >
            {updating ? 'Updating…' : 'Reload'}
          </button>
          <button
            type="button"
            onClick={() => setNeedRefresh(false)}
            className={DISMISS}
          >
            Later
          </button>
        </div>
      )}
      {justUpdated && !needRefresh && (
        <div
          role="status"
          className="pointer-events-auto flex items-center gap-3 rounded-lg border border-brand-500/40 bg-slate-900/95 px-4 py-2 text-sm shadow-lg backdrop-blur"
        >
          <span className="text-slate-200">Copper is up to date.</span>
          <Link
            to="/changelog"
            onClick={() => setJustUpdated(false)}
            className={PRIMARY}
          >
            What's new
          </Link>
          <button
            type="button"
            onClick={() => setJustUpdated(false)}
            className={DISMISS}
          >
            Got it
          </button>
        </div>
      )}
      {offlineReady && !needRefresh && !justUpdated && (
        <div className="pointer-events-auto flex items-center gap-3 rounded-lg border border-success/40 bg-slate-900/95 px-4 py-2 text-sm shadow-lg backdrop-blur">
          <span className="text-slate-200">Ready to work offline</span>
          <button
            type="button"
            onClick={() => setOfflineReady(false)}
            className={DISMISS}
          >
            Dismiss
          </button>
        </div>
      )}
      {showInstall && !needRefresh && (
        <div className="pointer-events-auto flex items-center gap-3 rounded-lg border border-slate-700 bg-slate-900/95 px-4 py-2 text-sm shadow-lg backdrop-blur">
          <span className="text-slate-200">Install this app</span>
          <button
            type="button"
            onClick={() => void promptInstall()}
            className={PRIMARY}
          >
            Install
          </button>
          <button
            type="button"
            onClick={dismissInstall}
            className={DISMISS}
          >
            Not now
          </button>
        </div>
      )}
      {installHint && !needRefresh && (
        <div
          role="status"
          className="pointer-events-auto flex items-center gap-3 rounded-lg border border-slate-700 bg-slate-900/95 px-4 py-2 text-sm shadow-lg backdrop-blur"
        >
          <span className="text-slate-200">You can install Copper any time from Settings.</span>
          <Link
            to="/settings#install"
            onClick={() => setInstallHint(false)}
            className={PRIMARY}
          >
            Open Settings
          </Link>
          <button
            type="button"
            onClick={() => setInstallHint(false)}
            className={DISMISS}
          >
            Got it
          </button>
        </div>
      )}
    </div>
  );
}
