import type { CreditAccount, Sale, StoreSettings } from './types';

export function normalizeNigerianPhone(phone: string): string {
  const digits = phone.replace(/\D/g, '');
  if (digits.startsWith('234')) return digits;
  if (digits.startsWith('0')) return `234${digits.slice(1)}`;
  return digits;
}

export function whatsappLink(phone: string, text: string): string {
  return `https://wa.me/${normalizeNigerianPhone(phone)}?text=${encodeURIComponent(text)}`;
}

function formatDate(iso: string): string {
  const d = new Date(iso);
  if (Number.isNaN(d.getTime())) return iso;
  return d.toLocaleDateString('en-GB', { day: '2-digit', month: 'short', year: 'numeric' });
}

function formatMoney(value: number, symbol: string): string {
  return `${symbol}${value.toLocaleString('en-NG', { minimumFractionDigits: 2, maximumFractionDigits: 2 })}`;
}

export interface SaleMessageArgs {
  settings: Pick<StoreSettings, 'store_name' | 'phone' | 'currency_symbol' | 'receipt_footer'>;
  sale: Sale;
  credit?: CreditAccount;
}

export function buildSaleWhatsAppMessage(args: SaleMessageArgs): string {
  const { settings, sale, credit } = args;
  const symbol = settings.currency_symbol || '₦';
  const lines: string[] = [];
  lines.push(`*${settings.store_name}*`);
  lines.push(`Receipt: ${sale.receipt_no}`);
  lines.push(`Date: ${formatDate(sale.created_at)}`);
  if (sale.customer_name) lines.push(`Customer: ${sale.customer_name}`);
  lines.push('');
  lines.push('*Items*');
  for (const item of sale.items) {
    const serial = item.type === 'serialized' ? ` | ${item.serial_or_sku}` : ` | SKU: ${item.serial_or_sku}`;
    lines.push(
      `${item.qty}x ${item.name}${serial} — ${formatMoney(item.unit_price * item.qty, symbol)}`,
    );
    if (item.warranty_months && item.warranty_months > 0) {
      const expiry = new Date(sale.created_at);
      expiry.setMonth(expiry.getMonth() + item.warranty_months);
      lines.push(`  Warranty until: ${formatDate(expiry.toISOString())}`);
    }
  }
  lines.push('');
  if (sale.discount_amount > 0) {
    lines.push(`Subtotal: ${formatMoney(sale.subtotal, symbol)}`);
    lines.push(`Discount: -${formatMoney(sale.discount_amount, symbol)}`);
  }
  lines.push(`*Total: ${formatMoney(sale.total, symbol)}*`);
  const tradeIn = sale.payments.filter((p) => p.method === 'Trade-In Credit');
  const tradeInValue = tradeIn.reduce((sum, p) => sum + p.amount, 0);
  if (tradeInValue > 0) {
    lines.push(`Trade-in credit: -${formatMoney(tradeInValue, symbol)}`);
  }
  const cashPaid = sale.payments.filter((p) => p.method !== 'Trade-In Credit');
  if (cashPaid.length > 0) {
    lines.push(`Paid (${cashPaid.map((p) => p.method).join(', ')}): ${formatMoney(cashPaid.reduce((s, p) => s + p.amount, 0), symbol)}`);
  }
  if (credit && credit.remaining_balance > 0) {
    lines.push(`*Balance: ${formatMoney(credit.remaining_balance, symbol)}*`);
    lines.push(`Installment plan: ${credit.installment_plan}`);
    lines.push(`Due date: ${formatDate(credit.due_date)}`);
  }
  if (settings.receipt_footer) {
    lines.push('');
    lines.push(settings.receipt_footer);
  }
  if (settings.phone) lines.push(`Contact: ${settings.phone}`);
  return lines.join('\n');
}

export interface CreditStatementArgs {
  settings: Pick<StoreSettings, 'store_name' | 'phone' | 'currency_symbol' | 'receipt_footer'>;
  account: CreditAccount;
  sale?: Sale;
}

export function buildCreditStatementMessage(args: CreditStatementArgs): string {
  const { settings, account, sale } = args;
  const symbol = settings.currency_symbol || '₦';
  const lines: string[] = [];
  lines.push(`*${settings.store_name} — Installment Statement*`);
  lines.push(`Customer: ${account.customer_name}`);
  lines.push(`Phone: ${account.customer_phone}`);
  if (sale) lines.push(`Receipt: ${sale.receipt_no}`);
  lines.push(`Opened: ${formatDate(account.created_at)}`);
  lines.push('');
  lines.push(`Total: ${formatMoney(account.total_amount, symbol)}`);
  lines.push(`Paid upfront: ${formatMoney(account.down_payment_amount, symbol)}`);
  if (account.waived_amount > 0) lines.push(`Waived: ${formatMoney(account.waived_amount, symbol)}`);
  lines.push(`*Balance: ${formatMoney(account.remaining_balance, symbol)}*`);
  lines.push(`Plan: ${account.installment_plan}`);
  lines.push(`Due date: ${formatDate(account.due_date)}`);
  if (account.remaining_balance <= 0) lines.push('Status: PAID OFF — thank you!');
  if (settings.receipt_footer) {
    lines.push('');
    lines.push(settings.receipt_footer);
  }
  if (settings.phone) lines.push(`Contact: ${settings.phone}`);
  return lines.join('\n');
}

export function buildCreditReminderMessage(args: CreditStatementArgs): string {
  const { settings, account, sale } = args;
  const symbol = settings.currency_symbol || '₦';
  const lines: string[] = [];
  lines.push(`Dear ${account.customer_name},`);
  lines.push('');
  lines.push(
    `This is a reminder from *${settings.store_name}* regarding your installment${sale ? ` (receipt ${sale.receipt_no})` : ''}.`,
  );
  lines.push(`Outstanding balance: ${formatMoney(account.remaining_balance, symbol)}`);
  lines.push(`Due date: ${formatDate(account.due_date)}`);
  lines.push('');
  lines.push('Please make your payment at your earliest convenience. Thank you!');
  if (settings.phone) lines.push(`Contact: ${settings.phone}`);
  return lines.join('\n');
}
