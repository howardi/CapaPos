export interface CurrencyContext {
  currency_symbol?: string;
  currency_decimal_places?: number;
}

export function formatCurrency(amount: number, currency?: CurrencyContext): string {
  const symbol = currency?.currency_symbol || '₦';
  const decimals = Math.min(Math.max(Math.trunc(currency?.currency_decimal_places ?? 2), 0), 8);
  const value = Number.isFinite(amount) ? amount : 0;
  const formatted = Math.abs(value).toLocaleString(undefined, {
    minimumFractionDigits: decimals,
    maximumFractionDigits: decimals,
  });
  // Sign is decided after the display rounding, so a sub-kobo balance never prints as "-₦0.00".
  const factor = 10 ** decimals;
  const negative = Math.round(Math.abs(value) * factor) / factor > 0 && value < 0;
  return `${negative ? '-' : ''}${symbol}${formatted}`;
}