/**
 * The in-progress sale a locked till must not lose.
 *
 * Only `/pos` knows the cart's shape, but a lock can start anywhere in the shell — the idle timer,
 * the sidebar button, the mobile drawer — so the page hands the auth layer a capturer and whatever
 * triggers the lock calls it before the route changes.
 */

// Old product name kept on purpose: renaming it discards a till's saved half-built cart.
export const CART_SNAPSHOT_KEY = 'capapos_pos_cart';

let capturer: (() => void) | null = null;

/** Registers the mounted POS page's writer; pass `null` when it unmounts. */
export function setPosCartCapturer(next: (() => void) | null): void {
  capturer = next;
}

/** Freezes the live cart. A no-op on every other route, where there is no cart to freeze. */
export function capturePosCart(): void {
  capturer?.();
}
