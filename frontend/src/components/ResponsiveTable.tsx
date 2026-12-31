import { useEffect, useState } from 'react';
import type { KeyboardEvent, ReactNode } from 'react';

export function useMediaQuery(query: string): boolean {
  const [matches, setMatches] = useState(
    () => typeof window !== 'undefined' && window.matchMedia(query).matches,
  );

  useEffect(() => {
    const mql = window.matchMedia(query);
    const onChange = (event: MediaQueryListEvent) => setMatches(event.matches);
    setMatches(mql.matches);
    mql.addEventListener('change', onChange);
    return () => mql.removeEventListener('change', onChange);
  }, [query]);

  return matches;
}

/** True below the md breakpoint (768px) — tables render as stacked cards there. */
export function useIsMobile(): boolean {
  return useMediaQuery('(max-width: 767px)');
}

export interface Column<T> {
  key: string;
  header: ReactNode;
  render: (row: T) => ReactNode;
  align?: 'left' | 'right' | 'center';
  nowrap?: boolean;
}

interface ResponsiveTableProps<T> {
  data: T[];
  columns: Column<T>[];
  rowKey: (row: T) => string;
  mobileCard: (row: T) => ReactNode;
  emptyState?: ReactNode;
  minWidth?: string;
  /**
   * Whole-row activation, for the tables where a row is a pointer to a record rather than a set of
   * cells. Left undefined the markup stays exactly what it was, which is what most of the till's
   * tables want.
   */
  onRowClick?: (row: T) => void;
  /**
   * Extra classes for the desktop frame, which is where a table that lives inside a taller card needs a
   * ceiling of its own (`max-h-[340px]`) so the header has something to stay put against. Deliberately not
   * applied to the mobile branch: those cards sit in the page's flow, and a second scroller down there just
   * steals the swipe from the page.
   */
  frameClassName?: string;
}

const ALIGN: Record<NonNullable<Column<unknown>['align']>, string> = {
  left: 'text-left',
  right: 'text-right',
  center: 'text-center',
};

export function ResponsiveTable<T>({
  data,
  columns,
  rowKey,
  mobileCard,
  emptyState,
  minWidth = '760px',
  onRowClick,
  frameClassName,
}: ResponsiveTableProps<T>) {
  const isMobile = useIsMobile();

  if (data.length === 0) {
    return <>{emptyState ?? <div className="py-10 text-center text-sm text-slate-500">No records found</div>}</>;
  }

  /** A row that opens something has to answer to the keyboard too, or it is mouse-only by the back door. */
  function activation(row: T) {
    if (!onRowClick) return {};
    return {
      onClick: () => onRowClick(row),
      onKeyDown: (event: KeyboardEvent) => {
        if (event.key !== 'Enter' && event.key !== ' ') return;
        event.preventDefault();
        onRowClick(row);
      },
      tabIndex: 0,
    };
  }

  if (isMobile) {
    return (
      <div className="space-y-3">
        {data.map((row) => (
          <div
            key={rowKey(row)}
            className={`card p-4${onRowClick ? ' cursor-pointer transition-colors hover:border-navy-500' : ''}`}
            {...activation(row)}
          >
            {mobileCard(row)}
          </div>
        ))}
      </div>
    );
  }

  return (
    <div
      className={`table-frame -mx-4 px-4 sm:mx-0 sm:px-0${frameClassName ? ` ${frameClassName}` : ''}`}
    >
      <table
        className="sticky-first-col w-full border-separate border-spacing-0"
        style={{ minWidth }}
      >
        <thead>
          <tr>
            {columns.map((column) => (
              <th
                key={column.key}
                className={`th ${ALIGN[column.align ?? 'left']} ${column.nowrap ? 'whitespace-nowrap' : ''}`}
              >
                {column.header}
              </th>
            ))}
          </tr>
        </thead>
        <tbody>
          {data.map((row) => (
            <tr
              key={rowKey(row)}
              className={`hover:bg-navy-800${onRowClick ? ' cursor-pointer focus-visible:outline focus-visible:outline-2 focus-visible:outline-emerald-500' : ''}`}
              {...activation(row)}
            >
              {columns.map((column) => (
                <td
                  key={column.key}
                  className={`td ${ALIGN[column.align ?? 'left']} ${column.nowrap ? 'whitespace-nowrap' : ''} ${
                    column.align === 'right' ? 'tabular-nums' : ''
                  }`}
                >
                  {column.render(row)}
                </td>
              ))}
            </tr>
          ))}
        </tbody>
      </table>
    </div>
  );
}