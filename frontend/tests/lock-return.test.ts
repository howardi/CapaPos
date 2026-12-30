import { afterEach, describe, expect, it } from 'vitest';
import { currentAppPath, safeReturnPath } from '../src/lib/authReturn';

describe('safeReturnPath', () => {
  it('keeps internal routes, tabs included', () => {
    expect(safeReturnPath('/pos')).toBe('/pos');
    expect(safeReturnPath('/sales?tab=deliveries')).toBe('/sales?tab=deliveries');
    expect(safeReturnPath('/verify/R-1001')).toBe('/verify/R-1001');
    expect(safeReturnPath('/')).toBe('/');
  });

  it('refuses anything that could leave this app', () => {
    for (const target of [
      '//evil.test/pos',
      '/\\evil.test',
      'https://evil.test',
      'javascript:alert(1)',
      'pos',
      '',
      ' /pos',
      '/pos\n//evil.test',
    ]) {
      expect(safeReturnPath(target)).toBeNull();
    }
  });

  it('refuses a return that drops the operator back on the pad', () => {
    expect(safeReturnPath('/login')).toBeNull();
    expect(safeReturnPath('/login?returnTo=/pos')).toBeNull();
    expect(safeReturnPath('/loginish')).toBe('/loginish');
  });

  it('refuses values that are not paths at all', () => {
    for (const target of [null, undefined, 42, { path: '/pos' }, ['/pos']]) {
      expect(safeReturnPath(target)).toBeNull();
    }
  });
});

describe('currentAppPath', () => {
  const setHash = (hash: string) => {
    (globalThis as { window?: unknown }).window = { location: { hash } };
  };

  afterEach(() => {
    delete (globalThis as { window?: undefined }).window;
  });

  it('reads the live route out of the hash, query included', () => {
    setHash('#/sales?tab=deliveries');
    expect(currentAppPath()).toBe('/sales?tab=deliveries');
  });

  it('falls back to the dashboard when the hash holds no route', () => {
    for (const hash of ['', '#', '#x=1', '#']) {
      setHash(hash);
      expect(currentAppPath()).toBe('/');
    }
  });
});
