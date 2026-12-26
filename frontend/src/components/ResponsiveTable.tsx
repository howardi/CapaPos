import { useEffect, useState } from 'react';
import type { ReactNode } from 'react';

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
}: ResponsiveTableProps<T>) {
  const isMobile = useIsMobile();

  if (data.length === 0) {
    return <>{emptyState ?? <div className="py-10 text-center text-sm text-slate-500">No records found</div>}</>;
  }

  if (isMobile) {
    return (
      <div className="space-y-3">
        {data.map((row) => (
          <div key={rowKey(row)} className="card p-4">
            {mobileCard(row)}
          </div>
        ))}
      </div>
    );
  }

  return (
    <div className="-mx-4 overflow-x-auto px-4 sm:mx-0 sm:px-0">
      <table
        className="sticky-first-col w-full border-separate border-spacing-0"
        style={{ minWidth }}
      >
        <thead>
          <tr>
            {columns.map((column) => (
              <th
                key={column.key}
                className={`th sticky top-[57px] z-10 bg-navy-850 ${ALIGN[column.align ?? 'left']} ${
                  column.nowrap ? 'whitespace-nowrap' : ''
                }`}
              >
                {column.header}
              </th>
            ))}
          </tr>
        </thead>
        <tbody>
          {data.map((row) => (
            <tr key={rowKey(row)} className="hover:bg-navy-800/40">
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