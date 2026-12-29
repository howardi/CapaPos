import { describe, expect, it } from 'vitest';
import { loginCursor, pullSince } from '../src/lib/syncCursor';

const LOGIN_INSTANT = '2026-12-29T10:00:00.000Z';
/** Stock and a sale the store created months before this device was ever signed in on. */
const PREEXISTING_ROWS = ['2026-06-04T08:15:00.000Z', '2026-11-19T14:02:00.000Z'];
const PULL_ANSWER = '2026-12-29T10:00:04.000Z';

/** What /api/sync/pull does with the watermark: hand back only rows stamped after it. */
function rowsReturned(since: string): string[] {
  return PREEXISTING_ROWS.filter((row) => row > since);
}

describe('sync watermark', () => {
  it('asks a brand-new device for the store history instead of nothing', () => {
    const cursor = loginCursor(pullSince(undefined), /* localIsEmpty */ true);
    expect(cursor).toBe('');
    expect(rowsReturned(pullSince(cursor))).toEqual(PREEXISTING_ROWS);
  });

  it('never lets a login earn the watermark, because the instant it carried buried every older row', () => {
    expect(rowsReturned(LOGIN_INSTANT)).toEqual([]);
    // A device left holding that stamp still gets its history: a login answers with data or not at all.
    expect(loginCursor(LOGIN_INSTANT, true)).toBe('');
    expect(rowsReturned(loginCursor(LOGIN_INSTANT, true))).toEqual(PREEXISTING_ROWS);
  });

  it('keeps the watermark a real pull earned so a returning device does not re-download the store', () => {
    const cursor = loginCursor(PULL_ANSWER, /* localIsEmpty */ false);
    expect(cursor).toBe(PULL_ANSWER);
    expect(rowsReturned(pullSince(cursor))).toEqual([]);
  });

  it('treats an absent watermark and an empty one alike, because both mean pull everything', () => {
    expect(pullSince(undefined)).toBe('');
    expect(pullSince(null)).toBe('');
    expect(pullSince('')).toBe('');
  });
});
