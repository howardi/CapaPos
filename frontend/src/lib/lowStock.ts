import { useLiveQuery } from 'dexie-react-hooks';
import { db } from '../db/dexie';
import type { Product, SerializedUnit, StoreSettings } from './types';

export type StockStatus = 'low' | 'out';

export interface LowStockAlert {
  key: string;
  kind: 'accessory' | 'model';
  name: string;
  detail: string;
  product_id?: string;
  model_key?: string;
  category?: string;
  branch_id: string;
  qty_on_hand: number;
  threshold: number;
  suggested_qty: number;
  status: StockStatus;
}

export function unitModelKey(unit: Pick<SerializedUnit, 'brand' | 'model' | 'storage'>): string {
  const storage = unit.storage ? ` ${unit.storage}` : '';
  return `${unit.brand} ${unit.model}${storage}`.trim();
}

export function modelStockThreshold(settings: StoreSettings, modelKey: string): number {
  const overrides = settings.model_stock_thresholds ?? {};
  return overrides[modelKey] ?? settings.min_model_stock ?? 2;
}

export function computeLowStockAlerts(
  products: Product[],
  units: SerializedUnit[],
  settings: StoreSettings,
  branchId = settings.branch_id,
): LowStockAlert[] {
  const alerts: LowStockAlert[] = [];

  for (const p of products) {
    if (p.branch_id !== branchId) continue;
    const qty = Number.isFinite(Number(p.quantity_on_hand)) ? Number(p.quantity_on_hand) : 0;
    const reorder = Number.isFinite(Number(p.reorder_level)) ? Number(p.reorder_level) : 0;
    if (qty > reorder) continue;
    const target = p.target_stock_level ?? reorder * 2;
    alerts.push({
      key: `p-${p.id}`,
      kind: 'accessory',
      name: p.name,
      detail: p.sku,
      product_id: p.id,
      category: p.category,
      branch_id: p.branch_id,
      qty_on_hand: qty,
      threshold: reorder,
      suggested_qty: Math.max(target - qty, reorder),
      status: qty === 0 ? 'out' : 'low',
    });
  }

  // Serialized: group by model + storage + branch, count saleable units.
  const groups = new Map<string, { available: number; present: number; branchId: string }>();
  for (const u of units) {
    if (u.branch_id !== branchId) continue;
    const key = unitModelKey(u);
    const g = groups.get(key) ?? { available: 0, present: 0, branchId: u.branch_id };
    if (u.status === 'in_stock') g.available += 1;
    if (u.status === 'in_stock' || u.status === 'sold' || u.status === 'damaged') g.present += 1;
    groups.set(key, g);
  }
  for (const [key, g] of groups) {
    if (g.present === 0) continue;
    const threshold = modelStockThreshold(settings, key);
    if (g.available >= threshold) continue;
    alerts.push({
      key: `m-${key}`,
      kind: 'model',
      name: key,
      detail: `${g.available} unit${g.available === 1 ? '' : 's'} left`,
      model_key: key,
      branch_id: g.branchId,
      qty_on_hand: g.available,
      threshold,
      suggested_qty: Math.max(threshold - g.available, 0),
      status: g.available === 0 ? 'out' : 'low',
    });
  }

  return alerts.sort((a, b) => {
    if (a.status !== b.status) return a.status === 'out' ? -1 : 1;
    return a.name.localeCompare(b.name);
  });
}

export function useLowStockAlerts(): LowStockAlert[] {
  const products = useLiveQuery(() => db.products.toArray(), [], []);
  const units = useLiveQuery(() => db.serialized_units.toArray(), [], []);
  const settings = useLiveQuery(() => db.settings.toArray(), [], []);
  if (!products || !units || !settings || settings.length === 0) return [];
  return computeLowStockAlerts(products, units, settings[0]);
}
