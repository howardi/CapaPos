import { describe, expect, it } from 'vitest';
import {
  forgetRememberedAccount,
  readRememberedAccount,
  rememberAccount,
} from '../src/lib/loginRemember';

/** A localStorage stand-in: the suite runs in node, where there is no window. */
function memoryStore(initial: Record<string, string> = {}) {
  const data = new Map(Object.entries(initial));
  const writes: string[] = [];
  return {
    data,
    writes,
    getItem: (key: string) => {
      writes.push(`get ${key}`);
      return data.get(key) ?? null;
    },
    setItem: (key: string, value: string) => {
      writes.push(`set ${key}=${value}`);
      data.set(key, value);
    },
    removeItem: (key: string) => {
      writes.push(`del ${key}`);
      data.delete(key);
    },
  };
}

function lockedStore() {
  return {
    getItem: () => {
      throw new Error('SecurityError');
    },
    setItem: () => {
      throw new Error('SecurityError');
    },
    removeItem: () => {
      throw new Error('SecurityError');
    },
  };
}

describe('remember me on the login screen', () => {
  it('round-trips only the account the till types', () => {
    const store = memoryStore();
    rememberAccount(store, ' ada@tobinsco.ng ');
    expect(readRememberedAccount(store)).toBe('ada@tobinsco.ng');
    expect([...store.data.keys()]).toEqual(['uchpos-remember-account']);
  });

  it('never persists a secret under any spelling of the key', () => {
    const store = memoryStore();
    rememberAccount(store, 'owner');
    expect(store.writes.join('\n')).not.toMatch(/password|pin|secret|token/i);
    expect(store.writes).toEqual(['set uchpos-remember-account=owner']);
  });

  it('clears the row when the box is unticked and when signing in without it', () => {
    const store = memoryStore({ 'uchpos-remember-account': 'owner' });
    expect(readRememberedAccount(store)).toBe('owner');
    rememberAccount(store, '');
    expect(store.data.size).toBe(0);
    rememberAccount(store, 'owner');
    forgetRememberedAccount(store);
    expect(readRememberedAccount(store)).toBe('');
  });

  it('bounds what a tampered row can push into the account box', () => {
    const store = memoryStore({ 'uchpos-remember-account': `${'a'.repeat(200)}  ` });
    expect(readRememberedAccount(store)).toHaveLength(120);
  });

  it('treats a storage that throws as empty rather than failing the sign-in', () => {
    expect(readRememberedAccount(lockedStore())).toBe('');
    expect(() => rememberAccount(lockedStore(), 'owner')).not.toThrow();
    expect(() => forgetRememberedAccount(lockedStore())).not.toThrow();
  });

  it('survives no store at all', () => {
    expect(readRememberedAccount(undefined)).toBe('');
    expect(() => rememberAccount(undefined, 'owner')).not.toThrow();
    expect(() => forgetRememberedAccount(null)).not.toThrow();
  });
});
