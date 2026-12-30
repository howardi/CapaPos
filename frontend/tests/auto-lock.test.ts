import { describe, expect, it } from 'vitest';
import {
  AUTO_LOCK_PRESETS,
  DEFAULT_AUTO_LOCK_MINUTES,
  autoLockLabel,
  autoLockOptions,
} from '../src/lib/autoLock';

describe('auto-lock presets', () => {
  it('offers every step from Off through 3 minutes to 1 hour', () => {
    expect(AUTO_LOCK_PRESETS).toEqual([0, 1, 3, 5, 15, 30, 60]);
    expect(DEFAULT_AUTO_LOCK_MINUTES).toBe(15);
  });

  it('names Off, the singular minute and the hour instead of showing raw numbers', () => {
    expect(autoLockLabel(0)).toBe('Off — never auto-lock');
    expect(autoLockLabel(1)).toBe('1 minute');
    expect(autoLockLabel(3)).toBe('3 minutes');
    expect(autoLockLabel(60)).toBe('1 hour');
  });

  it('treats a stored zero as a choice, not a missing value', () => {
    expect(autoLockOptions(0).map((option) => option.value)).toContain(0);
    expect(autoLockOptions(0)[0].label).toBe('Off — never auto-lock');
  });

  it('never duplicates the stored value when it is already a preset', () => {
    const values = autoLockOptions(15).map((option) => option.value);
    expect(values).toEqual(AUTO_LOCK_PRESETS);
  });

  it('keeps a legacy off-preset value visible and sorted into the list', () => {
    expect(autoLockOptions(45).map((option) => option.value)).toEqual([0, 1, 3, 5, 15, 30, 45, 60]);
    expect(autoLockOptions(45)[6].label).toBe('45 minutes');
  });
});
