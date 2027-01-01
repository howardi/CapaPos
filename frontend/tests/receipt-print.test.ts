import { describe, expect, it } from 'vitest';
import { collapseRepeatedBrand, joinBrandModel } from '../src/lib/deviceName';
import { publicPortalOrigin, QR_QUIET_ZONE_MODULES, PRINT_QR_SIZE_PX, verifyUrl } from '../src/lib/portal';
import { A4_BODY_PX, A4_POINTS, SIGNATURE_MARK_PX, a4Px, pointsToPx } from '../src/lib/receiptPaper';
import { formatMoney } from '../src/lib/utils';
import { currencySymbol, formatCurrency } from '../src/utils/currency';

describe('joinBrandModel', () => {
  it('stops the brand from printing twice when the model already carries it', () => {
    expect(joinBrandModel('Samsung', 'Samsung Galaxy S22 Ultra 256GB')).toBe('Samsung Galaxy S22 Ultra 256GB');
    expect(joinBrandModel('Tecno', 'Tecno Spark 8C 64GB')).toBe('Tecno Spark 8C 64GB');
    expect(joinBrandModel('Infinix', 'Infinix')).toBe('Infinix');
  });

  it('compares the prefix without caring about the sheet’s casing', () => {
    expect(joinBrandModel('samsung', 'SAMSUNG A54 128GB')).toBe('SAMSUNG A54 128GB');
    expect(joinBrandModel('NOKIA', 'nokia 110 4G')).toBe('nokia 110 4G');
  });

  it('keeps the brand when the model only happens to start with the same letters', () => {
    // "Orange…" is not the "Ora" brand repeated, and stripping it would rename the product.
    expect(joinBrandModel('Ora', 'Orange Power Bank 20000mAh')).toBe('Ora Orange Power Bank 20000mAh');
    expect(joinBrandModel('Tecno', 'Techno Cam Y18')).toBe('Tecno Techno Cam Y18');
  });

  it('joins as usual when the model is silent about the brand', () => {
    expect(joinBrandModel('Samsung', 'Galaxy A14 128GB')).toBe('Samsung Galaxy A14 128GB');
    expect(joinBrandModel('Anker', 'PowerCore 20000')).toBe('Anker PowerCore 20000');
  });

  it('survives a blank half of the pair and stray whitespace', () => {
    expect(joinBrandModel('Samsung', '')).toBe('Samsung');
    expect(joinBrandModel('', 'Galaxy A14')).toBe('Galaxy A14');
    expect(joinBrandModel(null, undefined)).toBe('');
    expect(joinBrandModel('  Itel  ', '  Itel A60  ')).toBe('Itel A60');
  });
});

describe('collapseRepeatedBrand', () => {
  it('repairs the doubled names already stored on old sale lines', () => {
    expect(collapseRepeatedBrand('Samsung Samsung Galaxy S22 Ultra 256GB')).toBe('Samsung Galaxy S22 Ultra 256GB');
    // The name as it is actually stored on the live sale, colour suffix and all.
    expect(collapseRepeatedBrand('Samsung Samsung Galaxy S22 Ultra 256GB Burgundy')).toBe(
      'Samsung Galaxy S22 Ultra 256GB Burgundy',
    );
    expect(collapseRepeatedBrand('Infinix Zero Infinix Zero 8 128GB')).toBe('Infinix Zero 8 128GB');
    // The stock sheet entry behind a low-stock alert: brand column plus a model that repeats it.
    expect(collapseRepeatedBrand('Acer Acer Aspire 5 Core i5 8GB/512GB SSD')).toBe('Acer Aspire 5 Core i5 8GB/512GB SSD');
  });

  it('keeps the model’s own casing and collapses a brand repeated with different case', () => {
    expect(collapseRepeatedBrand('samsung Galaxy A14')).toBe('samsung Galaxy A14');
    expect(collapseRepeatedBrand('Samsung samsung Galaxy A14')).toBe('samsung Galaxy A14');
  });

  it('leaves a name alone unless the repeat sits at the head', () => {
    expect(collapseRepeatedBrand('Mikano Oven Mikano 30L')).toBe('Mikano Oven Mikano 30L');
    expect(collapseRepeatedBrand('Anker PowerCore 20000')).toBe('Anker PowerCore 20000');
    expect(collapseRepeatedBrand('1.5m Cable 1.5m Extension')).toBe('1.5m Cable 1.5m Extension');
  });

  it('handles a name that is nothing but the repeat, and blank input', () => {
    expect(collapseRepeatedBrand('Eagle Eagle')).toBe('Eagle');
    expect(collapseRepeatedBrand('   ')).toBe('');
    expect(collapseRepeatedBrand(undefined)).toBe('');
    expect(collapseRepeatedBrand(null)).toBe('');
  });

  it('squashes the newlines a pasted sheet row drags in', () => {
    expect(collapseRepeatedBrand('Hisense\n\nHisense A6 Pro')).toBe('Hisense A6 Pro');
  });
});

describe('currencySymbol', () => {
  it('promotes the ASCII stand-in and an empty field to the naira sign', () => {
    expect(currencySymbol('N')).toBe('₦');
    expect(currencySymbol('n')).toBe('₦');
    expect(currencySymbol('  n  ')).toBe('₦');
    expect(currencySymbol('')).toBe('₦');
    expect(currencySymbol(null)).toBe('₦');
    expect(currencySymbol(undefined)).toBe('₦');
  });

  it('leaves every deliberate symbol alone', () => {
    expect(currencySymbol('₦')).toBe('₦');
    expect(currencySymbol('$')).toBe('$');
    expect(currencySymbol('GH₵')).toBe('GH₵');
    expect(currencySymbol('USD')).toBe('USD');
    // "NA" is a code someone typed, not a lone n — only the single letter gets replaced.
    expect(currencySymbol('NA')).toBe('NA');
    expect(currencySymbol('N ')).toBe('₦');
  });
});

describe('money formatting on the printed receipt', () => {
  it('renders unit price, amount, subtotal and total with the same sign', () => {
    const naira = { currency_symbol: 'N', currency_decimal_places: 2 };
    expect(formatCurrency(829500, naira)).toBe('₦829,500.00');
    expect(formatCurrency(18500, naira)).toBe('₦18,500.00');
    expect(formatCurrency(-829500, naira)).toBe('-₦829,500.00');
    expect(formatMoney(829500, 'N')).toBe('₦829,500.00');
    expect(formatMoney(-1250, 'n')).toBe('-₦1,250.00');
  });

  it('keeps honouring a real foreign symbol and zero-decimal currencies', () => {
    expect(formatCurrency(1200, { currency_symbol: '$', currency_decimal_places: 2 })).toBe('$1,200.00');
    expect(formatCurrency(1200.4, { currency_symbol: '', currency_decimal_places: 0 })).toBe('₦1,200');
  });
});

describe('verifyUrl', () => {
  it('points the printed QR at the public hash route a phone camera can open', () => {
    expect(verifyUrl('RCP-MAIN-20261226-AOTF', 'https://uchpos.vercel.app')).toBe(
      'https://uchpos.vercel.app/#/verify/RCP-MAIN-20261226-AOTF',
    );
  });

  it('keeps a store served from its own domain on that domain', () => {
    expect(verifyUrl('RCP-1', 'https://pos.myshop.ng/')).toBe('https://pos.myshop.ng/#/verify/RCP-1');
  });

  it('falls back to the deployed portal for origins a customer cannot reach', () => {
    expect(publicPortalOrigin('http://localhost:5173')).toBe('https://uchpos.vercel.app');
    expect(publicPortalOrigin('http://127.0.0.1:4173')).toBe('https://uchpos.vercel.app');
    expect(publicPortalOrigin('file:///C:/Users/wakcl/dist/index.html')).toBe('https://uchpos.vercel.app');
    expect(publicPortalOrigin('')).toBe('https://uchpos.vercel.app');
    expect(verifyUrl('RCP-1', 'http://localhost:5173')).toBe('https://uchpos.vercel.app/#/verify/RCP-1');
  });

  it('escapes a receipt number so it cannot break out of the hash path', () => {
    expect(verifyUrl('RCP/../../x', 'https://uchpos.vercel.app')).toBe(
      'https://uchpos.vercel.app/#/verify/RCP%2F..%2F..%2Fx',
    );
  });
});

/** Byte-mode capacity at error-correction level L, by QR version — the table qrcode.react encodes against. */
const LEVEL_L_BYTES = [17, 32, 53, 78, 106, 134, 154, 192, 230];

function modulesFor(payload: string): number {
  const version = LEVEL_L_BYTES.findIndex((capacity) => payload.length <= capacity);
  if (version === -1) throw new Error(`payload too long for the table: ${payload.length}`);
  return 21 + version * 4;
}

describe('receipt QR geometry', () => {
  const receiptNo = 'RCP-MAIN-20261230-YD29QQ';
  const payload = verifyUrl(receiptNo, 'http://localhost:5173');

  it('never encodes the bare receipt number', () => {
    expect(payload).not.toBe(receiptNo);
    expect(payload.startsWith('https://uchpos.vercel.app/#/verify/')).toBe(true);
  });

  it('leaves a quiet zone of at least two modules on every side', () => {
    expect(QR_QUIET_ZONE_MODULES).toBeGreaterThanOrEqual(2);
  });

  // A code that is technically correct but 1.4px per module is the one a customer blames the store for.
  it.each(Object.entries(PRINT_QR_SIZE_PX))(
    'keeps at least 2.5px per module on %s',
    (format, size) => {
      const cells = modulesFor(payload) + QR_QUIET_ZONE_MODULES * 2;
      expect(size / cells).toBeGreaterThanOrEqual(2.5);
      expect(size).toBeGreaterThan(0);
      expect(format).toMatch(/^(thermal_58mm|thermal_80mm|invoice_a4|duplicate_a4)$/);
    },
  );

  it('still clears 2.5px per module for a longer branch code', () => {
    const long = verifyUrl('RCP-MAINLAND-EAST-20261230-ABCDEFGH', 'https://uchpos.vercel.app');
    const cells = modulesFor(long) + QR_QUIET_ZONE_MODULES * 2;
    expect(PRINT_QR_SIZE_PX.thermal_58mm / cells).toBeGreaterThanOrEqual(2.5);
  });
});

/** CSS px back to the points a print dialog quotes: 1pt = 4/3px, so pt = px × 3/4. */
function ptOf(px: number): number {
  return px * 0.75;
}

/** The `fontSize` line in ReceiptView — the ramp is checked against the same rounding it ships with. */
function bodyAt(scale: number): number {
  return Math.round(A4_BODY_PX * scale * 10) / 10;
}

describe('A4 paper ramp', () => {
  it('converts points the way a print dialog counts them', () => {
    expect(pointsToPx(12)).toBe(16);
    expect(pointsToPx(9)).toBe(12);
    // Rounded up, never down: a band is a readability floor, and 13.33px promises just under 10pt.
    expect(ptOf(pointsToPx(10))).toBeGreaterThanOrEqual(10);
    expect(ptOf(pointsToPx(8.5))).toBeGreaterThanOrEqual(8.5);
  });

  it('lands every A4 line on the band the readability pass asks for', () => {
    expect(ptOf(A4_BODY_PX)).toBeGreaterThanOrEqual(10);
    expect(ptOf(A4_BODY_PX)).toBeLessThanOrEqual(10.5);
    expect(ptOf(pointsToPx(A4_POINTS.store_name))).toBeGreaterThanOrEqual(17);
    expect(ptOf(pointsToPx(A4_POINTS.store_name))).toBeLessThanOrEqual(18);
    expect(ptOf(pointsToPx(A4_POINTS.heading))).toBeGreaterThanOrEqual(13);
    expect(ptOf(pointsToPx(A4_POINTS.heading))).toBeLessThanOrEqual(14);
    expect(ptOf(pointsToPx(A4_POINTS.total))).toBe(12);
    expect(ptOf(pointsToPx(A4_POINTS.small_print))).toBeGreaterThanOrEqual(8.5);
    expect(ptOf(pointsToPx(A4_POINTS.small_print))).toBeLessThanOrEqual(9);
  });

  it('lifts the small print off the sizes that used to print under 8.5pt', () => {
    // Before the pass these ran at 7.5pt (SKU, warranty, signature labels, QR caption) and 8.25pt
    // (address, top-right metadata) on the default A4, and the small-print floor was 9.5px = 7.1pt.
    const previousSmallPrintFloorPx = 9.5;
    expect(ptOf(previousSmallPrintFloorPx)).toBeLessThan(8.5);
    expect(ptOf(pointsToPx(A4_POINTS.small_print))).toBeGreaterThan(ptOf(previousSmallPrintFloorPx));
  });

  it('carries the whole ramp with the till font scale instead of freezing one line', () => {
    for (const [scale, name] of [
      [0.9, 'Compact'],
      [1, 'Normal'],
      [1.15, 'Large'],
    ] as const) {
      const body = bodyAt(scale);
      // A tenth of a point absorbs the 0.1px the component rounds the body size to.
      const onBand = (points: number) =>
        expect(Math.abs(ptOf(a4Px(points, body)) - points * scale), `${name} ${points}pt`).toBeLessThan(0.1);
      onBand(A4_POINTS.store_name);
      onBand(A4_POINTS.heading);
      onBand(A4_POINTS.total);
      expect(a4Px(A4_POINTS.body, body)).toBeCloseTo(body, 1);
    }
  });

  it('keeps the serial-number size on its floor even in Compact', () => {
    // `body - 2` is the step the details run at; at Compact it sinks to 7.7pt, so the floor is absolute
    // rather than relative to a body that has already been shrunk.
    const compact = bodyAt(0.9);
    expect(ptOf(compact - 2)).toBeLessThan(8.5);
    expect(ptOf(Math.max(compact - 2, pointsToPx(A4_POINTS.small_print)))).toBeGreaterThanOrEqual(8.5);
  });

  it('reserves the mark height the signature has always printed at', () => {
    // The pad is what puts both rules on one y, so it must stay the size of the drawn mark: shrinking it
    // would shrink the customer's signature, growing it would grow the page.
    expect(SIGNATURE_MARK_PX).toBe(52);
  });
});

