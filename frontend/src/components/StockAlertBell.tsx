import { useState } from 'react';
import { Link } from 'react-router-dom';
import { Bell } from 'lucide-react';
import type { Product } from '../lib/types';

interface StockAlertBellProps {
  products: Product[];
}

export function StockAlertBell({ products }: StockAlertBellProps) {
  const [open, setOpen] = useState(false);

  return (
    <div className="relative">
      <button
        className="relative rounded-lg p-2 text-slate-400 transition-colors hover:bg-navy-800 hover:text-slate-200"
        onClick={() => setOpen((current) => !current)}
        aria-label="Stock alerts"
        title="Stock alerts"
      >
        <Bell className="h-5 w-5" />
        {products.length > 0 && (
          <span className="absolute -right-0.5 -top-0.5 flex h-4 min-w-4 items-center justify-center rounded-full bg-amber-500 px-1 text-[10px] font-bold text-navy-950">
            {products.length > 99 ? '99+' : products.length}
          </span>
        )}
      </button>

      {open && (
        <>
          <div className="fixed inset-0 z-40" onClick={() => setOpen(false)} />
          <div className="absolute right-0 top-full z-50 mt-2 w-80 overflow-hidden rounded-xl border border-navy-600 bg-navy-850 shadow-2xl">
            <div className="border-b border-navy-700 px-4 py-2.5 text-xs font-semibold uppercase tracking-wide text-slate-400">
              Stock Alerts {products.length > 0 && <span className="text-amber-300">({products.length})</span>}
            </div>
            {products.length === 0 ? (
              <p className="px-4 py-6 text-center text-xs text-slate-500">All accessories are sufficiently stocked.</p>
            ) : (
              <ul className="max-h-80 overflow-y-auto">
                {products.map((product) => (
                  <li key={product.id} className="border-b border-navy-700/50 last:border-0">
                    <Link
                      to="/inventory"
                      onClick={() => setOpen(false)}
                      className="flex items-center justify-between gap-3 px-4 py-2.5 transition-colors hover:bg-navy-800"
                    >
                      <div className="min-w-0">
                        <div className="truncate text-xs font-medium text-slate-200">{product.name}</div>
                        <div className="text-[10px] text-slate-500">
                          SKU {product.sku} • reorder at {product.reorder_level}
                        </div>
                      </div>
                      <span
                        className={`badge shrink-0 ${
                          product.quantity_on_hand === 0 ? 'bg-red-500/15 text-red-300' : 'bg-amber-500/15 text-amber-300'
                        }`}
                      >
                        {product.quantity_on_hand} left
                      </span>
                    </Link>
                  </li>
                ))}
              </ul>
            )}
          </div>
        </>
      )}
    </div>
  );
}
