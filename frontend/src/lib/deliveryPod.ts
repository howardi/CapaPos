import { PRODUCT_IMAGE_BUDGET, SIGNATURE_MAX_BYTES } from './images';
import { amountDue, money, round2, sumMoney } from './money';
import type { DispatchFeePayer } from './types';

/**
 * The doorstep proof, in one place, because the same numbers are written twice more: once in the
 * inputs (which stop a rider typing past the ceiling) and once in `sync.py` (which is the only copy a
 * hostile till cannot edit). If a limit here is raised past the server's, the delivery is accepted at
 * the door and rejected on the next push, which is the worst possible time to discover it.
 */
export const POD_RECIPIENT_MAX_CHARS = 120;
export const POD_NOTE_MAX_CHARS = 300;
export const POD_STAFF_MAX_CHARS = 64;
export const POD_STAFF_NAME_MAX_CHARS = 120;
export const POD_SIGNATURE_MAX_CHARS = SIGNATURE_MAX_BYTES;
export const POD_PHOTO_MAX_CHARS = PRODUCT_IMAGE_BUDGET.maxBytes;

/** Raster only — an SVG is markup, and markup in an `<img src>` is a script the store's phones run. */
export const POD_IMAGE_PREFIXES = ['data:image/png', 'data:image/webp', 'data:image/jpeg'];

export interface PodDraft {
  recipient: string;
  signature: string;
  note: string;
  photo: string;
  by: string;
  byName: string;
}

const isRaster = (url: string) => POD_IMAGE_PREFIXES.some((prefix) => url.startsWith(prefix));

/** Empty string means the doorstep screen may hand this draft to the outbox. */
export function podDraftError(draft: PodDraft): string {
  if (!draft.recipient.trim()) return 'Type the name of whoever collected the parcel.';
  if (!draft.signature) return 'Ask the receiver to sign in the box.';
  if (!isRaster(draft.signature)) return 'The signature has to be a PNG, WebP or JPEG image.';
  if (draft.signature.length > POD_SIGNATURE_MAX_CHARS) return 'That signature is too detailed to store.';
  if (draft.photo && !isRaster(draft.photo)) return 'The drop-off photo has to be a PNG, WebP or JPEG image.';
  if (draft.photo && draft.photo.length > POD_PHOTO_MAX_CHARS) {
    return 'The drop-off photo is larger than this store may keep. Attach a smaller one.';
  }
  return '';
}

/** The six columns this writes on the sale, trimmed and cut to the same ceilings the server applies. */
export function podPatch(draft: PodDraft) {
  return {
    pod_recipient: draft.recipient.trim().slice(0, POD_RECIPIENT_MAX_CHARS),
    pod_signature: draft.signature,
    pod_note: draft.note.trim().slice(0, POD_NOTE_MAX_CHARS),
    pod_photo: draft.photo,
    pod_by: draft.by.slice(0, POD_STAFF_MAX_CHARS),
    pod_by_name: draft.byName.slice(0, POD_STAFF_NAME_MAX_CHARS),
  };
}

/* -------------------------------- dispatch money -------------------------------- */

/** Half a cent, in either direction — the tolerance this app already uses to compare money. */
const CENT = 0.004;

export interface PodBill {
  subtotal: number;
  discountAmount: number;
  /** Everything handed over already: counter tenders and trade-in credit alike. */
  paid: number;
  /** What the cashier keyed in the Collect box. An override is taken exactly as typed. */
  override?: number;
}

/**
 * The cash a rider carries back to the till, which is the unpaid price of the goods and nothing else.
 * The dispatch fee is the rider's own pay and lives in `dispatch_fee`, so it never rides in here —
 * a figure that mixed the two made the bike boy account for money he was keeping.
 */
export function podAmountDue(bill: PodBill): number {
  if (bill.override != null) return round2(Math.max(0, money(bill.override)));
  const goods = round2(Math.max(0, money(bill.subtotal) - money(bill.discountAmount)));
  return amountDue(goods, bill.paid);
}

/** The stored columns `dispatchSplit` reads. A `Sale` satisfies it; a test fixture need not. */
export interface PodSplitSale {
  subtotal?: number;
  discount_amount?: number;
  pod_amount_due?: number;
  dispatch_fee?: number;
  payments?: { amount?: number }[];
}

/**
 * Reads the collection back off a saved sale. Receipts rung up before the items-only rule carry the fee
 * inside `pod_amount_due`, and nothing marks them, so they are recognised instead: the stored figure is
 * legacy only when it matches what the old fallback would have written and differs from the items
 * balance. Anything else — a new sale, or a hand-keyed amount — is already items money, and subtracting
 * the fee from that would shrink the store's own balance.
 */
export function dispatchSplit(sale: PodSplitSale): { riderFee: number; itemsDue: number } {
  const fee = round2(Math.max(0, money(sale.dispatch_fee)));
  const stored = round2(Math.max(0, money(sale.pod_amount_due)));
  const goods = round2(Math.max(0, money(sale.subtotal) - money(sale.discount_amount)));
  const paid = sumMoney((sale.payments ?? []).map((payment) => payment?.amount));
  const itemsDue = amountDue(goods, paid);
  const legacy =
    fee > 0 &&
    Math.abs(stored - itemsDue) > CENT &&
    Math.abs(stored - amountDue(round2(goods + fee), paid)) <= CENT;
  return legacy
    ? { riderFee: round2(Math.max(0, stored - itemsDue)), itemsDue }
    : { riderFee: fee, itemsDue: stored };
}

/**
 * Who settles the rider's fee, or null on a receipt rung up before the toggle existed. The stored value is
 * matched against the two names rather than handed through, because a sale document is whatever the
 * pushing client wrote and this string is about to be printed into a customer's WhatsApp note.
 */
export function dispatchFeePayer(sale: { dispatch_fee_payer?: unknown }): DispatchFeePayer | null {
  const payer = sale.dispatch_fee_payer;
  return payer === 'customer_on_delivery' || payer === 'store_prepaid' ? payer : null;
}

/** True while the rider still owes the till for this parcel — his own fee does not count as owed. */
export function holdsMoney(sale: {
  payment_on_delivery?: boolean;
  pod_settled?: boolean;
} & PodSplitSale): boolean {
  return Boolean(sale.payment_on_delivery) && !sale.pod_settled && dispatchSplit(sale).itemsDue > 0;
}
