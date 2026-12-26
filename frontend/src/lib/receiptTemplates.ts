import type { ReceiptTemplate } from './types';
import { nowIso } from './utils';

export function builtInTemplates(): ReceiptTemplate[] {
  const ts = nowIso();
  const base = {
    top_notice: '',
    warranty_box: '',
    footer_note: '',
    is_default: false,
    built_in: true as const,
    created_at: ts,
    updated_at: ts,
  };
  return [
    {
      ...base,
      id: 'builtin-classic-compact',
      name: 'Classic Compact',
      paper_size: '80mm',
      header_alignment: 'center',
      font_style: 'mono',
      font_scale: 'Compact',
      margin_mm: 3,
      accent_color: '#000000',
      show_logo: false,
      show_tagline: false,
      show_address: true,
      show_phone: true,
      show_email: false,
      show_website_or_social: false,
      show_tax_reg_no: false,
      show_cashier_name: true,
      show_customer_info: false,
      show_imei_and_serial: true,
      show_trade_in_details: true,
      show_warranty_terms: true,
      show_bank_details: false,
      show_qr_code: false,
      show_signature_line: false,
      show_powered_by: true,
    },
    {
      ...base,
      id: 'builtin-modern-retail',
      name: 'Modern Retail',
      paper_size: '80mm',
      header_alignment: 'split',
      font_style: 'sans',
      font_scale: 'Normal',
      margin_mm: 4,
      accent_color: '#000000',
      show_logo: true,
      show_tagline: true,
      show_address: true,
      show_phone: true,
      show_email: true,
      show_website_or_social: true,
      show_tax_reg_no: false,
      show_cashier_name: true,
      show_customer_info: true,
      show_imei_and_serial: true,
      show_trade_in_details: true,
      show_warranty_terms: true,
      show_bank_details: false,
      show_qr_code: true,
      show_signature_line: false,
      show_powered_by: true,
    },
    {
      ...base,
      id: 'builtin-corporate-a4',
      name: 'Corporate A4 Invoice',
      paper_size: 'A4',
      header_alignment: 'split',
      font_style: 'serif',
      font_scale: 'Normal',
      margin_mm: 8,
      accent_color: '#1e3a5f',
      show_logo: true,
      show_tagline: true,
      show_address: true,
      show_phone: true,
      show_email: true,
      show_website_or_social: true,
      show_tax_reg_no: true,
      show_cashier_name: true,
      show_customer_info: true,
      show_imei_and_serial: true,
      show_trade_in_details: true,
      show_warranty_terms: true,
      show_bank_details: true,
      show_qr_code: true,
      show_signature_line: true,
      show_powered_by: true,
    },
  ];
}

export function allTemplates(settings: { receipt_templates?: ReceiptTemplate[] }): ReceiptTemplate[] {
  return settings.receipt_templates ?? [];
}

export function defaultTemplate(settings: { receipt_templates?: ReceiptTemplate[] }): ReceiptTemplate | undefined {
  return (settings.receipt_templates ?? []).find((template) => template.is_default);
}