import { createContext, useCallback, useContext, useEffect, useMemo, useState, type ReactNode } from 'react';
import type { AuthUser, LoginResponse, OfflineUser, RegisterRequest, StoreSettings } from '../lib/types';
import { pinHashMatches } from '../lib/utils';
import { db, ensureSettings, saveOfflineUsers } from '../db/dexie';
import { api, setAuthToken, setUnauthorizedHandler } from '../services/api';
import { syncEngine } from '../services/syncEngine';

const SESSION_KEY = 'capapos_session';

interface Session {
  token: string | null;
  user: AuthUser | null;
  offline: boolean;
}

interface AuthContextValue {
  user: AuthUser | null;
  offline: boolean;
  login: (username: string, password: string) => Promise<void>;
  register: (body: RegisterRequest) => Promise<void>;
  offlineLogin: (userId: string, pin: string) => Promise<void>;
  lock: () => void;
  logout: () => void;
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
      const parsed = JSON.parse(raw) as Session;
      if (parsed.user) return parsed;
    }
  } catch {
    /* corrupted session */
  }
  return { token: null, user: null, offline: false };
}

export function AuthProvider({ children }: { children: ReactNode }) {
  const [session, setSession] = useState<Session>(loadSession);
  const [settings, setSettings] = useState<StoreSettings | null>(null);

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
      persist({ token: null, user: null, offline: false });
    });
    return () => syncEngine.stop();
  }, [session.token, session.user, persist]);

  const adoptSession = useCallback(
    async (response: LoginResponse) => {
      setAuthToken(response.access_token);
      if (response.settings) {
        const existing = await db.settings.get(response.settings.id);
        if (!existing || (existing.updated_at || '') <= response.settings.updated_at) {
          await db.settings.put(response.settings);
        }
      }
      await saveOfflineUsers(response.offline_users as OfflineUser[]);
      await db.meta.put({ key: 'last_synced_at', value: response.server_time });
      persist({ token: response.access_token, user: response.user, offline: false });
      await refreshSettings();
      void syncEngine.syncNow();
    },
    [persist, refreshSettings],
  );

  const login = useCallback(
    async (username: string, password: string) => {
      const response = await api.login(username.trim(), password);
      await adoptSession(response);
    },
    [adoptSession],
  );

  const register = useCallback(
    async (body: RegisterRequest) => {
      const response = await api.register(body);
      await adoptSession(response);
    },
    [adoptSession],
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
          is_super_admin: cached.is_super_admin,
        },
        offline: true,
      });
    },
    [persist, session.token],
  );

  const lock = useCallback(() => {
    persist({ token: session.token, user: null, offline: false });
  }, [persist, session.token]);

  const logout = useCallback(() => {
    setAuthToken(null);
    persist({ token: null, user: null, offline: false });
  }, [persist]);

  const value = useMemo<AuthContextValue | null>(
    () =>
      settings
        ? {
            user: session.user,
            offline: session.offline,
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
