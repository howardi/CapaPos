import { afterEach, describe, expect, it, vi } from 'vitest';
import { CART_SNAPSHOT_KEY, capturePosCart, setPosCartCapturer } from '../src/lib/posSnapshot';

describe('capturePosCart', () => {
  afterEach(() => setPosCartCapturer(null));

  it('pins the storage key a till already has carts saved under', () => {
    expect(CART_SNAPSHOT_KEY).toBe('capapos_pos_cart');
  });

  it('is a no-op when no POS page is mounted, so locking elsewhere stores nothing', () => {
    expect(() => capturePosCart()).not.toThrow();
  });

  it('runs the capturer the mounted POS page registered', () => {
    const capture = vi.fn();
    setPosCartCapturer(capture);
    capturePosCart();
    expect(capture).toHaveBeenCalledTimes(1);
  });

  it('forgets the capturer once the page unmounts', () => {
    const capture = vi.fn();
    setPosCartCapturer(capture);
    setPosCartCapturer(null);
    capturePosCart();
    expect(capture).not.toHaveBeenCalled();
  });
});
