import type { CreditAccount, RepairTicket, Sale, StoreSettings } from './types';
import { formatCurrency } from '../utils/currency';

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

export interface SaleMessageArgs {
  settings: Pick<StoreSettings, 'store_name' | 'phone' | 'currency_symbol' | 'currency_decimal_places' | 'receipt_footer'>;
  sale: Sale;
  credit?: CreditAccount;
}

export function buildSaleWhatsAppMessage(args: SaleMessageArgs): string {
  const { settings, sale, credit } = args;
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
      `${item.qty}x ${item.name}${serial} — ${formatCurrency(item.unit_price * item.qty, settings)}`,
    );
    if (item.warranty_months && item.warranty_months > 0) {
      const expiry = new Date(sale.created_at);
      expiry.setMonth(expiry.getMonth() + item.warranty_months);
      lines.push(`  Warranty until: ${formatDate(expiry.toISOString())}`);
    }
  }
  lines.push('');
  if (sale.discount_amount > 0) {
    lines.push(`Subtotal: ${formatCurrency(sale.subtotal, settings)}`);
    lines.push(`Discount: -${formatCurrency(sale.discount_amount, settings)}`);
  }
  lines.push(`*Total: ${formatCurrency(sale.total, settings)}*`);
  const tradeIn = sale.payments.filter((p) => p.method === 'Trade-In Credit');
  const tradeInValue = tradeIn.reduce((sum, p) => sum + p.amount, 0);
  if (tradeInValue > 0) {
    lines.push(`Trade-in credit: -${formatCurrency(tradeInValue, settings)}`);
  }
  const cashPaid = sale.payments.filter((p) => p.method !== 'Trade-In Credit');
  if (cashPaid.length > 0) {
    lines.push(`Paid (${cashPaid.map((p) => p.method).join(', ')}): ${formatCurrency(cashPaid.reduce((s, p) => s + p.amount, 0), settings)}`);
  }
  if (credit && credit.remaining_balance > 0) {
    lines.push(`*Balance: ${formatCurrency(credit.remaining_balance, settings)}*`);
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
  settings: Pick<StoreSettings, 'store_name' | 'phone' | 'currency_symbol' | 'currency_decimal_places' | 'receipt_footer'>;
  account: CreditAccount;
  sale?: Sale;
}

export function buildCreditStatementMessage(args: CreditStatementArgs): string {
  const { settings, account, sale } = args;
    const lines: string[] = [];
  lines.push(`*${settings.store_name} — Installment Statement*`);
  lines.push(`Customer: ${account.customer_name}`);
  lines.push(`Phone: ${account.customer_phone}`);
  if (sale) lines.push(`Receipt: ${sale.receipt_no}`);
  lines.push(`Opened: ${formatDate(account.created_at)}`);
  lines.push('');
  lines.push(`Total: ${formatCurrency(account.total_amount, settings)}`);
  lines.push(`Paid upfront: ${formatCurrency(account.down_payment_amount, settings)}`);
  if (account.waived_amount > 0) lines.push(`Waived: ${formatCurrency(account.waived_amount, settings)}`);
  lines.push(`*Balance: ${formatCurrency(account.remaining_balance, settings)}*`);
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
    const lines: string[] = [];
  lines.push(`Dear ${account.customer_name},`);
  lines.push('');
  lines.push(
    `This is a reminder from *${settings.store_name}* regarding your installment${sale ? ` (receipt ${sale.receipt_no})` : ''}.`,
  );
  lines.push(`Outstanding balance: ${formatCurrency(account.remaining_balance, settings)}`);
  lines.push(`Due date: ${formatDate(account.due_date)}`);
  lines.push('');
  lines.push('Please make your payment at your earliest convenience. Thank you!');
  if (settings.phone) lines.push(`Contact: ${settings.phone}`);
  return lines.join('\n');
}

export interface RepairMessageArgs {
  settings: Pick<StoreSettings, 'store_name' | 'phone' | 'currency_symbol' | 'currency_decimal_places'>;
  ticket: RepairTicket;
}

const REPAIR_STATUS_LINE: Record<RepairTicket['status'], string> = {
  received: 'has been received and is now in our repair queue',
  diagnosing: 'is being diagnosed by our technician',
  waiting_parts: 'is waiting for spare parts',
  in_repair: 'is currently being repaired',
  ready: 'is ready for pickup',
  picked_up: 'has been picked up — thank you for your business',
  cancelled: 'repair has been cancelled — please contact us for details',
};

export function buildRepairStatusMessage(args: RepairMessageArgs): string {
  const { settings, ticket } = args;
  const lines: string[] = [];
  lines.push(`Hello ${ticket.customer_name},`);
  lines.push(
    `Your ${ticket.model} (Ticket #${ticket.ticket_number}) ${REPAIR_STATUS_LINE[ticket.status]} at ${settings.store_name}.`,
  );
  if (ticket.status === 'ready' && ticket.balance_due > 0) {
    lines.push(`Balance due: ${formatCurrency(ticket.balance_due, settings)}.`);
  }
  lines.push(`— ${settings.store_name}`);
  return lines.join('\n');
}
