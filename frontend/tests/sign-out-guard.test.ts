import { describe, expect, it } from 'vitest';
import { mayWipeDeviceCache, wipeLossWarning } from '../src/lib/signOutGuard';

describe('sign-out device wipe guard', () => {
  it('keeps the wipe away from a cashier and open to the roles that own the store data', () => {
    expect(mayWipeDeviceCache('cashier')).toBe(false);
    expect(mayWipeDeviceCache('store_manager')).toBe(true);
    expect(mayWipeDeviceCache('owner_admin')).toBe(true);
  });

  it('refuses when no role has arrived yet, because an unanswered session is not permission', () => {
    expect(mayWipeDeviceCache(undefined)).toBe(false);
    expect(mayWipeDeviceCache(null)).toBe(false);
  });

  it('names the exact number of queued records a wipe would throw away', () => {
    const seven = wipeLossWarning(7);
    expect(seven).not.toBeNull();
    expect(`${seven?.lead}${7}${seven?.rest}`).toBe(
      'Warning: 7 unsynced records have not been uploaded yet and will be permanently lost.',
    );
    const one = wipeLossWarning(1);
    expect(`${one?.lead}${1}${one?.rest}`).toContain('1 unsynced record ');
    expect(`${one?.lead}${1}${one?.rest}`).not.toContain('records');
  });

  it('stays silent when the outbox is empty, so nothing claims a loss that cannot happen', () => {
    expect(wipeLossWarning(0)).toBeNull();
    expect(wipeLossWarning(-1)).toBeNull();
  });
});
