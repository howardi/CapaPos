import { describe, expect, it } from 'vitest';
import {
  a4BankRows,
  bankCurrencyOf,
  bankDisplayName,
  sortBankAccountsForReceipt,
  thermalBankLine,
} from '../src/lib/bankCurrency';
import type { BankAccount } from '../src/lib/types';

/** An account exactly as it is cached on a till that has never seen the currency field. */
function legacyAccount(overrides: Partial<BankAccount> = {}): BankAccount {
  const { currency: _currency, swift_code: _swift, ...stripped } = overrides;
  return {
    id: 'bank-1',
    bank_name: 'GTBank',
    account_name: 'Ada Oil Ltd',
    account_number: '0123456789',
    is_default: false,
    show_on_receipt: true,
    ...stripped,
  } as BankAccount;
}

function account(overrides: Partial<BankAccount> = {}): BankAccount {
  return { ...legacyAccount(), currency: 'NGN', swift_code: '', ...overrides };
}

describe('bank account currency', () => {
  it('reads accounts stored before the currency field as Naira', () => {
    expect(bankCurrencyOf({})).toBe('NGN');
    expect(bankCurrencyOf({ currency: undefined })).toBe('NGN');
    expect(bankCurrencyOf({ currency: 'USD' })).toBe('USD');
  });

  it('tags the currency on the account name for every surface', () => {
    expect(bankDisplayName(legacyAccount())).toBe('GTBank (NGN)');
    expect(bankDisplayName(account({ currency: 'USD' }))).toBe('GTBank (USD)');
  });

  it('keeps the 80mm line unchanged for a naira account with no routing code', () => {
    expect(thermalBankLine(legacyAccount(), true)).toBe('GTBank (NGN) — 0123456789 (Ada Oil Ltd)');
  });

  it('appends the optional SWIFT code to a USD line and nothing to a USD account without one', () => {
    expect(thermalBankLine(account({ currency: 'USD', swift_code: 'GTBINGLA' }), true)).toBe(
      'GTBank (USD) — 0123456789 • SWIFT: GTBINGLA (Ada Oil Ltd)',
    );
    expect(thermalBankLine(account({ currency: 'USD' }), true)).toBe('GTBank (USD) — 0123456789 (Ada Oil Ltd)');
    expect(thermalBankLine(account({ currency: 'USD', swift_code: '   ' }), true)).toBe(
      'GTBank (USD) — 0123456789 (Ada Oil Ltd)',
    );
  });

  it('uses pipe separators and still carries the SWIFT code on 58mm', () => {
    expect(thermalBankLine(account({ currency: 'USD', swift_code: 'GTBINGLA' }), false)).toBe(
      'GTBank (USD) | 0123456789 | SWIFT: GTBINGLA | Ada Oil Ltd',
    );
    expect(thermalBankLine(legacyAccount(), false)).toBe('GTBank (NGN) | 0123456789 | Ada Oil Ltd');
  });

  it('drops an empty holder name instead of printing bare brackets', () => {
    expect(thermalBankLine(account({ account_name: '  ' }), true)).toBe('GTBank (NGN) — 0123456789');
  });

  it('shows a SWIFT row on the A4 invoice only when the account has one', () => {
    expect(a4BankRows(legacyAccount())).toEqual([
      { label: 'Account', value: '0123456789' },
      { label: 'Name', value: 'Ada Oil Ltd' },
    ]);
    expect(a4BankRows(account({ currency: 'USD', swift_code: 'GTBINGLA' }))).toEqual([
      { label: 'Account', value: '0123456789' },
      { label: 'Name', value: 'Ada Oil Ltd' },
      { label: 'SWIFT', value: 'GTBINGLA' },
    ]);
  });

  it('orders the receipt block default first, then naira before dollar', () => {
    const usd = account({ id: 'usd', bank_name: 'Zenith', currency: 'USD' });
    const naira = account({ id: 'ngn', bank_name: 'Access' });
    const secondDefault = account({ id: 'usd-default', bank_name: 'GTBank', currency: 'USD', is_default: true });
    expect(sortBankAccountsForReceipt([usd, naira, secondDefault]).map((row) => row.id)).toEqual([
      'usd-default',
      'ngn',
      'usd',
    ]);
  });

  it('leaves the caller array untouched', () => {
    const rows = [account({ id: 'usd', currency: 'USD' }), account({ id: 'ngn' })];
    sortBankAccountsForReceipt(rows);
    expect(rows.map((row) => row.id)).toEqual(['usd', 'ngn']);
  });
});
