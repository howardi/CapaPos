import { QRCodeSVG } from 'qrcode.react';
import { useAuth } from '../context/AuthContext';
import { StoreHeader } from './StoreHeader';
import { formatDate, formatDateTime, addDaysIso } from '../lib/utils';
import { formatCurrency } from '../utils/currency';
import { DEFAULT_PRINT_SETTINGS } from '../lib/types';
import { joinBrandModel } from '../lib/deviceName';
import { PRINT_QR_SIZE_PX, QR_QUIET_ZONE_MODULES } from '../lib/portal';
import type {
  PrintSettings,
  ReceiptFormat,
  ReceiptPaperSize,
  ReceiptTemplate,
  RepairTicket,
  StoreSettings,
} from '../lib/types';

interface RepairTicketViewProps {
  ticket: RepairTicket;
  mode: 'claim' | 'final';
  format: ReceiptFormat;
  settingsOverride?: StoreSettings;
  template?: ReceiptTemplate;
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

const PAPER_TO_FORMAT: Record<ReceiptPaperSize, ReceiptFormat> = {
  '58mm': 'thermal_58mm',
  '80mm': 'thermal_80mm',
  A4: 'invoice_a4',
};

const TEMPLATE_FONT_FAMILY: Record<ReceiptTemplate['font_style'], string> = {
  sans: 'inherit',
  mono: "'UchPos Naira', 'Courier New', Courier, monospace",
  serif: "'UchPos Naira', Georgia, 'Times New Roman', serif",
};

export function RepairTicketView({ ticket, mode, format, settingsOverride, template }: RepairTicketViewProps) {
  const { settings } = useAuth();
  const store = settingsOverride ?? settings;
  const fmt = template ? PAPER_TO_FORMAT[template.paper_size] : format;
  const money = ticket.currency_symbol
    ? { currency_symbol: ticket.currency_symbol, currency_decimal_places: ticket.currency_decimal_places }
    : store;
  const templatePrint: Partial<PrintSettings> = template
    ? {
        font_scale: template.font_scale,
        margin_mm: template.margin_mm,
        show_logo: template.show_logo,
        show_tagline: template.show_tagline,
        show_address: template.show_address,
        show_phone: template.show_phone,
        show_email: template.show_email,
        show_website_or_social: template.show_website_or_social,
        show_tax_reg_no: template.show_tax_reg_no,
        show_cashier_name: template.show_cashier_name,
        show_customer_info: template.show_customer_info,
        show_imei_and_serial: template.show_imei_and_serial,
        show_trade_in_details: template.show_trade_in_details,
        show_warranty_terms: template.show_warranty_terms,
        show_bank_details_58: template.show_bank_details,
        show_bank_details_80: template.show_bank_details,
        show_bank_details_a4: template.show_bank_details,
        show_qr_code: template.show_qr_code,
        show_signature_line: template.show_signature_line,
      }
    : {};
  const print: PrintSettings = { ...DEFAULT_PRINT_SETTINGS, ...(store.print ?? {}), ...templatePrint };
  const fontSize = Math.round(BASE_FONT[fmt] * FONT_SCALE_FACTOR[print.font_scale] * 10) / 10;
  const fontFamily = template && template.font_style !== 'sans' ? TEMPLATE_FONT_FAMILY[template.font_style] : undefined;
  const accent = fmt === 'invoice_a4' && template ? template.accent_color : '#000';
  const footerText = template ? template.footer_note : store.receipt_footer || 'Powered by UchPOS';
  const showPowered = template ? template.show_powered_by && !template.footer_note : !store.receipt_footer;
  const qrRef = `UchPOS|${ticket.ticket_number}|${ticket.estimated_total}`;

  const containerStyle: React.CSSProperties = {
    fontSize,
    fontFamily,
    padding:
      fmt === 'invoice_a4'
        ? `${Math.max(print.margin_mm + 8, 10)}mm`
        : `${print.margin_mm}mm`,
  };

  const divider = <div style={{ borderTop: '1px dashed #000', margin: '5px 0' }} />;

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

  const deviceLine = [joinBrandModel(ticket.brand, ticket.model), ticket.color].filter(Boolean).join(' ');

  const meta = (
    <>
      <div style={{ fontWeight: 'bold' }}>{mode === 'claim' ? 'REPAIR CLAIM TICKET' : 'REPAIR RECEIPT'}</div>
      <div>Ticket: {ticket.ticket_number}</div>
      <div>{mode === 'claim' ? `Received: ${formatDateTime(ticket.date_received)}` : `Picked up: ${formatDateTime(ticket.date_picked_up ?? ticket.updated_at)}`}</div>
      {mode === 'claim' && ticket.estimated_ready_date && (
        <div>Est. ready: {formatDate(ticket.estimated_ready_date)}</div>
      )}
      {print.show_cashier_name && <div>Received by: {ticket.received_by_name ?? '—'}</div>}
    </>
  );

  const customerBlock = (
    <>
      {print.show_customer_info && (
        <>
          <div>Customer: {ticket.customer_name}</div>
          <div>Phone: {ticket.customer_phone}</div>
        </>
      )}
      <div>Device: {ticket.device_type}</div>
      <div>{deviceLine}</div>
      {print.show_imei_and_serial && ticket.imei_or_serial && <div>IMEI/SN: {ticket.imei_or_serial}</div>}
    </>
  );

  const partsBlock = (
    <>
      <div style={{ fontWeight: 'bold', marginTop: 2 }}>PARTS / LABOUR</div>
      {ticket.parts_used.map((part, index) => (
        <div key={index} style={{ display: 'flex', justifyContent: 'space-between', gap: 8 }}>
          <span>
            {part.quantity}x {part.name}
          </span>
          <span style={{ whiteSpace: 'nowrap' }}>{formatCurrency(part.unit_price * part.quantity, money)}</span>
        </div>
      ))}
      {ticket.labor_cost > 0 && line('Labour', formatCurrency(ticket.labor_cost, money))}
    </>
  );

  const paymentsBlock = (
    <>
      {ticket.payments.map((payment, index) => (
        <div key={index}>
          {line(
            `${payment.kind === 'deposit' ? 'Deposit' : 'Payment'} (${payment.method})`,
            formatCurrency(payment.amount, money),
          )}
        </div>
      ))}
    </>
  );

  /* ------------------------------- thermal layouts ------------------------------- */

  if (fmt === 'thermal_58mm' || fmt === 'thermal_80mm') {
    return (
      <div className={`receipt ${fmt === 'thermal_80mm' ? 'receipt-80' : ''}`} style={containerStyle}>
        <StoreHeader
          store={store}
          print={print}
          format={fmt}
          fontSize={fontSize}
          alignment={template?.header_alignment}
        />
        {divider}
        {meta}
        {divider}
        {customerBlock}
        {divider}
        <div style={{ fontWeight: 'bold' }}>Fault reported</div>
        <div style={{ whiteSpace: 'pre-line' }}>{ticket.fault_description}</div>
        {ticket.accessories_left && (
          <div style={{ marginTop: 2 }}>Accessories: {ticket.accessories_left}</div>
        )}
        {ticket.pre_existing_conditions && (
          <div style={{ marginTop: 2 }}>Pre-existing: {ticket.pre_existing_conditions}</div>
        )}
        {mode === 'final' && (
          <>
            {divider}
            {partsBlock}
          </>
        )}
        {divider}
        {mode === 'claim' && line('Estimated total', formatCurrency(ticket.estimated_total, money))}
        {mode === 'claim' && ticket.deposit_paid > 0 && line('Deposit paid', formatCurrency(ticket.deposit_paid, money))}
        {mode === 'claim' && ticket.balance_due > 0 && line('Balance due on pickup', formatCurrency(ticket.balance_due, money))}
        {mode === 'final' && line('Total', formatCurrency(ticket.estimated_total, money), true, Math.round(fontSize * 1.2))}
        {divider}
        {mode === 'final' && paymentsBlock}
        {mode === 'final' && ticket.balance_due > 0 && line('Balance due', formatCurrency(ticket.balance_due, money), true)}
        {mode === 'final' && ticket.balance_due <= 0 && (
          <div style={{ fontWeight: 'bold', textAlign: 'center' }}>PAID IN FULL</div>
        )}
        {print.show_warranty_terms && mode === 'final' && ticket.warranty_days > 0 && (
          <div>Repair warranty until: {formatDate(addDaysIso(ticket.date_picked_up ?? ticket.updated_at, ticket.warranty_days))}</div>
        )}
        {mode === 'claim' && (
          <div style={{ marginTop: 3 }}>
            Please present this ticket to collect your device. Items not collected within 30 days may be
            disposed of per store policy.
          </div>
        )}
        {print.show_signature_line && mode === 'claim' && (
          <div style={{ marginTop: 14 }}>
            <div style={{ borderTop: '1px solid #000', paddingTop: 2 }}>Customer signature</div>
          </div>
        )}
        {divider}
        {footerText && <div style={{ textAlign: 'center', marginTop: 3 }}>{footerText}</div>}
        {showPowered && <div style={{ textAlign: 'center', marginTop: 3 }}>Powered by UchPOS</div>}
        {print.show_qr_code && (
          <div style={{ display: 'flex', justifyContent: 'center', marginTop: 5 }}>
            <QRCodeSVG value={qrRef} size={PRINT_QR_SIZE_PX[fmt]} marginSize={QR_QUIET_ZONE_MODULES} />
          </div>
        )}
      </div>
    );
  }

  /* ------------------------------- A4 layout ------------------------------- */

  const partsRows = ticket.parts_used.map((part, index) => (
    <tr key={index}>
      <td style={{ padding: '4px 6px', borderBottom: '1px solid #000' }}>
        {part.quantity}x {part.name}
      </td>
      <td style={{ padding: '4px 6px', borderBottom: '1px solid #000', textAlign: 'right', whiteSpace: 'nowrap' }}>
        {formatCurrency(part.unit_price * part.quantity, money)}
      </td>
    </tr>
  ));

  return (
    <div className="receipt invoice-a4" style={containerStyle}>
      <StoreHeader
        store={store}
        print={print}
        format={fmt}
        fontSize={fontSize}
        alignment={template?.header_alignment}
        accentColor={accent}
        right={
          <>
            <div style={{ fontWeight: 'bold', fontSize: fontSize + 2, letterSpacing: 1 }}>
              {mode === 'claim' ? 'REPAIR CLAIM TICKET' : 'REPAIR RECEIPT'}
            </div>
            <div>No: {ticket.ticket_number}</div>
            <div>
              {mode === 'claim'
                ? formatDateTime(ticket.date_received)
                : formatDateTime(ticket.date_picked_up ?? ticket.updated_at)}
            </div>
            <div>{store.branch_name}</div>
            {print.show_cashier_name && <div>Received by: {ticket.received_by_name ?? '—'}</div>}
          </>
        }
      />

      <div style={{ marginTop: 12 }}>
        <div style={{ fontWeight: 'bold', borderBottom: `1px solid ${accent}`, paddingBottom: 3, marginBottom: 6 }}>
          Customer & Device
        </div>
        {print.show_customer_info && <div>Customer: {ticket.customer_name}</div>}
        {print.show_customer_info && <div>Phone: {ticket.customer_phone}</div>}
        <div>Device: {ticket.device_type} — {deviceLine}</div>
        {print.show_imei_and_serial && ticket.imei_or_serial && <div>IMEI/SN: {ticket.imei_or_serial}</div>}
        {mode === 'claim' && ticket.estimated_ready_date && <div>Est. ready: {formatDate(ticket.estimated_ready_date)}</div>}
      </div>

      <div style={{ marginTop: 10 }}>
        <div style={{ fontWeight: 'bold', borderBottom: `1px solid ${accent}`, paddingBottom: 3, marginBottom: 6 }}>
          Fault reported
        </div>
        <div style={{ whiteSpace: 'pre-line' }}>{ticket.fault_description}</div>
        {ticket.accessories_left && <div style={{ marginTop: 4 }}>Accessories left: {ticket.accessories_left}</div>}
        {ticket.pre_existing_conditions && (
          <div style={{ marginTop: 4 }}>Pre-existing conditions: {ticket.pre_existing_conditions}</div>
        )}
      </div>

      {mode === 'final' && ticket.parts_used.length > 0 && (
        <div style={{ marginTop: 10 }}>
          <div style={{ fontWeight: 'bold', borderBottom: `1px solid ${accent}`, paddingBottom: 3, marginBottom: 6 }}>
            Parts & Labour
          </div>
          <table style={{ width: '100%', borderCollapse: 'collapse' }}>
            <tbody>
              {partsRows}
              {ticket.labor_cost > 0 && (
                <tr>
                  <td style={{ padding: '4px 6px' }}>Labour</td>
                  <td style={{ padding: '4px 6px', textAlign: 'right', whiteSpace: 'nowrap' }}>
                    {formatCurrency(ticket.labor_cost, money)}
                  </td>
                </tr>
              )}
            </tbody>
          </table>
        </div>
      )}

      <div style={{ display: 'flex', justifyContent: 'flex-end', marginTop: 12 }}>
        <div style={{ width: 260 }}>
          {mode === 'claim' && line('Estimated total', formatCurrency(ticket.estimated_total, money))}
          {mode === 'claim' && line('Deposit paid', formatCurrency(ticket.deposit_paid, money))}
          {mode === 'final' && line('Total', formatCurrency(ticket.estimated_total, money), true, fontSize + 3)}
          <div style={{ borderTop: `1px solid ${accent}`, margin: '4px 0' }} />
          {line('Balance due', formatCurrency(ticket.balance_due, money), true)}
          {mode === 'final' && ticket.balance_due <= 0 && (
            <div style={{ fontWeight: 'bold', marginTop: 4 }}>PAID IN FULL</div>
          )}
        </div>
      </div>

      {mode === 'final' && (
        <div style={{ marginTop: 10 }}>
          <div style={{ fontWeight: 'bold' }}>Payments</div>
          {paymentsBlock}
          {print.show_warranty_terms && ticket.warranty_days > 0 && (
            <p style={{ marginTop: 8, fontSize: fontSize - 1 }}>
              Repair warranty until:{' '}
              {formatDate(addDaysIso(ticket.date_picked_up ?? ticket.updated_at, ticket.warranty_days))}
            </p>
          )}
        </div>
      )}

      {mode === 'claim' && (
        <p style={{ marginTop: 12, fontSize: fontSize - 1 }}>
          Please present this ticket to collect your device. Items not collected within 30 days may be disposed
          of per store policy. {print.show_warranty_terms && store.warranty_terms ? store.warranty_terms : ''}
        </p>
      )}

      <div
        style={{
          display: 'flex',
          justifyContent: 'space-between',
          alignItems: 'flex-end',
          gap: 16,
          marginTop: 'auto',
          paddingTop: 28,
        }}
      >
        <div style={{ textAlign: 'center', fontSize: fontSize - 1 }}>
          {footerText && <div>{footerText}</div>}
          {showPowered && <div>Powered by UchPOS</div>}
          {print.show_signature_line && mode === 'claim' && (
            <div style={{ marginTop: 40 }}>
              <div style={{ width: 200, borderTop: `1px solid ${accent}`, paddingTop: 2 }}>Customer signature</div>
            </div>
          )}
        </div>
        <div style={{ textAlign: 'center', fontSize: fontSize - 1 }}>
          {print.show_signature_line && (
            <div style={{ marginTop: 40 }}>
              <div style={{ width: 200, borderTop: `1px solid ${accent}`, paddingTop: 2 }}>Authorised by</div>
            </div>
          )}
          {print.show_qr_code && (
            <div style={{ marginTop: 16, display: 'flex', flexDirection: 'column', alignItems: 'center' }}>
              <QRCodeSVG value={qrRef} size={PRINT_QR_SIZE_PX.invoice_a4} marginSize={QR_QUIET_ZONE_MODULES} />
              <div style={{ fontSize: 8.5 }}>{ticket.ticket_number}</div>
            </div>
          )}
        </div>
      </div>
    </div>
  );
}
