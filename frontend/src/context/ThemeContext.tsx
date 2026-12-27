import { createContext, useCallback, useContext, useEffect, useState, type ReactNode } from 'react';
import { useLiveQuery } from 'dexie-react-hooks';
import { db } from '../db/dexie';
import type { ThemePreference } from '../lib/types';

export type ResolvedTheme = 'dark' | 'light';

// Keyed under the old product name on purpose — renaming it resets every till's theme.
const STORAGE_KEY = 'capapos_theme';

const media = window.matchMedia('(prefers-color-scheme: light)');

interface ThemeContextValue {
  preference: ThemePreference;
  resolved: ResolvedTheme;
  setPreference: (pref: ThemePreference) => void;
  toggle: () => void;
}

const ThemeContext = createContext<ThemeContextValue | null>(null);

function readStoredPreference(): ThemePreference {
  try {
    const stored = localStorage.getItem(STORAGE_KEY);
    if (stored === 'dark' || stored === 'light' || stored === 'system') return stored;
  } catch {
    /* storage unavailable */
  }
  return 'dark';
}

export function ThemeProvider({ children }: { children: ReactNode }) {
  const [preference, setPreferenceState] = useState<ThemePreference>(readStoredPreference);
  const [systemIsLight, setSystemIsLight] = useState(() => media.matches);

  // The tenant settings document is the source of truth; localStorage is the
  // fast no-flash boot cache. Applying it here keeps all devices in sync.
  const liveSettings = useLiveQuery(() => db.settings.toArray(), [], []);
  const settingsTheme = liveSettings?.[0]?.theme;

  useEffect(() => {
    if (settingsTheme === 'dark' || settingsTheme === 'light' || settingsTheme === 'system') {
      setPreferenceState(settingsTheme);
    }
  }, [settingsTheme]);

  useEffect(() => {
    const onChange = (event: MediaQueryListEvent) => setSystemIsLight(event.matches);
    media.addEventListener('change', onChange);
    return () => media.removeEventListener('change', onChange);
  }, []);

  const resolved: ResolvedTheme = preference === 'system' ? (systemIsLight ? 'light' : 'dark') : preference;

  useEffect(() => {
    document.documentElement.classList.toggle('dark', resolved === 'dark');
  }, [resolved]);

  const setPreference = useCallback((pref: ThemePreference) => {
    setPreferenceState(pref);
    try {
      localStorage.setItem(STORAGE_KEY, pref);
    } catch {
      /* storage unavailable */
    }
  }, []);

  const toggle = useCallback(() => {
    setPreference(resolved === 'dark' ? 'light' : 'dark');
  }, [resolved, setPreference]);

  return (
    <ThemeContext.Provider value={{ preference, resolved, setPreference, toggle }}>
      {children}
    </ThemeContext.Provider>
  );
}

export function useTheme(): ThemeContextValue {
  const value = useContext(ThemeContext);
  if (!value) throw new Error('useTheme must be used inside ThemeProvider');
  return value;
}
