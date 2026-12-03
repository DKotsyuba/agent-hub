/** Statistics section: one sidebar entry whose pages are switched by a tab bar above them. */

/** Tab pages in bar order: a stable key and the chrome name. A new statistics page is one entry here. */
export const statisticsTabs = [
  ['speed', 'Model speed'], ['tasks', 'Tasks'],
] as const;
export type StatisticsTab = (typeof statisticsTabs)[number][0];
export const STATISTICS_PATH = '/stats';

/** Former standalone pages; each address moves to its statistics tab. */
export const statisticsLegacy: Readonly<Record<string, StatisticsTab>> = { 'model-speed': 'speed', tasks: 'tasks' };

/** Shareable address of one tab. */
export const statisticsHref = (tab: StatisticsTab) => STATISTICS_PATH + '/' + tab;

/** Name of one tab, or of the section when no tab matches. */
export const statisticsTitle = (tab: string | null) => tab && (statisticsTabs.find(item => item[0] === tab)?.[1]) || 'Statistics';

/**
 * Resolves the first two path segments into the statistics tab they denote.
 * `redirect` is the address the browser should be moved to (unknown suffix, bare `/stats`, former page).
 */
export function statisticsRoute(base: string, selected: string | undefined): { tab: StatisticsTab; redirect: string | null } | null {
  const legacy = Object.hasOwn(statisticsLegacy, base) ? statisticsLegacy[base] : undefined;
  if (legacy) return { tab: legacy, redirect: statisticsHref(legacy) };
  if (base !== 'stats') return null;
  const tab = statisticsTabs.find(item => item[0] === selected)?.[0] ?? 'speed';
  return { tab, redirect: selected === tab ? null : statisticsHref(tab) };
}
