import { useEffect, useState } from 'react';
import { Link } from 'react-router-dom';
import { useRegisterSW } from 'virtual:pwa-register/react';
import { Notice, NOTICE_ACTION, NOTICE_DISMISS, NOTICE_DOCK } from '@/components/ui/Notice';
import { promptInstall, useInstall } from './install';
import { clearJustUpdated, reloadToUpdate, wasJustUpdated } from './update';

// The browser looks for a new version only when the app is opened fresh. A tab
// or installed window left open for days would never hear of one, so look
// again at most once a day: when the person comes back to it, or while it's in
// use. Updates are rare, and each look is a request to the host.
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
    <div className={NOTICE_DOCK}>
      {needRefresh && (
        <Notice
          controls={
            <>
              <button
                type="button"
                disabled={updating}
                onClick={() => {
                  setUpdating(true);
                  void reloadToUpdate();
                }}
                className={NOTICE_ACTION}
              >
                {updating ? 'Updating…' : 'Reload'}
              </button>
              <button type="button" onClick={() => setNeedRefresh(false)} className={NOTICE_DISMISS}>
                Later
              </button>
            </>
          }
        >
          New version available
        </Notice>
      )}
      {justUpdated && !needRefresh && (
        <Notice
          tone="done"
          controls={
            <>
              <Link to="/changelog" onClick={() => setJustUpdated(false)} className={NOTICE_ACTION}>
                What's new
              </Link>
              <button type="button" onClick={() => setJustUpdated(false)} className={NOTICE_DISMISS}>
                Got it
              </button>
            </>
          }
        >
          Copper is up to date.
        </Notice>
      )}
      {offlineReady && !needRefresh && !justUpdated && (
        <Notice
          tone="done"
          controls={
            <button type="button" onClick={() => setOfflineReady(false)} className={NOTICE_DISMISS}>
              Got it
            </button>
          }
        >
          Ready to work offline
        </Notice>
      )}
      {showInstall && !needRefresh && (
        <Notice
          controls={
            <>
              <button type="button" onClick={() => void promptInstall()} className={NOTICE_ACTION}>
                Install
              </button>
              <button type="button" onClick={dismissInstall} className={NOTICE_DISMISS}>
                Not now
              </button>
            </>
          }
        >
          Install this app
        </Notice>
      )}
      {installHint && !needRefresh && (
        <Notice
          controls={
            <>
              <Link to="/settings#install" onClick={() => setInstallHint(false)} className={NOTICE_ACTION}>
                Open Settings
              </Link>
              <button type="button" onClick={() => setInstallHint(false)} className={NOTICE_DISMISS}>
                Got it
              </button>
            </>
          }
        >
          You can install Copper any time from Settings.
        </Notice>
      )}
    </div>
  );
}
