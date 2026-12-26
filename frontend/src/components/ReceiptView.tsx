import { QRCodeSVG } from 'qrcode.react';
import { useAuth } from '../context/AuthContext';
import { UchPOSMark } from './BrandLogo';
import { formatDate, formatDateTime, formatMoney, warrantyExpiry } from '../lib/utils';
import { DEFAULT_PRINT_SETTINGS } from '../lib/types';
import type { PrintSettings, ReceiptFormat, Sale, StoreSettings } from '../lib/types';

interface ReceiptViewProps {
  sale: Sale;
  format: ReceiptFormat;
  settingsOverride?: StoreSettings;
}

const BASE_FONT: Record<ReceiptFormat, number> = {
  thermal_58mm: 10.5,
  thermal_80mm: 12,
  invoice_a4: 12.5,
};

const FONT_SCALE_FACTOR: Record<PrintSettings['font_scale'], number> = {
  Compact: 0.9,
  Normal: 1,
  Large: 1.15,
};

export function ReceiptView({ sale, format, settingsOverride }: ReceiptViewProps) {
  const { settings } = useAuth();
  const store = settingsOverride ?? settings;
  const print: PrintSettings = { ...DEFAULT_PRINT_SETTINGS, ...(store.print ?? {}) };
  const symbol = store.currency_symbol;
  const fontSize = Math.round(BASE_FONT[format] * FONT_SCALE_FACTOR[print.font_scale] * 10) / 10;

  const containerStyle: React.CSSProperties = {
    fontSize,
    padding:
      format === 'invoice_a4'
        ? `${Math.max(print.margin_mm + 8, 10)}mm`
        : `${print.margin_mm}mm`,
  };

  const divider = <div style={{ borderTop: '1px dashed #000', margin: '5px 0' }} />;
  const receiptRef = `UchPOS|${sale.receipt_no}|${sale.total}`;

  const line = (label: string, value: string, bold = false, size?: number) => (
    <div
      style={{
        display: 'flex',
        justifyContent: 'space-between',
        gap: 8,
        fontWeight: bold ? 'bold' : 'normal',
        fontSize: size ?? fontSize,
      }}
    >
      <span>{label}</span>
      <span style={{ whiteSpace: 'nowrap' }}>{value}</span>
    </div>
  );

  const header = (
    <div style={{ textAlign: 'center' }}>
      {print.show_logo &&
        (store.logo ? (
          <img src={store.logo} alt="logo" style={{ maxHeight: 40, margin: '0 auto 3px' }} />
        ) : (
          <div
            style={{
              display: 'flex',
              alignItems: 'center',
              justifyContent: 'center',
              gap: 5,
              color: '#000',
              marginBottom: 2,
            }}
          >
            <UchPOSMark size={22} monochrome />
            <span style={{ fontWeight: 700, fontSize: 16 }}>UchPOS</span>
          </div>
        ))}
      <div style={{ fontWeight: 'bold', fontSize: Math.round(fontSize * 1.25) }}>{store.store_name}</div>
      {print.header_subtitle && <div>{print.header_subtitle}</div>}
      {!print.header_subtitle && store.branch_name !== store.store_name && <div>{store.branch_name}</div>}
      {store.address && <div>{store.address}</div>}
      {store.phone && <div>Tel: {store.phone}</div>}
    </div>
  );

  const meta = (
    <>
      <div>Receipt: {sale.receipt_no}</div>
      <div>Date: {formatDateTime(sale.created_at)}</div>
      {print.show_cashier_name && <div>Cashier: {sale.sold_by_name ?? '—'}</div>}
      {print.show_customer_info && sale.customer_name && <div>Customer: {sale.customer_name}</div>}
    </>
  );

  const tradeInBlock = (
    <>
      <div style={{ fontWeight: 'bold', marginTop: 2 }}>TRADE-IN / SWAP</div>
      {(sale.trade_ins ?? []).map((t, index) => (
        <div key={index} style={{ display: 'flex', justifyContent: 'space-between', gap: 8 }}>
          <span>
            Old: {t.brand} {t.model} ({t.imei_1})
          </span>
          <span style={{ whiteSpace: 'nowrap' }}>-{formatMoney(t.agreed_value, symbol)}</span>
        </div>
      ))}
      <div>
        New:{' '}
        {sale.items
          .filter((i) => i.type === 'serialized')
          .map((i) => i.serial_or_sku)
          .join(', ') || '—'}
      </div>
      {line(
        'Balance paid',
        formatMoney(sale.total - (sale.trade_ins ?? []).reduce((sum, t) => sum + t.agreed_value, 0), symbol),
      )}
    </>
  );

  /* ------------------------------- thermal layouts ------------------------------- */

  if (format === 'thermal_58mm' || format === 'thermal_80mm') {
    return (
      <div className={`receipt ${format === 'thermal_80mm' ? 'receipt-80' : ''}`} style={containerStyle}>
        {header}
        {divider}
        {meta}
        {divider}
        {sale.items.map((item, index) => (
          <div key={index} style={{ marginBottom: 3 }}>
            <div style={{ fontWeight: 'bold' }}>{item.name}</div>
            {print.show_imei_and_serial && (
              <div>{item.type === 'serialized' ? `IMEI/SN: ${item.serial_or_sku}` : `SKU: ${item.serial_or_sku}`}</div>
            )}
            {item.qty > 1 && <div>Qty: {item.qty}</div>}
            {print.show_warranty_terms && item.type === 'serialized' && item.warranty_months != null && item.warranty_months > 0 && (
              <div>Warranty until: {formatDate(warrantyExpiry(sale.created_at, item.warranty_months))}</div>
            )}
            <div style={{ textAlign: 'right' }}>{formatMoney(item.unit_price * item.qty, symbol)}</div>
          </div>
        ))}
        {divider}
        {line('Subtotal', formatMoney(sale.subtotal, symbol))}
        {sale.discount_amount > 0 &&
          line(
            `Discount${sale.discount_type === 'percent' ? ` (${sale.discount_value}%)` : ''}`,
            `-${formatMoney(sale.discount_amount, symbol)}`,
          )}
        {line('TOTAL', formatMoney(sale.total, symbol), true, Math.round(fontSize * 1.2))}
        {divider}
        {sale.payments.map((payment, index) => (
          <div key={index}>{line(payment.method, formatMoney(payment.amount, symbol))}</div>
        ))}
        {print.show_trade_in_details && sale.trade_ins && sale.trade_ins.length > 0 && (
          <>
            {divider}
            {tradeInBlock}
          </>
        )}
        {divider}
        {print.show_warranty_terms && store.warranty_terms && <div>{store.warranty_terms}</div>}
        <div style={{ textAlign: 'center', marginTop: 3 }}>{store.receipt_footer || 'Powered by UchPOS'}</div>
        {print.show_qr_code && (
          <div style={{ display: 'flex', justifyContent: 'center', marginTop: 5 }}>
            <QRCodeSVG value={receiptRef} size={format === 'thermal_80mm' ? 64 : 52} />
          </div>
        )}
        {print.show_qr_code && <div style={{ textAlign: 'center', fontSize: 8.5 }}>{sale.receipt_no}</div>}
      </div>
    );
  }

  /* ------------------------------- A4 invoice layout ------------------------------- */

  const itemRows = sale.items.map((item, index) => (
    <tr key={index} style={{ verticalAlign: 'top' }}>
      <td style={{ padding: '4px 6px', borderBottom: '1px solid #ddd' }}>
        <div style={{ fontWeight: 'bold' }}>{item.name}</div>
        {print.show_imei_and_serial && (
          <div style={{ fontSize: fontSize - 1 }}>
            {item.type === 'serialized' ? `IMEI/SN: ${item.serial_or_sku}` : `SKU: ${item.serial_or_sku}`}
          </div>
        )}
        {print.show_warranty_terms && item.type === 'serialized' && item.warranty_months != null && item.warranty_months > 0 && (
          <div style={{ fontSize: fontSize - 1 }}>
            Warranty until: {formatDate(warrantyExpiry(sale.created_at, item.warranty_months))}
          </div>
        )}
      </td>
      <td style={{ padding: '4px 6px', borderBottom: '1px solid #ddd', textAlign: 'center' }}>{item.qty}</td>
      <td style={{ padding: '4px 6px', borderBottom: '1px solid #ddd', textAlign: 'right', whiteSpace: 'nowrap' }}>
        {formatMoney(item.unit_price, symbol)}
      </td>
      <td style={{ padding: '4px 6px', borderBottom: '1px solid #ddd', textAlign: 'right', whiteSpace: 'nowrap' }}>
        {formatMoney(item.unit_price * item.qty, symbol)}
      </td>
    </tr>
  ));

  return (
    <div className="receipt invoice-a4" style={containerStyle}>
      <div style={{ display: 'flex', justifyContent: 'space-between', gap: 16, borderBottom: '2px solid #000', paddingBottom: 8 }}>
        <div>
          {print.show_logo &&
            (store.logo ? (
              <img src={store.logo} alt="logo" style={{ maxHeight: 56, marginBottom: 4 }} />
            ) : (
              <div style={{ display: 'flex', alignItems: 'center', gap: 6, color: '#000', marginBottom: 4 }}>
                <UchPOSMark size={30} monochrome />
                <span style={{ fontWeight: 700, fontSize: fontSize + 3 }}>UchPOS</span>
              </div>
            ))}
          <div style={{ fontWeight: 'bold', fontSize: fontSize + 5 }}>{store.store_name}</div>
          {print.header_subtitle && <div>{print.header_subtitle}</div>}
          {!print.header_subtitle && store.branch_name !== store.store_name && <div>{store.branch_name}</div>}
          {store.address && <div>{store.address}</div>}
          {store.phone && <div>Tel: {store.phone}</div>}
        </div>
        <div style={{ textAlign: 'right' }}>
          <div style={{ fontWeight: 'bold', fontSize: fontSize + 2, letterSpacing: 1 }}>RECEIPT</div>
          <div>No: {sale.receipt_no}</div>
          <div>{formatDateTime(sale.created_at)}</div>
          {print.show_cashier_name && <div>Cashier: {sale.sold_by_name ?? '—'}</div>}
          {print.show_customer_info && sale.customer_name && <div>Customer: {sale.customer_name}</div>}
        </div>
      </div>

      <table style={{ width: '100%', borderCollapse: 'collapse', marginTop: 10 }}>
        <thead>
          <tr>
            <th style={{ textAlign: 'left', padding: '4px 6px', borderBottom: '2px solid #000' }}>Item</th>
            <th style={{ textAlign: 'center', padding: '4px 6px', borderBottom: '2px solid #000' }}>Qty</th>
            <th style={{ textAlign: 'right', padding: '4px 6px', borderBottom: '2px solid #000' }}>Unit Price</th>
            <th style={{ textAlign: 'right', padding: '4px 6px', borderBottom: '2px solid #000' }}>Amount</th>
          </tr>
        </thead>
        <tbody>{itemRows}</tbody>
      </table>

      <div style={{ display: 'flex', justifyContent: 'flex-end', marginTop: 12 }}>
        <div style={{ width: 260 }}>
          {line('Subtotal', formatMoney(sale.subtotal, symbol))}
          {sale.discount_amount > 0 &&
            line(
              `Discount${sale.discount_type === 'percent' ? ` (${sale.discount_value}%)` : ''}`,
              `-${formatMoney(sale.discount_amount, symbol)}`,
            )}
          <div style={{ borderTop: '1px solid #000', margin: '4px 0' }} />
          {line('TOTAL', formatMoney(sale.total, symbol), true, fontSize + 3)}
        </div>
      </div>

      <div style={{ marginTop: 10 }}>
        <div style={{ fontWeight: 'bold' }}>Payment</div>
        {sale.payments.map((payment, index) => (
          <div key={index}>{line(payment.method, formatMoney(payment.amount, symbol))}</div>
        ))}
        {print.show_trade_in_details && sale.trade_ins && sale.trade_ins.length > 0 && (
          <div style={{ marginTop: 8 }}>{tradeInBlock}</div>
        )}
      </div>

      {print.show_warranty_terms && store.warranty_terms && (
        <p style={{ marginTop: 14, fontSize: fontSize - 1 }}>{store.warranty_terms}</p>
      )}

      <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'flex-end', marginTop: 'auto', paddingTop: 28 }}>
        <div style={{ textAlign: 'center', fontSize: fontSize - 1 }}>
          <div>{store.receipt_footer || 'Powered by UchPOS'}</div>
          {print.show_signature_line && (
            <div style={{ marginTop: 40 }}>
              <div style={{ width: 200, borderTop: '1px solid #000', paddingTop: 2 }}>Customer signature</div>
            </div>
          )}
        </div>
        <div style={{ textAlign: 'center', fontSize: fontSize - 1 }}>
          {print.show_signature_line && (
            <div style={{ marginTop: 40 }}>
              <div style={{ width: 200, borderTop: '1px solid #000', paddingTop: 2 }}>Authorised by</div>
            </div>
          )}
          {print.show_qr_code && (
            <div style={{ marginTop: 16, display: 'flex', flexDirection: 'column', alignItems: 'center' }}>
              <QRCodeSVG value={receiptRef} size={84} />
              <div style={{ fontSize: 8.5 }}>{sale.receipt_no}</div>
            </div>
          )}
        </div>
      </div>
    </div>
  );
}
