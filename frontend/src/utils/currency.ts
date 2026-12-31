export interface CurrencyContext {
  currency_symbol?: string;
  currency_decimal_places?: number;
}

/**
 * A bare `N` is not a different currency here — it is the naira sign reduced to its ASCII stand-in, which
 * is what a hand-typed custom symbol in Settings produces and what a print driver with no U+20A6 in the
 * face it chose prints instead. One rule, applied at the only place money becomes text, so the payment
 * line cannot disagree with the total.
 */
export function currencySymbol(symbol?: string | null): string {
  const text = (symbol ?? '').trim();
  return !text || /^n$/i.test(text) ? '₦' : text;
}

export function formatCurrency(amount: number, currency?: CurrencyContext): string {
  const symbol = currencySymbol(currency?.currency_symbol);
  const decimals = Math.min(Math.max(Math.trunc(currency?.currency_decimal_places ?? 2), 0), 8);
  const value = Number.isFinite(amount) ? amount : 0;
  const formatted = Math.abs(value).toLocaleString(undefined, {
    minimumFractionDigits: decimals,
    maximumFractionDigits: decimals,
  });
  // Sign is decided after the display rounding, so a sub-kobo balance never prints as "-₦0.00".
  const factor = 10 ** decimals;
  const negative = Math.round(Math.abs(value) * factor) / factor > 0 && value < 0;
  // A code like AED or KSh is a word, not a glyph, and butts straight into the first digit without a
  // gap — "AED829,500" reads as a typo. A single letter (the rand) and any real sign stay tight.
  const gap = /^[A-Za-z]{2,}$/.test(symbol) ? ' ' : '';
  return `${negative ? '-' : ''}${symbol}${gap}${formatted}`;
}