import type { CustomerType, Sale, SaleItem } from './types';
import { customerTypeLabel } from './customerTypes';
import { localDateKey } from './utils';

/**
 * Mirrors `round2` in db/dexie.ts so the itemized report lands on the same cents as the POS
 * receipts it reconciles against. Kept local so this module stays importable without the
 * database layer.
 */
const r2 = (value: number) => Math.round(value * 100) / 100;

export interface ItemizedRow {
  key: string;
  sale: Sale;
  item: SaleItem;
  qty: number;
  lineTotal: number;
  lineCost: number;
  profit: number;
}

export interface ItemizedFilters {
  fromIso: string;
  toIso: string;
  search: string;
  type: 'all' | SaleItem['type'];
  status: 'all' | Sale['status'];
  cashier: string;
  customerType: 'all' | CustomerType;
}

export interface ItemizedSummary {
  lines: number;
  qty: number;
  receipts: number;
  revenue: number;
  cost: number;
  profit: number;
  marginPct: number;
  /** Discounts given across the receipts represented by the filtered lines. */
  discounts: number;
  /** Dispatch fees carried by those receipts — billed, but never a line item. */
  dispatchFees: number;
  /**
   * What the P&L statement books as gross profit for these receipts before refunds: line
   * revenue after discounts and dispatch, minus the snapshotted cost.
   */
  pnlGrossProfit: number;
}

/** One row per `Sale.items[]` entry, priced from the snapshot on the receipt rather than live stock. */
export function buildItemizedRows(sales: Sale[]): ItemizedRow[] {
  return sales.flatMap((sale) =>
    sale.items.map((item, index) => {
      const qty = item.qty || 0;
      const unitPrice = item.unit_price || 0;
      const unitCost = item.cost_price || 0;
      return {
        key: `${sale.id}:${index}`,
        sale,
        item,
        qty,
        lineTotal: r2(unitPrice * qty),
        lineCost: r2(unitCost * qty),
        profit: r2((unitPrice - unitCost) * qty),
      };
    }),
  );
}

export function filterItemizedRows(rows: ItemizedRow[], filters: ItemizedFilters): ItemizedRow[] {
  const q = filters.search.trim().toLowerCase();
  return rows.filter(({ sale, item }) => {
    if (sale.created_at < filters.fromIso || sale.created_at > filters.toIso) return false;
    if (filters.type !== 'all' && item.type !== filters.type) return false;
    if (filters.status !== 'all' && sale.status !== filters.status) return false;
    if (filters.cashier !== 'all' && (sale.sold_by_name ?? '') !== filters.cashier) return false;
    if (filters.customerType !== 'all' && (sale.customer_type ?? 'walk_in') !== filters.customerType) return false;
    if (!q) return true;
    return `${item.name} ${item.serial_or_sku} ${sale.receipt_no} ${sale.customer_name ?? ''}`.toLowerCase().includes(q);
  });
}

export function summarizeItemizedRows(rows: ItemizedRow[]): ItemizedSummary {
  let revenue = 0;
  let cost = 0;
  let profit = 0;
  let qty = 0;
  let discounts = 0;
  let dispatchFees = 0;
  const receipts = new Map<string, Sale>();
  for (const row of rows) {
    revenue += row.lineTotal;
    cost += row.lineCost;
    profit += row.profit;
    qty += row.qty;
    receipts.set(row.sale.id, row.sale);
  }
  for (const sale of receipts.values()) {
    discounts += sale.discount_amount ?? 0;
    dispatchFees += sale.dispatch_fee ?? 0;
  }
  return {
    lines: rows.length,
    qty,
    receipts: receipts.size,
    revenue: r2(revenue),
    cost: r2(cost),
    profit: r2(profit),
    marginPct: revenue > 0 ? r2((profit / revenue) * 100) : 0,
    discounts: r2(discounts),
    dispatchFees: r2(dispatchFees),
    pnlGrossProfit: r2(revenue - discounts + dispatchFees - cost),
  };
}

/**
 * Spreadsheet-shaped rows with raw numbers, so Excel can sum and formula them. Cost and profit
 * are omitted outright for cashiers — the column never reaches the file.
 */
export function itemizedExportRows(rows: ItemizedRow[], includeCost: boolean): Array<Record<string, string | number>> {
  return rows.map((row) => {
    const sold = new Date(row.sale.created_at);
    const record: Record<string, string | number> = {
      // Local calendar day: the date filter is local too, so UTC would shift late-night sales a day back.
      Date: localDateKey(sold),
      Time: sold.toTimeString().slice(0, 5),
      'Receipt No': row.sale.receipt_no,
      'Item Name': row.item.name,
      Type: row.item.type === 'serialized' ? 'Device' : 'Accessory',
      'IMEI / Serial / SKU': row.item.serial_or_sku,
      Qty: row.qty,
      'Unit Price': r2(row.item.unit_price || 0),
      'Line Total': row.lineTotal,
    };
    if (includeCost) {
      record['Unit Cost'] = r2(row.item.cost_price || 0);
      record['Profit'] = row.profit;
    }
    record['Customer'] = row.sale.customer_name ?? 'Walk-in';
    record['Customer Type'] = customerTypeLabel(row.sale.customer_type ?? 'walk_in');
    record['Cashier'] = row.sale.sold_by_name ?? '';
    record['Status'] = row.sale.status === 'returned' ? 'Returned' : 'Completed';
    return record;
  });
}
