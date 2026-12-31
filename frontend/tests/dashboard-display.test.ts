import { readFileSync } from 'node:fs';
import { describe, expect, it } from 'vitest';
import { titleCaseName } from '../src/lib/utils';

/**
 * The dashboard is the one screen an owner reads standing up, in a rush, on a phone — and it shows two
 * strings the till has no control over: a product name typed into a stock sheet, where the brand column and
 * the model column both say "Acer", and a customer name keyed at the counter in whatever case the cashier
 * happened to be in. Both are display defects, so both are fixed at display time: nothing saved gets
 * rewritten, and the receipts, exports and audit trail keep exactly what was entered.
 *
 * The rendering cannot be proven from a node process, so alongside the name formatting these gates pin the
 * contract the screen is built from — which helper each row passes through, that the sales list stays the
 * rolling latest six, and that a row still leads somewhere.
 */

const dashboardSource = readFileSync(new URL('../src/pages/DashboardPage.tsx', import.meta.url), 'utf8');
const tableSource = readFileSync(new URL('../src/components/ResponsiveTable.tsx', import.meta.url), 'utf8');
const salesSource = readFileSync(new URL('../src/pages/SalesPage.tsx', import.meta.url), 'utf8');

describe('titleCaseName', () => {
  it('lifts the first letter of a name keyed in lowercase', () => {
    expect(titleCaseName('otobong')).toBe('Otobong');
    expect(titleCaseName('ada obi')).toBe('Ada Obi');
    expect(titleCaseName('  chidinma   okafor ')).toBe('  Chidinma   Okafor ');
  });

  it('leaves a name that is already cased alone', () => {
    expect(titleCaseName('Otobong')).toBe('Otobong');
    expect(titleCaseName('Walk-in')).toBe('Walk-in');
    expect(titleCaseName('MacDonald')).toBe('MacDonald');
  });

  it('keeps the caps an acronym was typed with', () => {
    expect(titleCaseName('LTD enterprises')).toBe('LTD Enterprises');
    expect(titleCaseName('MTN Nigeria')).toBe('MTN Nigeria');
  });

  it('is quiet about a missing name, so the caller can fall back to "Walk-in"', () => {
    expect(titleCaseName(undefined)).toBe('');
    expect(titleCaseName(null)).toBe('');
    expect(titleCaseName('')).toBe('');
  });
});

describe('the dashboard names its rows without touching the records', () => {
  it('folds the doubled brand out of a low-stock alert', () => {
    expect(dashboardSource).toContain("import { collapseRepeatedBrand } from '../lib/deviceName'");
    expect(dashboardSource).toContain('{collapseRepeatedBrand(alert.name)}');
  });

  it('displays a customer name title-cased on both the table cell and the phone card', () => {
    expect(dashboardSource).toContain("import { formatDateTime, greetingName, localDateKey, startOfDayIso, titleCaseName } from '../lib/utils'");
    expect((dashboardSource.match(/titleCaseName\(sale\.customer_name\)/g) ?? []).length).toBe(2);
    // The fallback has to stay reachable: an unnamed sale is a walk-in, not a blank cell.
    expect((dashboardSource.match(/\|\| 'Walk-in'/g) ?? []).length).toBe(2);
  });

  it('keeps Recent sales the rolling latest transactions, unfiltered', () => {
    expect(dashboardSource).toContain("db.sales.orderBy('created_at').reverse().limit(6)");
  });

  it('formats at render time only — nothing is written back to the sale', () => {
    expect(dashboardSource).not.toMatch(/db\.sales\.(put|add|bulkPut|bulkAdd|update|delete|clear)/);
    expect(dashboardSource).not.toMatch(/\.customer_name\s*=(?!=)/);
  });

  it('offers each Recent sales row as a way into that receipt', () => {
    expect(dashboardSource).toContain('onRowClick={(sale) => navigate(');
    expect(dashboardSource).toMatch(/navigate\(`\/sales\?receipt=\$\{encodeURIComponent\(sale\.receipt_no\)\}`\)/);
  });
});

describe('a table row can be made to open something', () => {
  it('accepts row activation as an opt-in prop, so every other table is untouched', () => {
    expect(tableSource).toContain('onRowClick?: (row: T) => void');
    expect(tableSource).toContain('if (!onRowClick) return {};');
  });

  it('wires the same activation into the desktop row and the mobile card', () => {
    expect((tableSource.match(/\{\.\.\.activation\(row\)\}/g) ?? []).length).toBe(2);
  });

  it('answers the keyboard too, so a clickable row is not mouse-only', () => {
    expect(tableSource).toMatch(/if \(event\.key !== 'Enter' && event\.key !== ' '\) return;/);
    expect(tableSource).toContain('tabIndex: 0');
    expect(tableSource).toContain('event.preventDefault();');
  });
});

describe('Sales & Returns receives the receipt the dashboard handed over', () => {
  it('reads the receipt out of the url', () => {
    expect(salesSource).toContain("const deepLink = searchParams.get('receipt');");
  });

  it('opens the same detail modal the Receipt button opens', () => {
    expect(salesSource).toContain('if (match) setViewing(match);');
  });

  it('waits for the live query instead of declaring the receipt missing', () => {
    expect(salesSource).toContain('if (sales.length === 0) return;');
  });

  it('spends the parameter, so closing the modal does not reopen it', () => {
    expect(salesSource).toContain("params.delete('receipt');");
    expect(salesSource).toContain('setSearchParams(params, { replace: true });');
  });

  it('says so when the receipt is genuinely not on the device', () => {
    expect(salesSource).toContain('`Receipt ${deepLink} is not on this device`');
  });
});
