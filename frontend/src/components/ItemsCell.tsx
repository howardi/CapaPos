import { ChevronDown } from 'lucide-react';
import { moreLabel, summarizeItems, toggleItemsCell } from '../lib/orderItems';
import type { SaleItem } from '../lib/types';

interface ItemsCellProps {
  items: SaleItem[];
  open: boolean;
  onToggle: () => void;
  /**
   * Mobile cards have no column to keep level, so they name the count instead of the first item —
   * "3 items" survives a thumb-width screen where "1× Anker Nano II 65W…" does not.
   */
  narrow?: boolean;
  align?: 'left' | 'right';
}

/**
 * A sale's items inside one row of fixed height.
 *
 * Multi-line item cells are what makes a receipt list unreadable: every row grows to whichever order
 * happened to carry six accessories, and the eye loses the column it was scanning down. Collapsing to
 * a single line — and to no button at all when there is only one item — keeps the rows uniform without
 * hiding anything, since the whole list is one tap away and search already matches every line.
 */
export function ItemsCell({ items, open, onToggle, narrow = false, align = 'left' }: ItemsCellProps) {
  const summary = summarizeItems(items);
  if (summary.lines.length === 0) return <span className="text-xs text-slate-500">—</span>;

  if (!summary.collapsible) {
    return <div className="truncate text-xs text-slate-400">{summary.lead}</div>;
  }

  return (
    <div className={`flex min-w-0 flex-col gap-1 ${align === 'right' ? 'items-end' : 'items-start'}`}>
      <button
        type="button"
        aria-expanded={open}
        title={open ? 'Hide the item list' : 'Show every item on this receipt'}
        onClick={(event) => toggleItemsCell(event, onToggle)}
        className="inline-flex max-w-[240px] items-center gap-1.5 rounded-lg border border-navy-600 bg-navy-800 px-2 py-0.5 text-[11px] font-medium text-slate-300 transition-colors hover:border-emerald-500/60 hover:text-emerald-300"
      >
        <span className="min-w-0 truncate">{narrow ? summary.countLabel : summary.lead}</span>
        <span className="shrink-0 text-slate-500">
          {open ? 'Hide' : narrow ? null : moreLabel(summary.hidden)}
        </span>
        <ChevronDown className={`h-3.5 w-3.5 shrink-0 transition-transform ${open ? 'rotate-180' : ''}`} />
      </button>
      {open && (
        <ul className="space-y-0.5 rounded-lg border border-navy-700 bg-navy-800/60 p-1.5 text-left">
          {summary.lines.map((line, index) => (
            <li key={index} className="text-xs text-slate-300">
              {line}
            </li>
          ))}
        </ul>
      )}
    </div>
  );
}
