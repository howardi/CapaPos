import type { BankAccount, BankCurrency } from './types';

export const BANK_CURRENCY_META: Record<BankCurrency, { label: string; symbol: string }> = {
  NGN: { label: 'NGN (₦)', symbol: '₦' },
  USD: { label: 'USD ($)', symbol: '$' },
};

export const BANK_CURRENCIES = Object.keys(BANK_CURRENCY_META) as BankCurrency[];

/** Accounts cached before currency tagging exist, so a missing tag always means Naira. */
export function bankCurrencyOf(account: Pick<BankAccount, 'currency'>): BankCurrency {
  return account.currency === 'USD' ? 'USD' : 'NGN';
}

export function bankSwiftCode(account: Pick<BankAccount, 'swift_code'>): string {
  return (account.swift_code ?? '').trim();
}

/** `GTBank (USD)` — the currency tag that keeps a domiciliary account from being paid in Naira. */
export function bankDisplayName(account: BankAccount): string {
  return `${account.bank_name.trim()} (${bankCurrencyOf(account)})`;
}

export function thermalBankLine(account: BankAccount, wide: boolean): string {
  const number = account.account_number.trim();
  const name = account.account_name.trim();
  const swift = bankSwiftCode(account);
  if (wide) {
    const line = `${bankDisplayName(account)} — ${number}${swift ? ` • SWIFT: ${swift}` : ''}`;
    return name ? `${line} (${name})` : line;
  }
  return [bankDisplayName(account), number, swift ? `SWIFT: ${swift}` : '', name].filter(Boolean).join(' | ');
}

export function a4BankRows(account: BankAccount): { label: string; value: string }[] {
  const swift = bankSwiftCode(account);
  return [
    { label: 'Account', value: account.account_number.trim() },
    { label: 'Name', value: account.account_name.trim() },
    { label: 'SWIFT', value: swift },
  ].filter((row) => row.value !== '');
}

/** Default account first, then Naira before dollar so the two never sit side by side by accident. */
export function sortBankAccountsForReceipt(accounts: BankAccount[]): BankAccount[] {
  return [...accounts].sort((a, b) => {
    if (a.is_default !== b.is_default) return a.is_default ? -1 : 1;
    return BANK_CURRENCIES.indexOf(bankCurrencyOf(a)) - BANK_CURRENCIES.indexOf(bankCurrencyOf(b));
  });
}
