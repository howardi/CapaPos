import type { ReactNode } from 'react';
import type { PrintSettings, ReceiptFormat, StoreSettings } from '../lib/types';

export interface StoreHeaderProps {
  store: StoreSettings;
  print: PrintSettings;
  format: ReceiptFormat;
  fontSize?: number;
  /**
   * Store name size, in px. Left unset every document keeps the old header; the A4 receipt passes its own
   * ramp band so paper readability can be raised there without re-laying-out repair tickets, statements
   * and the report sheets that share this header.
   */
  storeNameSize?: number;
  /** Right-aligned block on A4 (invoice meta, report title). */
  right?: ReactNode;
  /** Bold line rendered under the store name. */
  subheading?: string;
  /** Receipt-template header layout; defaults to centered thermal / split A4. */
  alignment?: 'left' | 'center' | 'split';
  /** Border accent colour (A4 templates only). */
  accentColor?: string;
}

const LOGO_SIZE: Record<ReceiptFormat, { maxHeight: number; maxWidth: number }> = {
  thermal_58mm: { maxHeight: 40, maxWidth: 120 },
  thermal_80mm: { maxHeight: 55, maxWidth: 180 },
  invoice_a4: { maxHeight: 70, maxWidth: 220 },
};

export function StoreHeader({
  store,
  print,
  format,
  fontSize = 12,
  storeNameSize,
  right,
  subheading,
  alignment,
  accentColor = '#000',
}: StoreHeaderProps) {
  const isA4 = format === 'invoice_a4';
  const is58 = format === 'thermal_58mm';
  const size = LOGO_SIZE[format];
  const contactSize = Math.max(7.5, fontSize - (is58 ? 1.5 : 1));
  const nameSize = storeNameSize ?? (isA4 ? fontSize + 7 : Math.round(fontSize * 1.25));

  const logo =
    print.show_logo && store.store_logo_url ? (
      <img
        src={store.store_logo_url}
        alt=""
        style={{
          display: 'block',
          maxHeight: size.maxHeight,
          maxWidth: size.maxWidth,
          objectFit: 'contain',
          margin: isA4 ? '0 0 4px' : '0 auto 3px',
          filter: isA4 ? undefined : 'grayscale(100%) contrast(1.4)',
        }}
      />
    ) : null;

  const contact = (
    <>
      {print.show_address && store.address && (
        <div style={{ fontSize: contactSize, whiteSpace: 'pre-line' }}>{store.address}</div>
      )}
      {print.show_phone && store.phone && <div style={{ fontSize: contactSize }}>Tel: {store.phone}</div>}
      {!is58 && print.show_phone && store.phone_secondary && (
        <div style={{ fontSize: contactSize }}>WhatsApp: {store.phone_secondary}</div>
      )}
      {print.show_email && store.email && <div style={{ fontSize: contactSize }}>Email: {store.email}</div>}
      {!is58 && print.show_website_or_social && store.website && (
        <div style={{ fontSize: contactSize }}>{store.website}</div>
      )}
      {isA4 && print.show_tax_reg_no && store.tax_reg_no && (
        <div style={{ fontSize: contactSize }}>Reg. No: {store.tax_reg_no}</div>
      )}
    </>
  );

  const brand = (
    <>
      {logo}
      <div style={{ fontWeight: 'bold', fontSize: nameSize }}>
        {store.store_name}
      </div>
      {!isA4 && subheading && <div style={{ fontWeight: 'bold', fontSize: contactSize }}>{subheading}</div>}
      {!is58 && print.show_tagline && store.tagline && <div style={{ fontSize: contactSize }}>{store.tagline}</div>}
      {!isA4 && (!store.tagline || !print.show_tagline) && store.branch_name !== store.store_name && (
        <div style={{ fontSize: contactSize }}>{store.branch_name}</div>
      )}
      {isA4 && contact}
    </>
  );

  const brandText = (
    <>
      <div style={{ fontWeight: 'bold', fontSize: nameSize }}>
        {store.store_name}
      </div>
      {!isA4 && subheading && <div style={{ fontWeight: 'bold', fontSize: contactSize }}>{subheading}</div>}
      {!is58 && print.show_tagline && store.tagline && <div style={{ fontSize: contactSize }}>{store.tagline}</div>}
      {!isA4 && (!store.tagline || !print.show_tagline) && store.branch_name !== store.store_name && (
        <div style={{ fontSize: contactSize }}>{store.branch_name}</div>
      )}
      {isA4 && contact}
    </>
  );

  if (!isA4) {
    if (alignment === 'split') {
      return (
        <div style={{ display: 'flex', alignItems: 'center', justifyContent: 'space-between', gap: 8 }}>
          <div style={{ flexShrink: 0 }}>{logo}</div>
          <div style={{ textAlign: 'right', flex: 1, minWidth: 0 }}>
            {brandText}
            {contact}
          </div>
        </div>
      );
    }
    return (
      <div style={{ textAlign: alignment === 'left' ? 'left' : 'center' }}>
        {brand}
        {contact}
      </div>
    );
  }

  return (
    <div
      className="receipt-header"
      style={{
        display: 'flex',
        justifyContent: alignment === 'center' ? 'center' : 'space-between',
        gap: 16,
        borderBottom: `2px solid ${accentColor}`,
        paddingBottom: 8,
        alignItems: 'flex-start',
      }}
    >
      <div
        className="min-w-0"
        style={{ textAlign: alignment === 'center' ? 'center' : 'left', flex: alignment === 'center' ? undefined : 1 }}
      >
        {brand}
      </div>
      {right && alignment !== 'center' && (
        <div
          style={{
            textAlign: 'right',
            fontSize: contactSize,
            flexShrink: 0,
            maxWidth: '46%',
            wordBreak: 'break-word',
          }}
        >
          {isA4 && subheading && <div style={{ fontWeight: 'bold' }}>{subheading}</div>}
          {right}
        </div>
      )}
    </div>
  );
}