import { createContext, useCallback, useContext, useEffect, useMemo, useState, type ReactNode } from 'react';
import type { AuthUser, LoginResponse, OfflineUser, StoreSettings } from '../lib/types';
import { pinHashMatches } from '../lib/utils';
import { db, ensureSettings, saveOfflineUsers, switchTenantDb } from '../db/dexie';
import { api, setAuthToken, setUnauthorizedHandler } from '../services/api';
import { syncEngine } from '../services/syncEngine';

const SESSION_KEY = 'capapos_session';

interface Session {
  token: string | null;
  user: AuthUser | null;
  tenantId: string;
  offline: boolean;
}

export interface RegisterInput {
  business_name: string;
  store_slug?: string;
  owner_name: string;
  email: string;
  phone: string;
  password: string;
  default_currency?: string;
  main_branch_name?: string;
}

interface AuthContextValue {
  user: AuthUser | null;
  offline: boolean;
  tenantId: string;
  login: (username: string, password: string, storeSlug?: string) => Promise<void>;
  register: (input: RegisterInput) => Promise<void>;
  offlineLogin: (userId: string, pin: string) => Promise<void>;
  lock: () => void;
  logout: () => Promise<void>;
  settings: StoreSettings;
  refreshSettings: () => Promise<StoreSettings>;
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
      const parsed = JSON.parse(raw) as Partial<Session>;
      if (parsed.user) {
        return {
          token: parsed.token ?? null,
          user: parsed.user,
          tenantId: parsed.tenantId ?? '',
          offline: parsed.offline ?? false,
        };
      }
    }
  } catch {
    /* corrupted session */
  }
  return { token: null, user: null, tenantId: '', offline: false };
}

export function AuthProvider({ children }: { children: ReactNode }) {
  const [session, setSession] = useState<Session>(loadSession);
  const [settings, setSettings] = useState<StoreSettings | null>(null);

  // Open the session's tenant database before any query touches `db`, so
  // cached data, offline users and pending events always resolve per tenant.
  if (session.tenantId) switchTenantDb(session.tenantId);

  const persist = useCallback((next: Session) => {
    setSession(next);
    try {
      localStorage.setItem(SESSION_KEY, JSON.stringify(next));
    } catch {
      /* storage unavailable */
    }
  }, []);

  const refreshSettings = useCallback(async () => {
    const doc = await ensureSettings();
    setSettings(doc);
    return doc;
  }, []);

  useEffect(() => {
    void refreshSettings();
  }, [refreshSettings]);

  useEffect(() => {
    setAuthToken(session.token);
    syncEngine.start(() => session.user !== null && session.token !== null);
    setUnauthorizedHandler(() => {
      // Token expired server-side: drop to PIN unlock / re-login but keep local data.
      persist({ token: null, user: null, tenantId: session.tenantId, offline: false });
    });
    return () => syncEngine.stop();
  }, [session.token, session.user, session.tenantId, persist]);

  const applyLoginResponse = useCallback(
    async (response: LoginResponse) => {
      switchTenantDb(response.tenant_id || '');
      setAuthToken(response.access_token);
      if (response.settings) {
        const existing = await db.settings.get(response.settings.id);
        if (!existing || (existing.updated_at || '') <= response.settings.updated_at) {
          await db.settings.put(response.settings);
        }
      }
      await saveOfflineUsers(response.offline_users as OfflineUser[]);
      await db.meta.put({ key: 'last_synced_at', value: response.server_time });
      persist({
        token: response.access_token,
        user: response.user,
        tenantId: response.tenant_id || '',
        offline: false,
      });
      await refreshSettings();
      void syncEngine.syncNow();
    },
    [persist, refreshSettings],
  );

  const login = useCallback(
    async (username: string, password: string, storeSlug?: string) => {
      const response = await api.login(username.trim(), password, storeSlug);
      await applyLoginResponse(response);
    },
    [applyLoginResponse],
  );

  const register = useCallback(
    async (input: RegisterInput) => {
      const response = await api.register(input);
      await applyLoginResponse(response);
    },
    [applyLoginResponse],
  );

  const offlineLogin = useCallback(
    async (userId: string, pin: string) => {
      const cached = await db.users_offline.get(userId);
      if (!cached || !cached.pin_hash) {
        throw new Error('No offline profile for this user. Connect to the internet and log in once.');
      }
      if (!(await pinHashMatches(pin, cached.pin_salt, cached.pin_hash))) {
        throw new Error('Incorrect PIN');
      }
      persist({
        token: session.token,
        user: {
          id: cached.id,
          username: cached.username,
          display_name: cached.display_name,
          role: cached.role,
        },
        tenantId: session.tenantId,
        offline: true,
      });
    },
    [persist, session.token, session.tenantId],
  );

  const lock = useCallback(() => {
    persist({ token: session.token, user: null, tenantId: session.tenantId, offline: false });
  }, [persist, session.token, session.tenantId]);

  const logout = useCallback(async () => {
    const pending = await db.sync_queue.where('status').anyOf('pending', 'syncing').count();
    if (pending > 0) {
      const ok = window.confirm(
        `${pending} unsynced change(s) are still on this device. Logging out does not delete them, ` +
          'but they will not sync until you log back into this store. Log out anyway?',
      );
      if (!ok) return;
    }
    setAuthToken(null);
    persist({ token: null, user: null, tenantId: '', offline: false });
    switchTenantDb('');
  }, [persist]);

  const value = useMemo<AuthContextValue | null>(
    () =>
      settings
        ? {
            user: session.user,
            offline: session.offline,
            tenantId: session.tenantId,
            login,
            register,
            offlineLogin,
            lock,
            logout,
            settings,
            refreshSettings,
          }
        : null,
    [settings, session, login, register, offlineLogin, lock, logout, refreshSettings],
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
