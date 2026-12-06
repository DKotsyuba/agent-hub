/** Column sorting shared by the System tables: pure ordering helpers and a per-table sort preference kept in localStorage. */
import { useCallback, useState } from 'react';

/** Direction of one sort. */
export type SortDirection = 'asc' | 'desc';

/** The column a table is ordered by and its direction. */
export interface SortState<K extends string = string> { key: K; dir: SortDirection }

/** A sortable value; `null` marks a missing observation, which always sorts last. */
export type SortValue = string | number | null;

/**
 * The state after a header click: the active column flips its direction; any other column starts in its natural
 * direction (`first`, ascending unless the table says otherwise), so numeric columns open with the largest value.
 */
export function nextSort<K extends string>(current: SortState<K>, key: K, first: Partial<Record<K, SortDirection>> = {}): SortState<K> {
  if (current.key === key) return { key, dir: current.dir === 'asc' ? 'desc' : 'asc' };
  return { key, dir: first[key] ?? 'asc' };
}

/** `aria-sort` of a column header. */
export function ariaSort<K extends string>(state: SortState<K>, key: K): 'ascending' | 'descending' | undefined {
  return state.key === key ? (state.dir === 'asc' ? 'ascending' : 'descending') : undefined;
}

/** Orders a copy of the rows; numbers numerically, text by locale with numeric collation, missing values last in either direction. */
export function sortRows<T, K extends string>(rows: readonly T[], state: SortState<K>, accessors: Record<K, (row: T) => SortValue>, tag = 'en'): T[] {
  const collator = new Intl.Collator(tag, { numeric: true, sensitivity: 'base' });
  const pick = accessors[state.key];
  const sign = state.dir === 'asc' ? 1 : -1;
  return rows.map((row, index) => ({ row, index, value: pick(row) })).sort((a, b) => {
    if (a.value === null || b.value === null) return a.value === b.value ? a.index - b.index : a.value === null ? 1 : -1;
    const order = typeof a.value === 'number' && typeof b.value === 'number' ? a.value - b.value : collator.compare(String(a.value), String(b.value));
    return order * sign || a.index - b.index;
  }).map(item => item.row);
}

/** Key of one table's saved sort. */
const storageKey = (table: string) => 'agent-hub-sort:' + table;

/** Reads a saved sort; an unknown column, direction or unreadable storage gives the fallback. */
export function readSort<K extends string>(table: string, fallback: SortState<K>, allowed: readonly K[], storage?: Pick<Storage, 'getItem'>): SortState<K> {
  try {
    const value = JSON.parse((storage ?? localStorage).getItem(storageKey(table)) ?? 'null') as { key?: unknown; dir?: unknown } | null;
    if (value && allowed.includes(value.key as K) && (value.dir === 'asc' || value.dir === 'desc')) return { key: value.key as K, dir: value.dir };
  } catch { /* Blocked or malformed storage keeps the default order. */ }
  return fallback;
}

/** Saves a sort; without storage the choice lasts for this view only. */
export function writeSort<K extends string>(table: string, state: SortState<K>, storage?: Pick<Storage, 'setItem'>) {
  try { (storage ?? localStorage).setItem(storageKey(table), JSON.stringify(state)); } catch { /* In-memory choice remains. */ }
}

/** The saved sort of one table and a header-click handler that updates and saves it. */
export function usePersistedSort<K extends string>(table: string, fallback: SortState<K>, allowed: readonly K[], first: Partial<Record<K, SortDirection>> = {}) {
  const [state, setState] = useState(() => readSort(table, fallback, allowed));
  const toggle = useCallback((key: K) => setState(current => {
    const next = nextSort(current, key, first);
    writeSort(table, next);
    return next;
  }), [table]);
  return [state, toggle] as const;
}
