/** Shared shadcn table pieces of the System tab: sortable column headers, the collector table and a thin proportion bar. */
import type { ReactNode } from 'react';
import { ArrowDown, ArrowUp, ArrowUpDown } from 'lucide-react';
import { Button } from '../components/ui/button';
import { Table, TableBody, TableHead, TableHeader, TableRow } from '../components/ui/table';
import { cn } from '../lib/utils';
import { ariaSort, type SortState } from './sort';
import { useWebText } from './ui';

/** One column of a collector table; `key` is also the sort key when the column is sortable. */
export interface TableColumn<K extends string = string> { key: K; label: string; numeric?: boolean; sortable?: boolean; className?: string; srOnly?: boolean }

/** The button inside a sortable header: its arrow shows the active direction; the header itself carries `aria-sort`. */
export function SortButton({ children, direction, onClick }: { children: ReactNode; direction: 'ascending' | 'descending' | undefined; onClick: () => void }) {
  const Icon = direction === 'ascending' ? ArrowUp : direction === 'descending' ? ArrowDown : ArrowUpDown;
  return <Button type="button" variant="ghost" size="sm" className="sort-button" data-sorted={direction ? '' : undefined} onClick={onClick}>
    {children}<Icon size={13} aria-hidden="true" />
  </Button>;
}

/** A column header whose button orders the table by that column and reports the order through `aria-sort`. */
export function SortHead<K extends string>({ column, state, onSort }: { column: TableColumn<K>; state: SortState<K>; onSort: (key: K) => void }) {
  const { label } = useWebText();
  const direction = ariaSort(state, column.key);
  return <TableHead scope="col" aria-sort={direction} className={cn('sort-head', column.numeric && 'num-head', column.className)}>
    <SortButton direction={direction} onClick={() => onSort(column.key)}>{label(column.label)}</SortButton>
  </TableHead>;
}

/** A shadcn table inside a horizontally scrolling card; `sort` makes the sortable columns header buttons. */
export function CollectorTable<K extends string>({ columns, sort, onSort, children, className }: {
  columns: readonly TableColumn[]; sort?: SortState<K>; onSort?: (key: K) => void; children: ReactNode; className?: string;
}) {
  const { label } = useWebText();
  return <div className="collector-table"><Table className={className}>
    <TableHeader><TableRow>{columns.map(column => sort && onSort && column.sortable
      ? <SortHead key={column.key} column={column as TableColumn<K>} state={sort} onSort={onSort} />
      : <TableHead key={column.key} scope="col" className={cn(column.numeric && 'num-head', column.className)}>{column.srOnly ? <span className="sr-only">{label(column.label)}</span> : label(column.label)}</TableHead>)}</TableRow></TableHeader>
    <TableBody>{children}</TableBody>
  </Table></div>;
}

/** A thin bar showing `share` (0..1) of the largest sibling next to a value. */
export function SizeBar({ share, title }: { share: number; title?: string }) {
  return <span className="size-bar" aria-hidden="true" title={title}><span style={{ width: (share * 100).toFixed(1) + '%' }} /></span>;
}
