import { createContext, useCallback, useContext, useEffect, useMemo, useRef, useState, type ReactNode } from 'react';
import { useNavigate } from 'react-router-dom';
import type { AuthCacheEntry, AuthUser, LoginResponse, OfflineUser, RegisterRequest, StoreSettings } from '../lib/types';
import { derivePasswordVerifier, nowIso, pinHashMatches, verifyPasswordVerifier } from '../lib/utils';
import type { SettingsStatus } from '../lib/onboarding';
import { currentAppPath } from '../lib/authReturn';
import { capturePosCart } from '../lib/posSnapshot';
import { loginCursor } from '../lib/syncCursor';
import { isRosterVisible } from '../lib/staffRoster';
import {
  cacheAuthProfile,
  db,
  deviceTenantId,
  ensureSettings,
  findCachedAuthProfile,
  getCachedAuthProfile,
  getMeta,
  recordCachedAuthFailure,
  saveCachedAuthTokens,
  saveOfflineUsers,
  scaffoldSettings,
  setDeviceTenantId,
  setMeta,
  touchCachedAuthProfile,
  wipeDeviceBusinessStorage,
  wipeDeviceCache,
} from '../db/dexie';
import { api, setAuthToken, setRefreshHandler, setUnauthorizedHandler } from '../services/api';
import { syncEngine } from '../services/syncEngine';
import { useToast } from './ToastContext';

// Old product name kept on purpose: renaming it signs every cached offline session out.
const SESSION_KEY = 'capapos_session';

/** Past this many wrong offline credentials the message points at the other unlock method. */
const WARN_AFTER_FAILED_ATTEMPTS = 3;

/** How often an offline session tries to trade its cached refresh token for a live one. */
const REAUTH_POLL_MS = 45_000;

/** How long a restored session waits for the first pull to explain the store before it just loads. */
const SETTINGS_ANSWER_TIMEOUT_MS = 8_000;

interface Session {
  token: string | null;
  user: AuthUser | null;
  offline: boolean;
}

interface AuthContextValue {
  user: AuthUser | null;
  offline: boolean;
  isOfflineSession: boolean;
  login: (identifier: string, password: string) => Promise<void>;
  register: (body: RegisterRequest) => Promise<void>;
  offlineLogin: (identifier: string, pin: string) => Promise<void>;
  offlinePasswordLogin: (identifier: string, password: string) => Promise<void>;
  lock: () => void;
  logout: () => void;
  signOut: (options?: { wipeDevice?: boolean }) => Promise<void>;
  settings: StoreSettings;
  settingsStatus: SettingsStatus;
  refreshSettings: () => Promise<StoreSettings>;
  applyProfile: (next: AuthUser) => void;
}

const AuthContext = createContext<AuthContextValue | null>(null);

export function useAuth(): AuthContextValue {
  const value = useContext(AuthContext);
  if (!value) throw new Error('useAuth must be used inside AuthProvider');
  return value;
}

function loadSession(): Session {
  try {
    const raw = localStorage.getItem(SESSION_KEY);
    if (raw) {
      const parsed = JSON.parse(raw) as Session;
      if (parsed.user) return parsed;
    }
  } catch {
    /* corrupted session */
  }
  return { token: null, user: null, offline: false };
}

function profileToUser(entry: AuthCacheEntry): AuthUser {
  return {
    id: entry.user_id,
    username: entry.username,
    display_name: entry.display_name,
    email: entry.email,
    role: entry.role,
    tenant_id: entry.tenant_id,
    branch_id: entry.branch_id,
    is_super_admin: entry.is_super_admin,
    avatar_url: entry.avatar_url ?? '',
  };
}

/** User id first (a tapped profile tile), then a typed username or email. */
async function resolveCachedProfile(identifier: string): Promise<AuthCacheEntry | undefined> {
  const key = identifier.trim();
  if (!key) return undefined;
  return (await getCachedAuthProfile(key)) ?? (await findCachedAuthProfile(key));
}

/** Counts the miss so the login screen can point at a stale cache. */
async function failedCredential(userId: string, message: string): Promise<Error> {
  const attempts = await recordCachedAuthFailure(userId);
  if (attempts >= WARN_AFTER_FAILED_ATTEMPTS) {
    return new Error(`${message}. ${attempts} failed attempts on this device — try the other unlock method.`);
  }
  return new Error(message);
}

/**
 * A till handed from one store to another cannot keep the first store's rows: applyPull
 * only writes what the new tenant sends, so anything left behind would sit on the device
 * readable and ownerless. The outbox is dropped rather than flushed because the caller has
 * already swapped in the new token, which would post the old store's sales under the wrong
 * tenant. Returns whether the device was cleared, so the caller can say so out loud.
 */
async function resetIfStoreChanged(nextTenantId: string): Promise<boolean> {
  if (!nextTenantId) return false;
  // The meta marker is the fast answer, but a till that cached rows before it existed has
  // none — reading only the marker lets store A's cache survive store B's first sign-in.
  const current = await deviceTenantId();
  if (!current || current === nextTenantId) return false;
  await wipeDeviceCache();
  wipeDeviceBusinessStorage();
  return true;
}

export function AuthProvider({ children }: { children: ReactNode }) {
  const [session, setSession] = useState<Session>(loadSession);
  // A signed-out device seeds the scaffold so the public shell paints on the first frame instead of
  // waiting for IndexedDB to open. A restored session seeds nothing: showing invented defaults in
  // place of the owner's real store name is worse than the moment it covers.
  const [settings, setSettings] = useState<StoreSettings | null>(() =>
    session.user ? null : scaffoldSettings(),
  );
  const [settingsStatus, setSettingsStatus] = useState<SettingsStatus>('pending');
  const currentUserId = useRef<string | null>(session.user?.id ?? null);
  const refreshInFlight = useRef<Promise<boolean> | null>(null);
  const { toast } = useToast();
  const navigate = useNavigate();

  const persist = useCallback((next: Session) => {
    setSession(next);
    currentUserId.current = next.user?.id ?? null;
    try {
      localStorage.setItem(SESSION_KEY, JSON.stringify(next));
    } catch {
      /* storage unavailable */
    }
  }, []);

  const refreshSettings = useCallback(async () => {
    const doc = await ensureSettings();
    setSettings(doc);
    // Reading local rows can prove the store is known (a cached server document) but can never
    // make a scaffold known, so the status only ever moves forward here.
    if (!doc.local_draft) setSettingsStatus('ready');
    return doc;
  }, []);

  useEffect(() => {
    void refreshSettings();
  }, [refreshSettings]);

  /**
   * A till booting into a restored session with an emptied cache holds only its own defaults, so
   * the first pull is what settles them. Watch the sync engine for that document and stop waiting
   * if it never comes, because an unanswered server must load the app rather than park the
   * operator on a spinner — and must never be read as "this store has not been set up".
   */
  useEffect(() => {
    if (settingsStatus !== 'pending' || !session.user) return undefined;
    const unsubscribe = syncEngine.subscribe(() => {
      void refreshSettings();
    });
    // With no network there is no answer to wait for, so an offline unlock reaches the app at once
    // instead of sitting behind a spinner for the length of a timeout.
    if (!navigator.onLine) {
      setSettingsStatus('unconfirmed');
      return unsubscribe;
    }
    const timer = setTimeout(() => {
      setSettingsStatus((current) => (current === 'pending' ? 'unconfirmed' : current));
    }, SETTINGS_ANSWER_TIMEOUT_MS);
    return () => {
      unsubscribe();
      clearTimeout(timer);
    };
  }, [refreshSettings, session.user, settingsStatus]);

  /**
   * Turns a cached refresh token into a live access token with no password prompt, which is
   * what lets a terminal that unlocked offline keep working once the network is back.
   */
  const runRefresh = useCallback(async (): Promise<boolean> => {
    const userId = currentUserId.current;
    if (!userId || !navigator.onLine) return false;
    const cached = await getCachedAuthProfile(userId);
    if (!cached?.refresh_token) return false;
    if (cached.refresh_expires_at && cached.refresh_expires_at <= nowIso()) return false;
    try {
      const response = await api.refresh(cached.refresh_token);
      setAuthToken(response.access_token);
      await saveCachedAuthTokens(userId, {
        refresh_token: response.refresh_token ?? '',
        refresh_expires_at: response.refresh_expires_at ?? '',
      });
      persist({ token: response.access_token, user: response.user, offline: false });
      return true;
    } catch {
      // A revoked or expired refresh token must not cost the operator their offline work:
      // the local session and queued changes stay put, and PIN unlock still opens the app.
      return false;
    }
  }, [persist]);

  const reauth = useCallback(async (): Promise<boolean> => {
    // Several requests can 401 against one dead token; they share a single refresh.
    if (refreshInFlight.current) return refreshInFlight.current;
    const attempt = runRefresh();
    refreshInFlight.current = attempt;
    try {
      return await attempt;
    } finally {
      refreshInFlight.current = null;
    }
  }, [runRefresh]);

  useEffect(() => {
    setAuthToken(session.token);
    syncEngine.start(() => session.user !== null && session.token !== null);
    setUnauthorizedHandler(() => {
      // Nothing left to refresh with: drop to PIN unlock / re-login but keep local data.
      persist({ token: null, user: null, offline: false });
    });
    setRefreshHandler(() => reauth());
    return () => syncEngine.stop();
  }, [session.token, session.user, persist, reauth]);

  useEffect(() => {
    if (!session.user) return undefined;
    const revive = () => {
      // Coming back online is when an offline session becomes a real one again.
      void reauth().then(() => syncEngine.syncNow());
    };
    window.addEventListener('online', revive);
    // A server that wakes up while the device never left the network fires no `online` event,
    // so an offline session has to ask for its token back on a timer or the queue never drains.
    // Booting straight into an offline session also tries once immediately.
    if (session.offline) revive();
    const timer = session.offline ? setInterval(revive, REAUTH_POLL_MS) : null;
    return () => {
      window.removeEventListener('online', revive);
      if (timer !== null) clearInterval(timer);
    };
  }, [session.user, session.offline, reauth]);

  const cacheCredentials = useCallback(async (response: LoginResponse, password: string) => {
    const me = response.user;
    if (!me?.id) return;
    const previous = await getCachedAuthProfile(me.id);
    const local = response.offline_users.find((u) => u.id === me.id);
    const verifier = await derivePasswordVerifier(password);
    const entry: AuthCacheEntry = {
      user_id: me.id,
      username: me.username,
      display_name: me.display_name || me.username,
      email: me.email ?? previous?.email ?? '',
      role: me.role,
      is_super_admin: Boolean(me.is_super_admin),
      tenant_id: me.tenant_id ?? previous?.tenant_id ?? '',
      branch_id: me.branch_id ?? previous?.branch_id ?? 'MAIN',
      pin_salt: local?.pin_salt ?? previous?.pin_salt ?? '',
      pin_hash: local?.pin_hash ?? previous?.pin_hash ?? '',
      pin_updated_at: local?.pin_updated_at ?? previous?.pin_updated_at ?? '',
      verifier_salt: verifier.salt,
      verifier_hash: verifier.hash,
      pbkdf2_iterations: verifier.iterations,
      refresh_token: response.refresh_token ?? '',
      refresh_expires_at: response.refresh_expires_at ?? '',
      cached_at: nowIso(),
      last_used_at: nowIso(),
      failed_attempts: 0,
      avatar_url: me.avatar_url ?? previous?.avatar_url ?? '',
    };
    await cacheAuthProfile(entry);
  }, []);

  const adoptSession = useCallback(
    async (response: LoginResponse, password: string | null) => {
      const cleared = await resetIfStoreChanged(response.user?.tenant_id ?? '');
      if (cleared) {
        toast('warning', 'Signed in to a different store — the previous store\u2019s offline data was cleared from this device.');
      }
      setAuthToken(response.access_token);
      if (response.settings) {
        const existing = await db.settings.get(response.settings.id);
        // The store's real document beats a scaffold of defaults whatever its stamp says, and it also
        // beats a row belonging to some other tenant — which is what the old scaffold left behind.
        const foreignTenant =
          !!existing && !!response.user?.tenant_id && existing.tenant_id !== response.user.tenant_id;
        if (!existing || existing.local_draft || foreignTenant || (existing.updated_at || '') <= response.settings.updated_at) {
          await db.settings.put(response.settings);
        }
      }
      await saveOfflineUsers(response.offline_users as OfflineUser[]);
      // Signing in earns no watermark. Stamping the login instant made the first delta pull ask only
      // for records newer than the sign-in and skip the store's whole history, so the cursor stays
      // where the last real pull left it — and a till holding nothing starts again from empty.
      const localIsEmpty = (await db.sales.count()) === 0 && (await db.products.count()) === 0;
      await setMeta('last_synced_at', loginCursor(await getMeta('last_synced_at'), localIsEmpty));
      if (response.user?.tenant_id) {
        // After the wipe, because clearing the device clears this key too.
        await setDeviceTenantId(response.user.tenant_id);
      }
      persist({ token: response.access_token, user: response.user, offline: false });
      if (password) {
        await cacheCredentials(response, password);
      } else if (response.refresh_token && response.user?.id) {
        await saveCachedAuthTokens(response.user.id, {
          refresh_token: response.refresh_token,
          refresh_expires_at: response.refresh_expires_at ?? '',
        });
      }
      const hydrated = await refreshSettings();
      // Signing in is the server answering for this tenant, so the row on disk is now either that
      // answer — which the onboarding gate may judge — or a scaffold the answer has not displaced
      // yet, which it may not.
      setSettingsStatus(hydrated.local_draft ? 'pending' : 'ready');
      // Signing in also pulls the tenant's data, which is what makes this device usable offline.
      void syncEngine.syncNow();
    },
    [cacheCredentials, persist, refreshSettings, toast],
  );

  const login = useCallback(
    async (identifier: string, password: string) => {
      const response = await api.login(identifier.trim(), password);
      await adoptSession(response, password);
    },
    [adoptSession],
  );

  const register = useCallback(
    async (body: RegisterRequest) => {
      const response = await api.register(body);
      await adoptSession(response, body.password);
    },
    [adoptSession],
  );

  const offlineLogin = useCallback(
    async (identifier: string, pin: string) => {
      const entry = await resolveCachedProfile(identifier);
      if (entry?.pin_hash) {
        if (!(await pinHashMatches(pin, entry.pin_salt, entry.pin_hash))) {
          throw await failedCredential(entry.user_id, 'Incorrect PIN');
        }
        await touchCachedAuthProfile(entry.user_id);
        persist({ token: session.token, user: profileToUser(entry), offline: true });
        return;
      }

      // Profiles cached before this device had an auth cache still hold a usable PIN hash.
      const key = identifier.trim();
      const legacy =
        (await db.users_offline.get(key)) ??
        (await db.users_offline.filter((u) => u.username.toLowerCase() === key.toLowerCase()).first());
      if (!legacy?.pin_hash) {
        throw new Error(
          isRosterVisible(legacy ?? {})
            ? 'No offline profile for this user on this device. Log in online here once.'
            : 'This account is no longer active, so this till will not unlock it.',
        );
      }
      if (!(await pinHashMatches(pin, legacy.pin_salt, legacy.pin_hash))) {
        throw new Error('Incorrect PIN');
      }
      persist({
        token: session.token,
        user: {
          id: legacy.id,
          username: legacy.username,
          display_name: legacy.display_name,
          email: legacy.email,
          role: legacy.role,
          tenant_id: legacy.tenant_id,
          branch_id: legacy.branch_id,
          is_super_admin: legacy.is_super_admin,
        },
        offline: true,
      });
    },
    [persist, session.token],
  );

  const offlinePasswordLogin = useCallback(
    async (identifier: string, password: string) => {
      const entry = await resolveCachedProfile(identifier);
      if (!entry?.verifier_hash) {
        throw new Error('This device has no offline password cache for that account. Log in online here once.');
      }
      const ok = await verifyPasswordVerifier(
        password,
        entry.verifier_salt,
        entry.verifier_hash,
        entry.pbkdf2_iterations,
      );
      if (!ok) throw await failedCredential(entry.user_id, 'Incorrect password');
      await touchCachedAuthProfile(entry.user_id);
      persist({ token: session.token, user: profileToUser(entry), offline: true });
    },
    [persist, session.token],
  );

  /**
   * Locking keeps the token and the cached credentials, so this is a hand-off, not an exit: the
   * operator goes to the PIN pad (`fromLock`) and the route they were working on travels with them
   * in `returnTo`, so unlocking puts the till back exactly where the last one left it. The live
   * cart is frozen first, because `/pos` unmounts the moment the route changes.
   */
  const lock = useCallback(() => {
    const returnTo = currentAppPath();
    capturePosCart();
    persist({ token: session.token, user: null, offline: false });
    navigate('/login', { replace: true, state: { fromLock: true, returnTo } });
  }, [persist, session.token, navigate]);

  /**
   * Adopts a profile the server has just confirmed, so a picture the operator uploaded appears in
   * the shell immediately instead of on their next sign-in.
   */
  const applyProfile = useCallback(
    (next: AuthUser) => {
      persist({ ...session, user: next });
    },
    [persist, session],
  );

  /**
   * `wipeDevice: false` leaves every offline credential and queued change on this device, so
   * the next shift unlocks with a PIN straight away. `true` hands the terminal back empty.
   *
   * Sign-out lands on `/`, which is the public landing page once there is no session. Doing it here
   * rather than at each button matters because the till sits on `/pos`: left alone, that path has no
   * public route and the catch-all would throw the operator at the sign-in form instead of the door.
   */
  const signOut = useCallback(
    async ({ wipeDevice = false }: { wipeDevice?: boolean } = {}) => {
      setAuthToken(null);
      if (wipeDevice) {
        await wipeDeviceCache();
        wipeDeviceBusinessStorage();
      }
      persist({ token: null, user: null, offline: false });
      setSettings(null);
      void refreshSettings();
      navigate('/', { replace: true });
    },
    [persist, refreshSettings, navigate],
  );

  const logout = useCallback(() => {
    void signOut();
  }, [signOut]);

  const value = useMemo<AuthContextValue | null>(
    () =>
      settings
        ? {
            user: session.user,
            offline: session.offline,
            isOfflineSession: session.offline,
            login,
            register,
            offlineLogin,
            offlinePasswordLogin,
            lock,
            logout,
            signOut,
            settings,
            settingsStatus,
            refreshSettings,
            applyProfile,
          }
        : null,
    [
      settings,
      settingsStatus,
      session,
      login,
      register,
      offlineLogin,
      offlinePasswordLogin,
      lock,
      logout,
      signOut,
      refreshSettings,
      applyProfile,
    ],
  );

  if (!value) {
    return (
      <div className="flex min-h-screen items-center justify-center bg-navy-900 text-slate-400">
        <div className="h-6 w-6 animate-spin rounded-full border-2 border-emerald-500 border-t-transparent" />
      </div>
    );
  }

  return <AuthContext.Provider value={value}>{children}</AuthContext.Provider>;
}
