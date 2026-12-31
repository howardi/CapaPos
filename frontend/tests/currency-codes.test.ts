import { describe, expect, it } from 'vitest';
import { CURRENCIES } from '../src/lib/types';
import { currencySymbol, formatCurrency } from '../src/utils/currency';

function show(code: string, amount = 829500, decimals = 2): string {
  const currency = CURRENCIES.find((c) => c.code === code);
  if (!currency) throw new Error(`${code} is not offered in Settings`);
  return formatCurrency(amount, { currency_symbol: currency.symbol, currency_decimal_places: decimals });
}

describe('currency catalogue', () => {
  it('offers every code the spec names, naira first', () => {
    expect(CURRENCIES.map((c) => c.code)).toEqual([
      'NGN', 'USD', 'GBP', 'EUR', 'AED', 'GHS', 'KES', 'ZAR', 'CAD',
    ]);
    expect(CURRENCIES[0].symbol).toBe('₦');
  });

  it('gives every entry a symbol, a name and two decimals', () => {
    for (const currency of CURRENCIES) {
      expect(currency.symbol.trim()).not.toBe('');
      expect(currency.name).toBeTruthy();
      expect(currency.decimal_places).toBe(2);
    }
  });
});

describe('formatCurrency across codes', () => {
  it('separates a letter-shaped code from the digits it precedes', () => {
    expect(show('AED')).toBe('AED 829,500.00');
    expect(show('KES')).toBe('KSh 829,500.00');
  });

  it('keeps a real sign or a single letter tight against the amount', () => {
    expect(show('NGN')).toBe('₦829,500.00');
    expect(show('USD')).toBe('$829,500.00');
    expect(show('GBP')).toBe('£829,500.00');
    expect(show('EUR')).toBe('€829,500.00');
    expect(show('ZAR')).toBe('R829,500.00');
  });

  it('does not gap a multi-character symbol that carries a non-letter', () => {
    expect(show('GHS')).toBe('GH₵829,500.00');
    expect(show('CAD')).toBe('C$829,500.00');
  });

  it('leaves the naira default and the legacy hand-typed stand-in alone', () => {
    expect(formatCurrency(15000)).toBe('₦15,000.00');
    expect(formatCurrency(15000, { currency_symbol: '' })).toBe('₦15,000.00');
    expect(formatCurrency(15000, { currency_symbol: 'N' })).toBe('₦15,000.00');
    expect(currencySymbol(' N ')).toBe('₦');
    expect(currencySymbol(null)).toBe('₦');
  });

  it('honours the tenant decimal setting for any code', () => {
    expect(show('AED', 829500, 0)).toBe('AED 829,500');
    expect(formatCurrency(1234.5, { currency_symbol: 'KSh', currency_decimal_places: 0 })).toBe('KSh 1,235');
  });

  it('is driven by the stored symbol, so a code the list later drops still prints', () => {
    expect(formatCurrency(1234.5, { currency_symbol: 'Rp' })).toBe('Rp 1,234.50');
  });

  it('formats negatives and never a signed zero', () => {
    expect(show('CAD', -1500)).toBe('-C$1,500.00');
    expect(formatCurrency(-0.001, { currency_symbol: 'AED' })).toBe('AED 0.00');
    expect(formatCurrency(Number.NaN)).toBe('₦0.00');
  });
});
