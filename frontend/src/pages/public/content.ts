import {
  BarChart3,
  Banknote,
  Boxes,
  CreditCard,
  FileSpreadsheet,
  MessageCircle,
  Printer,
  RefreshCw,
  ScanLine,
  Truck,
  Users,
  Bell,
  Wrench,
} from 'lucide-react';

export interface FeatureCard {
  icon: typeof ScanLine;
  title: string;
  body: string;
}

/** The four the hero promises, so `/` and `/features` cannot disagree about them. */
export const HIGHLIGHT_FEATURES: FeatureCard[] = [
  {
    icon: ScanLine,
    title: 'IMEI & Serial Tracking',
    body: 'Track every phone & laptop from intake to sale with full device warranty history.',
  },
  {
    icon: RefreshCw,
    title: 'Offline-First Sync',
    body: 'Sell with zero internet. Auto-syncs to MongoDB when network reconnects.',
  },
  {
    icon: CreditCard,
    title: 'Two-Way Credit Ledger',
    body: 'Track customer installments and vendor items collected with net balance tracking.',
  },
  {
    icon: Wrench,
    title: 'Repairs & Job Tickets',
    body: 'Intake, diagnostics, spare parts deduction, and instant WhatsApp pickup alerts.',
  },
];

export const MORE_FEATURES: FeatureCard[] = [
  {
    icon: Boxes,
    title: 'Multi-branch stock & transfers',
    body: 'Move serialised units between branches and reconcile what left against what arrived.',
  },
  {
    icon: Bell,
    title: 'Low-stock & restock alerts',
    body: 'Per-model thresholds flag what to reorder, then export as a restock list for the supplier.',
  },
  {
    icon: BarChart3,
    title: 'Z-Report & true net profit',
    body: 'Close the day on counted cash, and see gross margin minus repair parts and expenses.',
  },
  {
    icon: Banknote,
    title: 'Expenses & accounting pack',
    body: 'Record money out with its mode of payment, then reconcile it against the ledger.',
  },
  {
    icon: MessageCircle,
    title: 'WhatsApp receipts & reminders',
    body: 'Send the slip and follow up open credit straight from the customer profile.',
  },
  {
    icon: Printer,
    title: 'Barcode & IMEI label printing',
    body: 'Print 80mm and 58mm slips, A4 invoices, or sticker sheets for shelf and device labels.',
  },
  {
    icon: FileSpreadsheet,
    title: 'Excel & Sheets import/export',
    body: 'Bring stock, customers and sales in from a workbook or a shared Google Sheet, and out again.',
  },
  {
    icon: Truck,
    title: 'Delivery riders at checkout',
    body: 'Assign a rider when the sale is rung up and settle the dispatch from the deliveries tab.',
  },
  {
    icon: Users,
    title: 'Staff, shifts & permissions',
    body: 'Cashier, manager and owner roles with drawer shifts and commission on what each one sold.',
  },
];

/**
 * Marketing prices shown to a visitor with no tenant settings yet, so unlike every in-app figure this is a
 * fixed naira string rather than the store's own currency.
 */
export function naira(value: number): string {
  return `₦${value.toLocaleString(undefined)}`;
}
