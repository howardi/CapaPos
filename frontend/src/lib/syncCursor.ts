/**
 * `meta.last_synced_at` is the delta-pull watermark: the server sends what it stamped after that
 * instant, and an empty value is not a missing one — it is the request for the tenant's whole
 * history, which is the only correct opening move for a device that has never pulled.
 */

/** What the next pull should send as `since`. Nothing recorded yet means ask for everything. */
export function pullSince(stored: string | null | undefined): string {
  return stored ?? '';
}

/**
 * What signing in leaves as the watermark. A login response carries a server instant, and stamping it
 * here was the bug: the first pull then asked only for records newer than the login itself, so a fresh
 * till skipped every sale and product the store already had — permanently, because the cursor moved
 * past all of them. A login earns no watermark; only a pull that actually ran does. A device holding
 * nothing is sent back to the full pull so its history arrives.
 */
export function loginCursor(existing: string | null | undefined, localIsEmpty: boolean): string {
  if (localIsEmpty) return '';
  return existing ?? '';
}
