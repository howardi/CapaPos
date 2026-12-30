/**
 * The idle auto-lock rule the whole signed-in shell follows: `Settings → Retail & Safety` stores the
 * choice, `Layout` runs the countdown, and `lock()` hands the operator to the PIN pad.
 */

// `0` is a real choice, not a missing value: it means "never auto-lock".
export const DEFAULT_AUTO_LOCK_MINUTES = 15;

export const AUTO_LOCK_PRESETS: number[] = [0, 1, 3, 5, 15, 30, 60];

export function autoLockLabel(minutes: number): string {
  if (minutes <= 0) return 'Off — never auto-lock';
  if (minutes === 60) return '1 hour';
  return `${minutes} minute${minutes === 1 ? '' : 's'}`;
}

/**
 * Dropdown options for the stored value. A till that saved an off-preset number before this became a
 * dropdown keeps showing it instead of silently snapping to a neighbouring option.
 */
export function autoLockOptions(current: number): Array<{ value: number; label: string }> {
  const values = AUTO_LOCK_PRESETS.includes(current)
    ? AUTO_LOCK_PRESETS
    : [...AUTO_LOCK_PRESETS, current].sort((a, b) => a - b);
  return values.map((value) => ({ value, label: autoLockLabel(value) }));
}
