export interface CurrencyContext {
  currency_symbol?: string;
  currency_decimal_places?: number;
}

export function formatCurrency(amount: number, currency?: CurrencyContext): string {
  const symbol = currency?.currency_symbol || '₦';
  const decimals = currency?.currency_decimal_places ?? 2;
  const formatted = Math.abs(amount).toLocaleString(undefined, {
    minimumFractionDigits: decimals,
    maximumFractionDigits: decimals,
  });
  return `${amount < 0 ? '-' : ''}${symbol}${formatted}`;
}