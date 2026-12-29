import { describe, expect, it } from 'vitest';
import { initials } from '../src/lib/utils';

// The letters are what every staff member sees until they upload a photo, so one fallback rule has
// to hold across the sidebar, the top bar and the unlock tiles.
describe('avatar initials fallback', () => {
  it('takes the first and last word for a full name', () => {
    expect(initials('Hassan Wakpo')).toBe('HW');
    expect(initials('Ada Jane Okoye')).toBe('AO');
  });

  it('falls back to two letters of the only word', () => {
    expect(initials('Uche')).toBe('UC');
  });

  it('survives the padding a typed name carries', () => {
    expect(initials('  Musa   Bello  ')).toBe('MB');
  });

  it('answers something for a name that is not there', () => {
    expect(initials('')).toBe('?');
    expect(initials(null)).toBe('?');
    expect(initials(undefined)).toBe('?');
  });

  it('upper-cases a name written in lower case', () => {
    expect(initials('fatima yeboah')).toBe('FY');
  });
});
