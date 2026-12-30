/**
 * The two flags an owner's action sets on a staff row, as they travel to the till in the login
 * payload, the sync pull and the local cache.
 */
export interface RosterFlags {
  active?: boolean;
  deleted?: boolean;
}

/**
 * Whether a staff row still belongs on this terminal's unlock roster.
 *
 * Missing flags have to read as "still working": every cache row written before owners could
 * suspend staff omits them, and treating an absent key as a suspension would lock out the whole
 * installed base the moment this ships.
 */
export function isRosterVisible(flags: RosterFlags): boolean {
  return !flags.deleted && flags.active !== false;
}

/**
 * Whether a PIN hash on this device is older than the server's copy of that PIN.
 *
 * A reset hash never leaves the backend, so a till learns about a reset only through the stamp. When
 * the server has one and this device does not, the cached PIN predates the bookkeeping and has to be
 * treated as spent: the operator signs in online once, the stamp arrives with the roster, and the
 * concern disappears. Both sides are `now_iso()` strings, so plain comparison orders them.
 */
export function isPinStale(cachedStamp: string | undefined, serverStamp: string | undefined): boolean {
  if (!serverStamp) return false;
  if (!cachedStamp) return true;
  return serverStamp > cachedStamp;
}
