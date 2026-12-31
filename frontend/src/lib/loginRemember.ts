const REMEMBER_KEY = 'uchpos-remember-account';
const MAX_ACCOUNT_CHARS = 120;

export interface AccountStore {
  getItem(key: string): string | null;
  setItem(key: string, value: string): void;
  removeItem(key: string): void;
}

/**
 * "Remember me" keeps only the email or username that gets typed into the account box — never the
 * password, which is what makes it safe to leave on a shared till. Storage is injected rather than
 * reached for directly because the suite runs in node, where there is no `window`.
 */
export function readRememberedAccount(store?: Pick<AccountStore, 'getItem'> | null): string {
  try {
    const raw = store?.getItem(REMEMBER_KEY);
    return typeof raw === 'string' ? raw.trim().slice(0, MAX_ACCOUNT_CHARS) : '';
  } catch {
    return '';
  }
}

/** Blank means the box was unticked, which clears the row instead of writing an empty name. */
export function rememberAccount(store: AccountStore | undefined, account: string): void {
  const text = account.trim().slice(0, MAX_ACCOUNT_CHARS);
  try {
    if (text) store?.setItem(REMEMBER_KEY, text);
    else store?.removeItem(REMEMBER_KEY);
  } catch {
    // Private-mode Safari throws on any write. Signing in must not fail over a forgotten checkbox.
  }
}

export function forgetRememberedAccount(store?: Pick<AccountStore, 'removeItem'> | null): void {
  try {
    store?.removeItem(REMEMBER_KEY);
  } catch {
    // Same story as above: a storage that refuses to be cleared has nothing to leak either.
  }
}
