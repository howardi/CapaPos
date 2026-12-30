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
export function verifyUrl(receiptNo: string, origin: string): string {
  return `${publicPortalOrigin(origin)}/#/verify/${encodeURIComponent(receiptNo)}`;
}
