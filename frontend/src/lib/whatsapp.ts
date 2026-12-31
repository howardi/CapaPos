import type {
  CreditAccount,
  PhoneContext,
  RepairTicket,
  Sale,
  StoreSettings,
  WarrantyClaim,
  WarrantyClaimStatus,
} from './types';
import { WARRANTY_CLAIM_STATUS_LABEL } from './types';
import { formatCurrency } from '../utils/currency';
import { collapseRepeatedBrand } from './deviceName';
import { dispatchFeePayer, dispatchSplit } from './deliveryPod';
import { money, round2, sumMoney } from './money';
import { verifyUrl } from './portal';

/**
 * Currencies that belong to exactly one country can supply a dial code when the store
 * has not set one; multi-country currencies (EUR, CHF…) are left out so we never guess.
 */
const CURRENCY_DIAL_CODES: Record<string, string> = {
  NGN: '234',
  GHS: '233',
  KES: '254',
  ZAR: '27',
  GBP: '44',
  USD: '1',
  CAD: '1',
};

export function dialCodeForCurrency(code?: string): string {
  return CURRENCY_DIAL_CODES[(code ?? '').toUpperCase()] ?? '';
}

export function resolveDialCode(ctx?: PhoneContext): string {
  const explicit = (ctx?.dial_code ?? '').replace(/\D/g, '');
  return explicit || dialCodeForCurrency(ctx?.currency_code);
}

/**
 * Digits only, in the international form wa.me expects. A leading `+` means the number is
 * already country-coded and is trusted as typed; a bare national number gets the store's dial
 * code added only when we can resolve one, otherwise it is left untouched.
 */
export function toWhatsAppNumber(phone: string, ctx?: PhoneContext): string {
  const trimmed = (phone ?? '').trim();
  const digits = trimmed.replace(/\D/g, '');
  if (!digits) return '';
  if (trimmed.startsWith('+')) return digits;
  if (digits.startsWith('00')) return digits.slice(2);
  const dial = resolveDialCode(ctx);
  if (!dial) return digits;
  if (digits.startsWith('0')) return dial + digits.slice(1);
  if (digits.startsWith(dial)) return digits;
  return dial + digits;
}

export function whatsappLink(phone: string, text: string, ctx?: PhoneContext): string {
  return `https://wa.me/${toWhatsAppNumber(phone, ctx)}?text=${encodeURIComponent(text)}`;
}

export function phonePlaceholder(ctx?: PhoneContext): string {
  const dial = resolveDialCode(ctx);
  return dial ? `+${dial} followed by the local number` : '+country code followed by the local number';
}

function formatDate(iso: string): string {
  // A bare date key is read at local noon so a negative UTC offset cannot show the day before.
  const d = new Date(/^\d{4}-\d{2}-\d{2}$/.test(iso) ? `${iso}T12:00:00` : iso);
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
      `${item.qty}x ${collapseRepeatedBrand(item.name)}${serial} — ${formatCurrency(item.unit_price * item.qty, settings)}`,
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
  const signedName = (sale.customer_signed_name ?? '').trim();
  if (sale.customer_signature || signedName) {
    // A WhatsApp message carries text only, so the drawn mark cannot travel here — what the buyer
    // needs to see is that the goods were accepted, and by whom.
    lines.push('');
    lines.push(
      `Signed by: ${signedName || sale.customer_name || 'customer'}${
        sale.customer_signed_at ? ` on ${formatDate(sale.customer_signed_at)}` : ''
      }`,
    );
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

export interface DailyDigestData {
  date: string;
  revenue: number;
  transactions: number;
  itemsSold: number;
  grossProfit: number;
  repairCollected: number;
  expenses: number;
  netProfit: number;
  cashIn: number;
  cashOut: number;
  drawerVariance: number;
  newCreditTaken: number;
  overdueCount: number;
  overdueTotal: number;
  vendorsOweUs: number;
  weOweVendors: number;
  pickupsWaiting: number;
  lowStockCount: number;
  openDrawers: number;
}

export function buildDailyDigestMessage(args: {
  settings: Pick<StoreSettings, 'store_name' | 'phone' | 'currency_symbol' | 'currency_decimal_places'>;
  data: DailyDigestData;
}): string {
  const { settings, data } = args;
  const money = (value: number) => formatCurrency(value, settings);
  const lines: string[] = [];
  lines.push(`*${settings.store_name} — Daily Digest*`);
  lines.push(formatDate(data.date));
  lines.push('');
  lines.push(`Sales: ${money(data.revenue)} from ${data.transactions} receipt${data.transactions === 1 ? '' : 's'} (${data.itemsSold} items)`);
  lines.push(`Gross profit: ${money(data.grossProfit)}`);
  if (data.repairCollected > 0) lines.push(`Repairs collected: ${money(data.repairCollected)}`);
  if (data.expenses > 0) lines.push(`Expenses: ${money(data.expenses)}`);
  lines.push(`*Net profit: ${money(data.netProfit)}*`);
  lines.push('');
  lines.push(`Cash in: ${money(data.cashIn)} · Cash out: ${money(data.cashOut)}`);
  if (data.drawerVariance !== 0) {
    lines.push(
      `Drawer variance: ${data.drawerVariance > 0 ? 'over' : 'short'} ${money(Math.abs(data.drawerVariance))}`,
    );
  }
  if (data.openDrawers > 0) lines.push(`⚠ ${data.openDrawers} drawer(s) still unclosed`);
  lines.push('');
  lines.push('*Follow-ups*');
  lines.push(`Overdue credits: ${data.overdueCount} account(s) owing ${money(data.overdueTotal)}`);
  if (data.newCreditTaken > 0) lines.push(`New credit today: ${money(data.newCreditTaken)}`);
  lines.push(`Vendors owing us: ${money(data.vendorsOweUs)} · We owe vendors: ${money(data.weOweVendors)}`);
  if (data.pickupsWaiting > 0) lines.push(`Repairs awaiting pickup: ${data.pickupsWaiting}`);
  if (data.lowStockCount > 0) lines.push(`Low/out of stock items: ${data.lowStockCount}`);
  if (settings.phone) {
    lines.push('');
    lines.push(`Contact: ${settings.phone}`);
  }
  return lines.join('\n');
}

export function buildVendorReminderMessage(args: {
  settings: Pick<StoreSettings, 'store_name' | 'currency_symbol' | 'currency_decimal_places'>;
  vendorName: string;
  amount: number;
  dueDate?: string;
}): string {
  const { settings, vendorName, amount, dueDate } = args;
  const lines: string[] = [];
  lines.push(`Hello ${vendorName},`);
  lines.push(
    `This is ${settings.store_name} following up on the outstanding balance of ${formatCurrency(amount, settings)} on our account.`,
  );
  if (dueDate) lines.push(`Agreed date: ${formatDate(dueDate)}`);
  lines.push('Kindly settle at your earliest convenience. Thank you.');
  lines.push(`— ${settings.store_name}`);
  return lines.join('\n');
}

export function buildPickupReminderMessage(args: {
  settings: Pick<StoreSettings, 'store_name' | 'phone' | 'currency_symbol' | 'currency_decimal_places'>;
  ticket: RepairTicket;
}): string {
  const { settings, ticket } = args;
  const lines: string[] = [];
  lines.push(`Hello ${ticket.customer_name},`);
  lines.push(
    `Your ${ticket.model} (Ticket #${ticket.ticket_number}) has been ready for pickup at ${settings.store_name} for a while.`,
  );
  if (ticket.balance_due > 0) lines.push(`Balance due on collection: ${formatCurrency(ticket.balance_due, settings)}.`);
  lines.push('Please come collect it, or reply to arrange a delivery.');
  if (settings.phone) lines.push(`Contact: ${settings.phone}`);
  return lines.join('\n');
}

const WARRANTY_CLAIM_NEXT_STEP: Record<WarrantyClaimStatus, (store: string) => string> = {
  pending_inspection: () => 'Our technician will assess it and update you.',
  sent_to_supplier: () => 'We have forwarded the device to the supplier for assessment.',
  replaced: (store) => `A replacement unit is ready at ${store} for collection.`,
  repaired: (store) => `It is ready for collection at ${store}.`,
  rejected: () => 'The assessment did not find a covered fault — contact us for the details.',
  closed: () => 'The claim is closed. Reply here if you still need anything.',
};

export function buildWarrantyStatusMessage(args: {
  settings: Pick<StoreSettings, 'store_name' | 'phone'>;
  claim: WarrantyClaim;
}): string {
  const { settings, claim } = args;
  const customer = claim.customer_name?.trim();
  const noun = claim.claim_type === 'supplier_rma' ? 'supplier RMA' : 'warranty claim';
  const lines: string[] = [];
  lines.push(`Hello${customer ? ` ${customer}` : ''},`);
  lines.push(
    `Your ${noun} ${claim.claim_number} for the ${claim.product_name} (IMEI/SN ${claim.imei_or_serial}) is now: *${WARRANTY_CLAIM_STATUS_LABEL[claim.status]}*.`,
  );
  lines.push(WARRANTY_CLAIM_NEXT_STEP[claim.status](settings.store_name));
  if (claim.status === 'sent_to_supplier') {
    if (claim.supplier_name) lines.push(`Assessment is with ${claim.supplier_name}.`);
    if (claim.expected_return_date) lines.push(`Expected back by ${formatDate(claim.expected_return_date)}.`);
  }
  const notes = claim.resolution_notes?.split('\n').filter(Boolean) ?? [];
  if (notes.length) lines.push(`Note: ${notes[notes.length - 1]}`);
  if (settings.phone) lines.push(`Contact: ${settings.phone}`);
  lines.push(`— ${settings.store_name}`);
  return lines.join('\n');
}

export interface RiderDispatchArgs {
  settings: Pick<StoreSettings, 'store_name' | 'phone' | 'currency_symbol' | 'currency_decimal_places'>;
  sale: Sale;
  /** Resolved from the customer profile — the sale itself only carries the buyer's name. */
  customerPhone?: string;
}

/**
 * This note is read by the rider at the gate, not the customer, so it answers the three things that
 * decide whether a parcel comes back correct: where to go, who to call, and exactly what cash to return.
 * The cash comes from `dispatchSplit` — the fee is the rider's pay, the items balance is the till's — and
 * `dispatchFeePayer` says who settles that pay: the buyer handing it over at the gate, or the store after.
 */
export function buildRiderDispatchMessage(args: RiderDispatchArgs): string {
  const { settings, sale, customerPhone } = args;
  const lines: string[] = [];
  lines.push(`*${settings.store_name} — Dispatch*`);
  if (sale.rider_name) lines.push(`Rider: ${sale.rider_name}`);
  lines.push(`Receipt: ${sale.receipt_no}`);
  lines.push(`Customer: ${sale.customer_name || 'Walk-in'}${customerPhone ? ` — ${customerPhone}` : ''}`);
  lines.push(`Deliver to: ${sale.delivery_address || 'not recorded — call the store before riding'}`);
  lines.push('');
  lines.push('*Items*');
  for (const item of sale.items) {
    lines.push(`${item.qty}x ${collapseRepeatedBrand(item.name)}${item.type === 'serialized' ? ` | ${item.serial_or_sku}` : ''}`);
  }
  lines.push('');
  if (sale.status === 'returned') {
    lines.push('This receipt was returned — do not deliver.');
  } else {
    const { riderFee, itemsDue } = dispatchSplit(sale);
    const payer = dispatchFeePayer(sale);
    const feeTail =
      payer === 'store_prepaid'
        ? ' — paid by store.'
        : payer === 'customer_on_delivery'
          ? ' — collect from customer.'
          : '';
    if (riderFee > 0) lines.push(`*Delivery fee (rider pay): ${formatCurrency(riderFee, settings)}*${feeTail}`);
    // A fee the buyer hands over at the gate is money this rider never brings back, so every "nothing to
    // collect" line below has to name items — otherwise it reads as an instruction to collect nothing.
    const collectingFee = payer === 'customer_on_delivery' && riderFee > 0;
    if (sale.pod_settled) {
      lines.push(
        `POD money: already settled at the counter — nothing to collect${collectingFee ? ' for items' : ''}.`,
      );
    } else if (sale.payment_on_delivery && itemsDue > 0) {
      lines.push(`*Collect for items (POD): ${formatCurrency(itemsDue, settings)}*`);
      lines.push('Return the cash to the store the same day.');
    } else if (collectingFee) {
      lines.push('Items payment: PAID — Do not collect for items.');
    } else {
      lines.push('Payment: PAID — Do not collect.');
    }
  }
  if (settings.phone) lines.push(`Store: ${settings.phone}`);
  return lines.join('\n');
}

export interface CustomerDispatchArgs {
  settings: Pick<
    StoreSettings,
    | 'store_name'
    | 'branch_id'
    | 'phone'
    | 'currency_symbol'
    | 'currency_decimal_places'
    | 'currency_code'
    | 'dial_code'
  >;
  sale: Sale;
  /** Passed in rather than read from `window` so the builders stay testable and print a deployed URL. */
  origin: string;
  /**
   * A signing token the store minted for this receipt. Carried onto the receipt link so one message
   * does both jobs — read the receipt and sign it — instead of sending a buyer to two addresses.
   */
  signingToken?: string;
}

/**
 * The buyer's copy of the dispatch: who is riding, where the parcel is going, what has been paid for
 * and the link to their own receipt. Cost prices, margins and internal ids stay on the till — a
 * customer note is forwarded, screenshotted and read by people who never worked here.
 */
export function buildCustomerDispatchMessage(args: CustomerDispatchArgs): string {
  const { settings, sale, origin } = args;
  const bold = (line: string) => `*${line}*`;
  const lines: string[] = [];
  lines.push(bold(`${settings.store_name} — Delivery Update`));
  if (settings.branch_id) lines.push(`Branch: ${settings.branch_id}`);
  const name = (sale.customer_name ?? '').trim();
  lines.push(
    sale.status === 'returned'
      ? `Hi${name ? ` ${name}` : ''}, this order was returned and is not being delivered.`
      : `Hi${name ? ` ${name}` : ''}, your order is on the way.`,
  );
  lines.push('');
  lines.push(`Receipt: ${sale.receipt_no}`);
  lines.push(`Date: ${formatDate(sale.created_at)}`);
  lines.push('');
  lines.push(bold('Items'));
  for (const item of sale.items) {
    lines.push(`${item.qty}x ${collapseRepeatedBrand(item.name)}`);
  }
  lines.push('');
  const { riderFee, itemsDue } = dispatchSplit(sale);
  const goodsBill = round2(Math.max(0, money(sale.subtotal) - money(sale.discount_amount)));
  const owed = sale.pod_settled || sale.status === 'returned' ? 0 : itemsDue;
  lines.push(bold('Payment'));
  lines.push(`Items: ${formatCurrency(goodsBill, settings)}`);
  lines.push(`Items Paid: ${formatCurrency(round2(goodsBill - owed), settings)}`);
  if (owed > 0) lines.push(`Balance due on delivery: ${formatCurrency(owed, settings)}`);
  if (riderFee > 0) {
    const payer = dispatchFeePayer(sale);
    const feeNote =
      payer === 'store_prepaid'
        ? ' (Paid in store)'
        : payer === 'customer_on_delivery'
          ? ' (pay directly to the rider on delivery)'
          : '';
    lines.push(`Rider fee: ${formatCurrency(riderFee, settings)}${feeNote}`);
  }
  const paid = sumMoney((sale.payments ?? []).map((payment) => payment.amount));
  if (paid > 0) lines.push(`Total Paid: ${formatCurrency(paid, settings)}`);
  if (sale.status !== 'returned') {
    lines.push('');
    lines.push(bold('Rider'));
    const rider = (sale.rider_name ?? '').trim();
    const riderPhone = toWhatsAppNumber(sale.rider_phone ?? '', settings);
    lines.push(`Name: ${rider || 'not assigned yet'}${riderPhone ? ` — tel:${riderPhone}` : ''}`);
    lines.push(`Deliver to: ${sale.delivery_address || 'call the store to confirm the address'}`);
  }
  lines.push('');
  lines.push(`Your digital receipt: ${verifyUrl(sale.receipt_no, origin, args.signingToken)}`);
  if (settings.phone) lines.push(`Questions? Call ${settings.phone}`);
  lines.push(`— ${settings.store_name}`);
  return lines.join('\n');
}

export interface CustomerDispatchEmail {
  subject: string;
  body: string;
}

/**
 * WhatsApp bolding is a pair of asterisks and an email client does not know that, so the mail body is
 * the same note with the markers taken out rather than a second copy of the text that can drift.
 */
export function buildCustomerDispatchEmail(args: CustomerDispatchArgs): CustomerDispatchEmail {
  const { settings, sale } = args;
  return {
    subject: `Your ${settings.store_name} delivery — ${sale.receipt_no}`,
    body: buildCustomerDispatchMessage(args).replace(/\*/g, ''),
  };
}

/**
 * No mail backend is wired into this app, so "send email" hands the draft to whatever client the
 * laptop already has. Everything is percent-encoded because a body full of newlines and ₦ signs
 * breaks a mailto URL the moment one character is left raw.
 */
export function mailtoLink(email: string, subject: string, body: string): string {
  return `mailto:${encodeURIComponent(email.trim())}?subject=${encodeURIComponent(subject)}&body=${encodeURIComponent(body)}`;
}

export interface SigningLinkArgs {
  storeName: string;
  customerName?: string;
  receiptNo: string;
  url: string;
}

/**
 * The whole message is one sentence and a link, because it lands in a stranger's WhatsApp on a phone
 * that has never seen this shop. Anything longer reads as a scam and does not get opened.
 */
export function buildSigningLinkMessage(args: SigningLinkArgs): string {
  const customer = (args.customerName ?? '').trim();
  return `Hi${customer ? ` ${customer}` : ''}, please review and sign your receipt #${args.receiptNo} from ${
    args.storeName
  }: ${args.url}`;
}
