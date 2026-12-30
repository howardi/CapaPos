import { QRCodeSVG } from 'qrcode.react';
import { useAuth } from '../context/AuthContext';
import { StoreHeader } from './StoreHeader';
import { formatDate, formatDateTime, warrantyExpiry } from '../lib/utils';
import { formatCurrency } from '../utils/currency';
import { DEFAULT_PRINT_SETTINGS } from '../lib/types';
import { customerTypeLabel } from '../lib/customerTypes';
import { a4BankRows, bankDisplayName, sortBankAccountsForReceipt, thermalBankLine } from '../lib/bankCurrency';
import { collapseRepeatedBrand, joinBrandModel } from '../lib/deviceName';
import { QR_QUIET_ZONE_MODULES, RECEIPT_QR_SIZE_PX, verifyUrl } from '../lib/portal';
import type { PrintSettings, ReceiptFormat, ReceiptPaperSize, ReceiptTemplate, Sale, StoreSettings } from '../lib/types';

interface ReceiptViewProps {
  sale: Sale;
  format: ReceiptFormat;
  settingsOverride?: StoreSettings;
  template?: ReceiptTemplate;
}

const BASE_FONT: Record<ReceiptFormat, number> = {
  thermal_58mm: 10.5,
  thermal_80mm: 12,
  invoice_a4: 12,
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

// 'UchPos Naira' is the @font-face in index.css that pins U+20A6 to a face which actually draws it, so
// the print driver never has to guess. Measured on Windows: Courier New carries the glyph, while
// Georgia, Times New Roman and Lucida Console fall back to Arial — a serif template is where a printed
// receipt is likeliest to come out with a bare N in place of the sign.
const TEMPLATE_FONT_FAMILY: Record<ReceiptTemplate['font_style'], string> = {
  sans: 'inherit',
  mono: "'UchPos Naira', 'Courier New', Courier, monospace",
  serif: "'UchPos Naira', Georgia, 'Times New Roman', serif",
};

export function ReceiptView({ sale, format, settingsOverride, template }: ReceiptViewProps) {
  const { settings } = useAuth();
  const store = settingsOverride ?? settings;
  const fmt = template ? PAPER_TO_FORMAT[template.paper_size] : format;
  const money = sale.currency_symbol
    ? { currency_symbol: sale.currency_symbol, currency_decimal_places: sale.currency_decimal_places }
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
  // SKU, IMEI/SN and warranty run a step below the item name but must still print as solid ink on A4,
  // so they get their own size instead of whatever the body happens to be.
  const detailSize = Math.max(fontSize - 2, 9.5);
  const fontFamily = template && template.font_style !== 'sans' ? TEMPLATE_FONT_FAMILY[template.font_style] : undefined;
  const accent = fmt === 'invoice_a4' && template ? template.accent_color : '#000';
  const footerText = template ? template.footer_note : store.receipt_footer || 'Powered by UchPOS';
  const showPowered = template ? template.show_powered_by && !template.footer_note : !store.receipt_footer;
  const warrantyText = template ? template.warranty_box : store.warranty_terms;

  const isTransferOrCreditSale =
    sale.payments.some((payment) => payment.method === 'Bank Transfer') || Boolean(sale.credit_account_id);
  const printShowBank =
    fmt === 'invoice_a4'
      ? print.show_bank_details_a4
      : fmt === 'thermal_80mm'
        ? print.show_bank_details_80
        : print.show_bank_details_58;
  const bankAccounts = sortBankAccountsForReceipt(
    (store.bank_accounts ?? []).filter(
      (account) => account.show_on_receipt && account.bank_name.trim() && account.account_number.trim(),
    ),
  );
  const isCorporateInvoice = sale.customer_type === 'corporate';
  const showBank =
    (printShowBank || (isCorporateInvoice && fmt === 'invoice_a4')) &&
    bankAccounts.length > 0 &&
    (!print.show_bank_only_for_transfer_or_credit || isTransferOrCreditSale || isCorporateInvoice);
  const showBillTo =
    Boolean(sale.company_name || sale.customer_tax_reg_no || sale.delivery_address || isCorporateInvoice);

  const containerStyle: React.CSSProperties = {
    fontSize,
    fontFamily,
    padding:
      fmt === 'invoice_a4'
        ? `${Math.max(print.margin_mm + 8, 10)}mm`
        : `${print.margin_mm}mm`,
  };

  const divider = <div style={{ borderTop: '1px dashed #000', margin: '5px 0' }} />;
  // Scannable by any phone camera, so it must open the public portal without a login. A printed
  // receipt leaves the shop, which makes a dev server or an offline file:// preview a dead link the
  // customer cannot open, so anything that is not a reachable host points at the deployed portal. A
  // store served from its own domain keeps that domain.
  const receiptRef = verifyUrl(sale.receipt_no, window.location.origin);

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

  const meta = (
    <>
      <div>Receipt: {sale.receipt_no}</div>
      <div>Date: {formatDateTime(sale.created_at)}</div>
      {print.show_cashier_name && <div>Cashier: {sale.sold_by_name ?? '—'}</div>}
      {print.show_customer_info && sale.customer_name && (
        <div>
          Customer: {sale.customer_name}
          {sale.customer_type ? ` (${customerTypeLabel(sale.customer_type)})` : ''}
        </div>
      )}
      {print.show_customer_info && sale.company_name && <div>Company: {sale.company_name}</div>}
      {print.show_customer_info && sale.customer_tax_reg_no && <div>Tax Reg: {sale.customer_tax_reg_no}</div>}
    </>
  );

  const tradeInBlock = (
    <>
      <div style={{ fontWeight: 'bold', marginTop: 2 }}>TRADE-IN / SWAP</div>
      {(sale.trade_ins ?? []).map((t, index) => (
        <div key={index} style={{ display: 'flex', justifyContent: 'space-between', gap: 8 }}>
          <span>
            Old: {joinBrandModel(t.brand, t.model)} ({t.imei_1})
          </span>
          <span style={{ whiteSpace: 'nowrap' }}>-{formatCurrency(t.agreed_value, money)}</span>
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
        formatCurrency(sale.total - (sale.trade_ins ?? []).reduce((sum, t) => sum + t.agreed_value, 0), money),
      )}
    </>
  );

  /* ------------------------------- acceptance mark ------------------------------- */

  const signedName = (sale.customer_signed_name ?? '').trim();
  const signedStamp = sale.customer_signed_at ? formatDateTime(sale.customer_signed_at) : '';
  // A drawn mark and a typed name are both acceptance; neither is the same as a blank line waiting
  // for a pen, which is what `show_signature_line` controls.
  const hasAcceptance = Boolean(sale.customer_signature || signedName);
  const acceptanceCaption = [sale.customer_name, signedStamp].filter(Boolean).join(' · ');

  const thermalAcceptance = hasAcceptance ? (
    <div style={{ marginTop: 6, textAlign: 'center' }}>
      <div style={{ fontWeight: 'bold', fontSize: fontSize - 1 }}>Received and accepted</div>
      {sale.customer_signature ? (
        <img
          src={sale.customer_signature}
          alt="Customer signature"
          style={{
            width: fmt === 'thermal_80mm' ? 200 : 150,
            maxWidth: '100%',
            display: 'block',
            margin: '2px auto',
          }}
        />
      ) : (
        <div style={{ borderBottom: '1px solid #000', display: 'inline-block', minWidth: 120, padding: '0 4px' }}>
          {signedName}
        </div>
      )}
      {acceptanceCaption && <div style={{ fontSize: Math.max(fontSize - 1.5, 8) }}>{acceptanceCaption}</div>}
    </div>
  ) : null;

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
        {template?.top_notice && (
          <div style={{ fontWeight: 'bold', textAlign: 'center', margin: '2px 0 4px' }}>{template.top_notice}</div>
        )}
        {sale.items.map((item, index) => (
          <div key={index} style={{ marginBottom: 3 }}>
            <div style={{ fontWeight: 'bold' }}>{collapseRepeatedBrand(item.name)}</div>
            {print.show_imei_and_serial && (
              <div>{item.type === 'serialized' ? `IMEI/SN: ${item.serial_or_sku}` : `SKU: ${item.serial_or_sku}`}</div>
            )}
            {item.qty > 1 && <div>Qty: {item.qty}</div>}
            {print.show_warranty_terms && item.type === 'serialized' && item.warranty_months != null && item.warranty_months > 0 && (
              <div>Warranty until: {formatDate(warrantyExpiry(sale.created_at, item.warranty_months))}</div>
            )}
            <div style={{ textAlign: 'right' }}>{formatCurrency(item.unit_price * item.qty, money)}</div>
          </div>
        ))}
        {divider}
        {line('Subtotal', formatCurrency(sale.subtotal, money))}
        {sale.discount_amount > 0 &&
          line(
            `Discount${sale.discount_type === 'percent' ? ` (${sale.discount_value}%)` : ''}`,
            `-${formatCurrency(sale.discount_amount, money)}`,
          )}
        {sale.dispatch_fee ? line('Dispatch fee', formatCurrency(sale.dispatch_fee, money)) : null}
        {line('TOTAL', formatCurrency(sale.total, money), true, Math.round(fontSize * 1.2))}
        {divider}
        {sale.payments.map((payment, index) => (
          <div key={index}>{line(payment.method, formatCurrency(payment.amount, money))}</div>
        ))}
        {print.show_trade_in_details && sale.trade_ins && sale.trade_ins.length > 0 && (
          <>
            {divider}
            {tradeInBlock}
          </>
        )}
        {showBank && (
          <div style={{ border: '1px dashed #000', marginTop: 4, padding: '4px 6px', fontSize: fontSize - 0.5 }}>
            <div style={{ fontWeight: 'bold', textAlign: 'center', marginBottom: 2 }}>BANK DETAILS</div>
            {bankAccounts.map((account, index) => (
              <div key={index}>{thermalBankLine(account, fmt === 'thermal_80mm')}</div>
            ))}
          </div>
        )}
        {divider}
        {print.show_warranty_terms && warrantyText && <div>{warrantyText}</div>}
        {thermalAcceptance}
        {footerText && <div style={{ textAlign: 'center', marginTop: 3 }}>{footerText}</div>}
        {showPowered && <div style={{ textAlign: 'center', marginTop: 3 }}>Powered by UchPOS</div>}
        {print.show_qr_code && (
          <div style={{ display: 'flex', justifyContent: 'center', marginTop: 5 }}>
            <QRCodeSVG value={receiptRef} size={RECEIPT_QR_SIZE_PX[fmt]} marginSize={QR_QUIET_ZONE_MODULES} />
          </div>
        )}
        {print.show_qr_code && (
          <div style={{ textAlign: 'center', fontSize: 8.5 }}>
            <div>{sale.receipt_no}</div>
            <div style={{ fontSize: 7.5, marginTop: 1 }}>Scan QR to verify purchase &amp; warranty</div>
          </div>
        )}
      </div>
    );
  }

  /* ------------------------------- A4 invoice layout ------------------------------- */

  const itemRows = sale.items.map((item, index) => (
    <tr key={index} style={{ verticalAlign: 'top' }}>
      <td style={{ padding: '4px 6px', borderBottom: '1px solid #000', wordBreak: 'break-word' }}>
        <div style={{ fontWeight: 'bold' }}>{collapseRepeatedBrand(item.name)}</div>
        {print.show_imei_and_serial && (
          <div style={{ fontSize: detailSize }}>
            {item.type === 'serialized' ? `IMEI/SN: ${item.serial_or_sku}` : `SKU: ${item.serial_or_sku}`}
          </div>
        )}
        {print.show_warranty_terms && item.type === 'serialized' && item.warranty_months != null && item.warranty_months > 0 && (
          <div style={{ fontSize: detailSize }}>
            Warranty until: {formatDate(warrantyExpiry(sale.created_at, item.warranty_months))}
          </div>
        )}
      </td>
      <td style={{ padding: '4px 6px', borderBottom: '1px solid #000', textAlign: 'center' }}>{item.qty}</td>
      <td style={{ padding: '4px 6px', borderBottom: '1px solid #000', textAlign: 'right', whiteSpace: 'nowrap' }}>
        {formatCurrency(item.unit_price, money)}
      </td>
      <td style={{ padding: '4px 6px', borderBottom: '1px solid #000', textAlign: 'right', whiteSpace: 'nowrap' }}>
        {formatCurrency(item.unit_price * item.qty, money)}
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
              {isCorporateInvoice ? 'INVOICE' : 'RECEIPT'}
            </div>
            <div>No: {sale.receipt_no}</div>
            <div>{formatDateTime(sale.created_at)}</div>
            <div>{store.branch_name}</div>
            {print.show_cashier_name && <div>Cashier: {sale.sold_by_name ?? '—'}</div>}
            {print.show_customer_info && sale.customer_name && (
              <div>
                Customer: {sale.customer_name}
                {sale.customer_type ? ` (${customerTypeLabel(sale.customer_type)})` : ''}
              </div>
            )}
          </>
        }
      />

      {showBillTo && (
        <div
          style={{
            display: 'flex',
            gap: 16,
            flexWrap: 'wrap',
            marginTop: 10,
            border: `1px solid ${accent}`,
            borderRadius: 4,
            padding: '7px 10px',
          }}
        >
          <div style={{ minWidth: 180, flex: '1 1 180px' }}>
            <div style={{ fontWeight: 'bold', fontSize: fontSize - 1, letterSpacing: 0.5, marginBottom: 2 }}>
              BILLED TO
            </div>
            <div style={{ fontWeight: 'bold' }}>{sale.company_name || sale.customer_name || 'Walk-in customer'}</div>
            {sale.company_name && sale.customer_name && <div>Attn: {sale.customer_name}</div>}
            {sale.customer_tax_reg_no && <div>Tax Reg No: {sale.customer_tax_reg_no}</div>}
            {sale.customer_type && <div>Buyer type: {customerTypeLabel(sale.customer_type)}</div>}
          </div>
          {sale.delivery_address && (
            <div style={{ minWidth: 180, flex: '1 1 180px' }}>
              <div style={{ fontWeight: 'bold', fontSize: fontSize - 1, letterSpacing: 0.5, marginBottom: 2 }}>
                DELIVER TO
              </div>
              <div style={{ whiteSpace: 'pre-line' }}>{sale.delivery_address}</div>
            </div>
          )}
        </div>
      )}

      {template?.top_notice && (
        <div style={{ fontWeight: 'bold', textAlign: 'center', marginTop: 8 }}>{template.top_notice}</div>
      )}

      {/* Fixed shares, not an auto table: one long item name otherwise pushes the Amount column off
          the paper, which is what reads as a clipped right edge on A4. */}
      <table style={{ width: '100%', tableLayout: 'fixed', borderCollapse: 'collapse', marginTop: 10 }}>
        <colgroup>
          <col style={{ width: '46%' }} />
          <col style={{ width: '10%' }} />
          <col style={{ width: '22%' }} />
          <col style={{ width: '22%' }} />
        </colgroup>
        <thead>
          <tr>
            <th style={{ textAlign: 'left', padding: '4px 6px', borderBottom: `2px solid ${accent}` }}>Item</th>
            <th style={{ textAlign: 'center', padding: '4px 6px', borderBottom: `2px solid ${accent}` }}>Qty</th>
            <th style={{ textAlign: 'right', padding: '4px 6px', borderBottom: `2px solid ${accent}` }}>Unit Price</th>
            <th style={{ textAlign: 'right', padding: '4px 6px', borderBottom: `2px solid ${accent}` }}>Amount</th>
          </tr>
        </thead>
        <tbody>{itemRows}</tbody>
      </table>

      <div className="invoice-totals" style={{ display: 'flex', justifyContent: 'flex-end', marginTop: 12 }}>
        <div style={{ width: 260 }}>
          {line('Subtotal', formatCurrency(sale.subtotal, money))}
          {sale.discount_amount > 0 &&
            line(
              `Discount${sale.discount_type === 'percent' ? ` (${sale.discount_value}%)` : ''}`,
              `-${formatCurrency(sale.discount_amount, money)}`,
            )}
          {sale.dispatch_fee ? line('Dispatch fee', formatCurrency(sale.dispatch_fee, money)) : null}
          <div style={{ borderTop: `1px solid ${accent}`, margin: '4px 0' }} />
          {line('TOTAL', formatCurrency(sale.total, money), true, fontSize + 2)}
        </div>
      </div>

      <div style={{ marginTop: 10 }}>
        <div style={{ fontWeight: 'bold' }}>Payment</div>
        {sale.payments.map((payment, index) => (
          <div key={index}>{line(payment.method, formatCurrency(payment.amount, money))}</div>
        ))}
        {print.show_trade_in_details && sale.trade_ins && sale.trade_ins.length > 0 && (
          <div style={{ marginTop: 8 }}>{tradeInBlock}</div>
        )}
      </div>

      {print.show_warranty_terms && warrantyText && (
        <p style={{ marginTop: 14, fontSize: detailSize }}>{warrantyText}</p>
      )}

      {/* Wraps rather than stretches: a wide bank column used to ride past the paper edge, which is
          the clipping the cashier sees as "the Amount column is missing" on a printed invoice. */}
      <div
        className="invoice-foot"
        style={{
          display: 'flex',
          flexWrap: 'wrap',
          justifyContent: 'space-between',
          alignItems: 'flex-end',
          gap: 16,
          marginTop: 'auto',
          paddingTop: 28,
        }}
      >
        {showBank && (
          <div style={{ border: `1px solid ${accent}`, padding: '6px 8px', fontSize: detailSize, minWidth: 190 }}>
            <div style={{ fontWeight: 'bold', borderBottom: `1px solid ${accent}`, marginBottom: 4, paddingBottom: 2 }}>
              Payment / Bank Details
            </div>
            {bankAccounts.map((account, index) => (
              <div key={index} style={{ marginBottom: 4 }}>
                <div style={{ fontWeight: 'bold' }}>{bankDisplayName(account)}</div>
                {a4BankRows(account).map((row) => (
                  <div key={row.label}>
                    {row.label}: {row.value}
                  </div>
                ))}
              </div>
            ))}
          </div>
        )}
        <div style={{ textAlign: 'center', fontSize: detailSize }}>
          {footerText && <div>{footerText}</div>}
          {showPowered && <div>Powered by UchPOS</div>}
          {(print.show_signature_line || hasAcceptance) && (
            <div style={{ marginTop: 40 }}>
              {sale.customer_signature ? (
                <img
                  src={sale.customer_signature}
                  alt="Customer signature"
                  style={{ height: 52, maxWidth: 200, display: 'block', margin: '0 auto 2px' }}
                />
              ) : (
                signedName && <div style={{ minHeight: 24, lineHeight: '24px' }}>{signedName}</div>
              )}
              <div style={{ width: 200, borderTop: `1px solid ${accent}`, paddingTop: 2 }}>Customer signature</div>
              {(signedName || signedStamp) && (
                <div style={{ width: 200, textAlign: 'left', fontSize: Math.max(fontSize - 2, 8), marginTop: 2 }}>
                  {signedName ? `${signedName}${signedStamp ? ' — ' : ''}` : ''}
                  {signedStamp}
                </div>
              )}
            </div>
          )}
        </div>
        <div style={{ textAlign: 'center', fontSize: detailSize }}>
          {print.show_signature_line && (
            <div style={{ marginTop: 40 }}>
              <div style={{ width: 200, borderTop: `1px solid ${accent}`, paddingTop: 2 }}>Authorised by</div>
            </div>
          )}
          {print.show_qr_code && (
            <div style={{ marginTop: 16, display: 'flex', flexDirection: 'column', alignItems: 'center' }}>
              <QRCodeSVG
                value={receiptRef}
                size={RECEIPT_QR_SIZE_PX.invoice_a4}
                marginSize={QR_QUIET_ZONE_MODULES}
              />
              <div style={{ fontSize: detailSize }}>{sale.receipt_no}</div>
              <div style={{ fontSize: detailSize, marginTop: 2 }}>Scan QR to verify purchase &amp; warranty</div>
            </div>
          )}
        </div>
      </div>
    </div>
  );
}
