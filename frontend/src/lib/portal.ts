/** Where a customer's phone is sent when it scans the QR printed at the foot of a receipt. */
const DEPLOYED_PORTAL = 'https://uchpos.vercel.app';

const LOOPBACK = /^(https?:)?\/\/(localhost|127\.0\.0\.1|0\.0\.0\.0|\[::1\])(:\d+)?$/i;

/**
 * A printed receipt leaves the shop, so the address inside its QR has to resolve on a phone in traffic.
 * A dev laptop and a file:// preview do not, and those are exactly the origins a cashier previews a
 * receipt from, so they fall back to the deployed portal. A store served from its own real domain keeps
 * that domain rather than being sent back to the shared one.
 */
export function publicPortalOrigin(origin: string): string {
  const base = (origin ?? '').trim().replace(/\/+$/, '');
  if (!base.startsWith('http') || LOOPBACK.test(base)) return DEPLOYED_PORTAL;
  return base;
}

/**
 * HashRouter, because that is how the app routes: `/#/verify/<code>` resolves from the bundle at any
 * path, so the link works without a server-side rewrite in front of the static host.
 */
export function verifyUrl(receiptNo: string, origin: string, signingToken?: string): string {
  const base = `${publicPortalOrigin(origin)}/#/verify/${encodeURIComponent(receiptNo)}`;
  const token = (signingToken ?? '').trim();
  return token ? `${base}?sign=${encodeURIComponent(token)}` : base;
}

/**
 * The one-use token out of the `/#/sign/<token>` address the server mints for a sale. Read rather
 * than assumed, because a link that changed shape should degrade to "no token" instead of sending the
 * buyer to a page that quietly dropped their ability to sign.
 */
export function signingTokenOf(link: string): string {
  const match = /#\/sign\/([^/?#]+)/.exec(link ?? '');
  return match ? match[1] : '';
}

/**
 * Quiet zone in modules, the white border ISO/IEC 18004 asks for around every symbol. qrcode.react draws
 * it *inside* the requested size rather than adding to it, and a code printed edge-to-edge on glossy
 * thermal stock is the classic reason a phone camera will not lock on.
 */
export const QR_QUIET_ZONE_MODULES = 4;

/**
 * QR edge length in CSS px, per paper size, shared by every document that prints a scannable code. Sized
 * from the payload above: a ~59-character verify URL is version 4 (33 modules), 41 across once the quiet
 * zone is counted, so even the smallest value here keeps more than 2.5 px per module — roughly 6 printer
 * dots on a 203dpi head, which is where thermal scanning becomes reliable.
 *
 * `invoice_a4` is the counter's own sheet, where the code shares a crowded footer with the bank block.
 * `duplicate_a4` is the buyer's copy, which is a smaller object beside the small print rather than the
 * focus of the page, so it is sized down and left just as scannable.
 */
export const PRINT_QR_SIZE_PX = {
  thermal_58mm: 112,
  thermal_80mm: 132,
  invoice_a4: 150,
  duplicate_a4: 104,
} as const;
