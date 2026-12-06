/** Number formats shared by the System tables. */

/** CPU share of one core in percent: one decimal with the locale separator and a non-breaking space before the sign; unknown is a dash. */
export function formatCpu(value: number | null | undefined, tag: string): string {
  if (value === null || value === undefined || !Number.isFinite(value)) return '—';
  return new Intl.NumberFormat(tag, { minimumFractionDigits: 1, maximumFractionDigits: 1 }).format(value) + ' %';
}

/** Formats decimal byte counts, keeping an unknown observation distinct from zero. */
export function bytes(value: number | null, locale: string, compact = false) {
  if (value === null) return '—';
  return new Intl.NumberFormat(locale, {
    style: 'unit', unit: value >= 1e9 ? 'gigabyte' : value >= 1e6 ? 'megabyte' : value >= 1e3 ? 'kilobyte' : 'byte',
    ...(compact ? { maximumSignificantDigits: 3 } : { maximumFractionDigits: 2 }),
  }).format(value / (value >= 1e9 ? 1e9 : value >= 1e6 ? 1e6 : value >= 1e3 ? 1e3 : 1));
}

/** A small rate in two significant digits (0,015 stays 0,015, 0,9 stays 0,9); from 10 up whole numbers read better. */
export function formatRate(value: number, tag: string): string {
  return new Intl.NumberFormat(tag, value >= 10 ? { maximumFractionDigits: 0 } : { maximumSignificantDigits: 2 }).format(value);
}
