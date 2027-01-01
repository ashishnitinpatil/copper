import { isDemo } from '@/demo/demo';
import { createContext, useCallback, useContext, useEffect, useMemo, useRef, useState, type ReactNode } from 'react';
import type { AuthIdentity, AuthState, GoogleSession } from './types';
import { Notice, NOTICE_DISMISS, NOTICE_DOCK } from '@/components/ui/Notice';
import {
  isGoogleConfigured,
  signInWithGoogle,
  refreshGoogleToken,
  forgetGoogleSignIn,
  SignInClosed,
  cancelSignIn,
  CAN_RENEW_SILENTLY,
  restoreFromHelper,
} from './google';

const STORAGE_KEY = 'expense-tracker.auth.identities';
// The "trust this device" preference always lives in localStorage so the device
// remembers the user's choice across restarts. The session blob itself lives in
// localStorage when trusted (survives a browser restart) or sessionStorage when
// not (cleared when the tab closes; a new tab then picks the sign-in back up
// from the helper's session cookie, which lasts until the browser closes — see
// SIGNED_IN_KEY. The safe default for shared machines).
const TRUST_KEY = 'expense-tracker.auth.trust-device';
// Set while this browser is signed in, in any tab; holds no token. A tab that
// opens without a session of its own asks the sign-in helper only when it's
// set, so people who never signed in don't pay a request on every open.
const SIGNED_IN_KEY = 'expense-tracker.auth.signed-in';

function setSignedInHere(on: boolean): void {
  try {
    if (on) localStorage.setItem(SIGNED_IN_KEY, '1');
    else localStorage.removeItem(SIGNED_IN_KEY);
  } catch {
    /* ignore */
  }
}

function signedInHere(): boolean {
  try {
    return localStorage.getItem(SIGNED_IN_KEY) === '1';
  } catch {
    return false;
  }
}

interface StoredState {
  google: GoogleSession | null;
}

function readTrustDevice(): boolean {
  try {
    return localStorage.getItem(TRUST_KEY) === '1';
  } catch {
    return false;
  }
}

// Accepts both the current session shape ({ identity, accessToken, ... }) and
// the legacy identity-only shape we used to persist, so an existing sign-in
// survives the upgrade (the token is just treated as absent → silent refresh).
function normalizeGoogle(g: unknown): GoogleSession | null {
  if (!g || typeof g !== 'object') return null;
  const obj = g as Record<string, unknown>;
  if (obj.identity) {
    return {
      identity: obj.identity as AuthIdentity,
      accessToken: (obj.accessToken as string) ?? '',
      expiresAt: (obj.expiresAt as number) ?? 0,
      scopes: (obj.scopes as string[]) ?? [],
    };
  }
  return { identity: g as AuthIdentity, accessToken: '', expiresAt: 0, scopes: [] };
}

function loadStored(): StoredState {
  // A trusted session is in localStorage; an untrusted one in sessionStorage.
  // Read whichever exists so a reload restores the in-memory token too.
  for (const store of [localStorage, sessionStorage]) {
    try {
      const raw = store.getItem(STORAGE_KEY);
      if (!raw) continue;
      const parsed = JSON.parse(raw);
      return { google: normalizeGoogle(parsed.google) };
    } catch {
      /* try the next store */
    }
  }
  return { google: null };
}

// Write the session to the store the trust setting selects and clear it from the
// other, so toggling re-homes the blob and never leaves a stale copy behind.
function persistSession(state: StoredState, trust: boolean): void {
  const keep = trust ? localStorage : sessionStorage;
  const drop = trust ? sessionStorage : localStorage;
  try {
    keep.setItem(STORAGE_KEY, JSON.stringify(state));
  } catch {
    /* ignore */
  }
  try {
    drop.removeItem(STORAGE_KEY);
  } catch {
    /* ignore */
  }
}

interface AuthContextValue extends AuthState {
  googleConfigured: boolean;
  trustDevice: boolean;
  setTrustDevice: (value: boolean) => void;
  /** `anotherAccount`: ignore the account signed in now and let Google ask which one. */
  signInGoogle: (opts?: { anotherAccount?: boolean }) => Promise<void>;
  signOutGoogle: () => void;
  /** `rejected`: a token Drive just refused (401), so it's renewed even if it looks unexpired. */
  getGoogleAccessToken: (rejected?: string) => Promise<string | null>;
  error: string | null;
  clearError: () => void;
}

const AuthContext = createContext<AuthContextValue | null>(null);

export function AuthProvider({ children }: { children: ReactNode }) {
  const [trustDevice, setTrustDeviceState] = useState<boolean>(readTrustDevice);
  const [state, setState] = useState<AuthState>(() => {
    const stored = loadStored();
    return { google: stored.google };
  });
  const [error, setError] = useState<string | null>(null);
  const [waiting, setWaiting] = useState(false);

  // Persist the full session (identity + token) so a reload within the token's
  // hour-long life reuses it instead of round-tripping to Google. Re-runs when
  // the trust setting flips, which moves the blob to the right store.
  useEffect(() => {
    persistSession({ google: state.google }, trustDevice);
    if (state.google) setSignedInHere(true);
  }, [state, trustDevice]);

  // A tab opened without a session of its own (see SIGNED_IN_KEY) picks up the
  // sign-in this browser holds, instead of showing the person signed out.
  useEffect(() => {
    if (!CAN_RENEW_SILENTLY || loadStored().google || !signedInHere()) return;
    let cancelled = false;
    restoreFromHelper(readTrustDevice())
      .then((session) => {
        if (cancelled) return;
        if (session) setState((s) => (s.google ? s : { ...s, google: session }));
        else setSignedInHere(false); // Signed out at the helper: stop asking.
      })
      // Couldn't tell (offline): stay signed out in this tab, ask again next open.
      .catch((e) => console.warn('Sign-in helper restore failed:', e));
    return () => {
      cancelled = true;
    };
  }, []);

  const setTrustDevice = useCallback((value: boolean) => {
    try {
      localStorage.setItem(TRUST_KEY, value ? '1' : '0');
    } catch {
      /* ignore */
    }
    setTrustDeviceState(value);
  }, []);

  const signInGoogle = useCallback(async (opts?: { anotherAccount?: boolean }) => {
    setError(null);
    setWaiting(true);
    try {
      // On a reconnect we know which account this is — pin to it so a
      // multi-account browser re-mints against the right one.
      const hint = opts?.anotherAccount ? undefined : state.google?.identity.email;
      const session = await signInWithGoogle(hint, trustDevice);
      setState((s) => ({ ...s, google: session }));
    } catch (e) {
      if (e instanceof SignInClosed) return;
      setError(e instanceof Error ? e.message : 'Google sign-in failed');
    } finally {
      setWaiting(false);
    }
  }, [state.google?.identity.email, trustDevice]);

  const signOutGoogle = useCallback(() => {
    // Forget it now, not on the next render: a reload may follow straight away
    // (Sign out and erase).
    setSignedInHere(false);
    for (const store of [localStorage, sessionStorage]) {
      try {
        store.removeItem(STORAGE_KEY);
      } catch {
        /* ignore */
      }
    }
    setState((s) => {
      if (s.google) forgetGoogleSignIn();
      return { ...s, google: null };
    });
  }, []);

  // Several screens and the sync can ask at once when the token runs out; they share one renewal.
  const renewing = useRef<Promise<string | null> | null>(null);
  const getGoogleAccessToken = useCallback(async (rejected?: string) => {
    const current = state.google;
    if (!current) return null;
    if (current.accessToken && current.accessToken !== rejected && current.expiresAt - 60_000 > Date.now()) {
      return current.accessToken;
    }
    renewing.current ??= refreshGoogleToken(current.identity.email, trustDevice)
      .then((refreshed) => {
        if (!refreshed) return null;
        setState((s) => ({ ...s, google: refreshed }));
        return refreshed.accessToken;
      })
      .finally(() => {
        renewing.current = null;
      });
    return renewing.current;
  }, [state.google, trustDevice]);

  const value = useMemo<AuthContextValue>(
    () => ({
      google: state.google,
      // Nobody signs in to the sample: it would end up in their Drive.
      googleConfigured: isGoogleConfigured() && !isDemo,
      trustDevice,
      setTrustDevice,
      signInGoogle,
      signOutGoogle,
      getGoogleAccessToken,
      error,
      clearError: () => setError(null),
    }),
    [
      state,
      error,
      trustDevice,
      setTrustDevice,
      signInGoogle,
      signOutGoogle,
      getGoogleAccessToken,
    ],
  );

  return (
    <AuthContext.Provider value={value}>
      {children}
      {/* The sign-in window can't be watched (Google's pages cut the link), so
          say what's happening and let the person stop waiting. Only with the
          sign-in helper; Google's own popup reports a closed window itself. */}
      {waiting && CAN_RENEW_SILENTLY && (
        <div className={NOTICE_DOCK}>
          <Notice
            controls={
              <button type="button" onClick={cancelSignIn} className={NOTICE_DISMISS}>
                Cancel
              </button>
            }
          >
            Finish signing in in the Google window.
          </Notice>
        </div>
      )}
    </AuthContext.Provider>
  );
}

export function useAuth(): AuthContextValue {
  const ctx = useContext(AuthContext);
  if (!ctx) throw new Error('useAuth must be used within AuthProvider');
  return ctx;
}
