/** Framework-free Tasks tab model: duration text, column sorting, quota periods and outcome breakdowns. */
import { taskPeriodSeconds, type TaskGroup } from '../../domain/src/index.ts';

/** Sortable summary columns; `quota:<period>` addresses one reset-window estimate. */
export type TaskSort = 'model' | 'count' | 'success_rate' | 'wall_s' | 'model_s' | 'tool_s' | 'output_tokens' | 'cost_usd' | 'mean_score'
  | 'tool_calls' | 'rereads' | 'test_reruns_without_edit' | 'shell_reads' | `quota:${string}`;
/** Direction of one sorted column. */
export type TaskDirection = 'asc' | 'desc';
/** One outcome count in the breakdown; `unrated` merges pending and no_signal, which carry no quality signal. */
export type TaskOutcomePart = {
  name: 'accepted_first_pass' | 'accepted_after_rework' | 'reworked' | 'rejected' | 'replaced' | 'failed' | 'implicit_ok' | 'unrated'; count: number;
};

/** Formats seconds as h:mm from one hour and m:ss below it; null is an em dash. */
export function taskDuration(seconds: number | null, units: { s: string; min: string; h: string } = { s: 's', min: 'min', h: 'h' }): string {
  if (seconds === null) return '—';
  const total = Math.round(seconds);
  // Every value carries its unit: an unlabeled "1:28" reads the same as hours:minutes and minutes:seconds.
  if (total < 60) return total + ' ' + units.s;
  if (total < 3600) {
    const minutes = Math.floor(total / 60), rest = total % 60;
    return rest ? minutes + ' ' + units.min + ' ' + rest + ' ' + units.s : minutes + ' ' + units.min;
  }
  const hours = Math.floor(total / 3600), minutes = Math.round((total % 3600) / 60);
  return minutes ? hours + ' ' + units.h + ' ' + minutes + ' ' + units.min : hours + ' ' + units.h;
}

/** Counts, success share and mean score read best largest-first; every other column starts ascending. */
export function defaultTaskDirection(column: TaskSort): TaskDirection {
  return column === 'count' || column === 'success_rate' || column === 'mean_score' ? 'desc' : 'asc';
}

/** Reverses the active column, or applies its default direction when another column is chosen. */
export function toggleTaskSort(column: TaskSort, active?: { column: TaskSort; dir: TaskDirection }): { column: TaskSort; dir: TaskDirection } {
  return active?.column === column ? { column, dir: active.dir === 'asc' ? 'desc' : 'asc' } : { column, dir: defaultTaskDirection(column) };
}

/** The comparable sample of one column, or null when the group has none. */
function sample(group: TaskGroup, column: TaskSort): string | number | null {
  if (column.startsWith('quota:')) return group.quota_pct.find(item => item.period === column.slice(6))?.p50 ?? null;
  switch (column) {
    case 'model': return group.key.model;
    case 'count': return group.count;
    case 'success_rate': return group.success_rate;
    case 'wall_s': return group.dist.wall_s.p50;
    case 'model_s': return group.dist.model_s.p50;
    case 'tool_s': return group.dist.tool_s.p50;
    case 'output_tokens': return group.dist.output_tokens.p50;
    case 'cost_usd': return group.dist.cost_usd.p50;
    case 'mean_score': return group.outcome.mean_score;
    case 'tool_calls': return group.work.tool_calls.p50;
    case 'rereads': return group.work.rereads.p50;
    case 'test_reruns_without_edit': return group.work.test_reruns_without_edit.p50;
    case 'shell_reads': return group.work.shell_reads.p50;
    default: return null;
  }
}

/** Sorts groups by one column with missing samples last in either direction; the group key breaks ties. */
export function sortTaskGroups(groups: readonly TaskGroup[], column: TaskSort, dir: TaskDirection): TaskGroup[] {
  const sign = dir === 'asc' ? 1 : -1;
  /** Every key dimension, so equal samples keep a stable and predictable order. */
  const name = (group: TaskGroup) => JSON.stringify([group.key.model, group.key.provider ?? null, group.key.tier ?? null, group.key.effort ?? null, group.key.harness ?? null]);
  return [...groups].sort((a, b) => {
    const left = sample(a, column), right = sample(b, column);
    if (left === right) return name(a) < name(b) ? -1 : name(a) > name(b) ? 1 : 0;
    if (left === null) return 1;
    if (right === null) return -1;
    return (typeof left === 'string' ? left.localeCompare(right as string) : left - (right as number)) * sign;
  });
}

/** Outcome counts in verdict order; implicit_ok stays apart from the accepted outcomes. */
export function taskOutcomes(outcome: TaskGroup['outcome']): TaskOutcomePart[] {
  return [
    { name: 'accepted_first_pass', count: outcome.accepted_first_pass }, { name: 'accepted_after_rework', count: outcome.accepted_after_rework },
    { name: 'reworked', count: outcome.reworked }, { name: 'rejected', count: outcome.rejected }, { name: 'replaced', count: outcome.replaced },
    { name: 'failed', count: outcome.failed }, { name: 'implicit_ok', count: outcome.implicit_ok }, { name: 'unrated', count: outcome.pending + outcome.no_signal },
  ];
}

/** Reset-window labels with an estimate in at least one group, shortest period first. */
export function taskQuotaPeriods(groups: readonly TaskGroup[]): string[] {
  return [...new Set(groups.flatMap(group => group.quota_pct.map(item => item.period)))]
    .sort((a, b) => taskPeriodSeconds(a) - taskPeriodSeconds(b));
}

/** Describes a reset-window label in its largest whole unit; a label outside the contract is returned as is. */
export function taskPeriod(period: string, labels: { min: string; hour: string; day: string }): string {
  const seconds = taskPeriodSeconds(period);
  if (seconds % 86_400 === 0) return seconds / 86_400 + ' ' + labels.day;
  if (seconds % 3_600 === 0) return seconds / 3_600 + ' ' + labels.hour;
  return seconds < 86_400 ? seconds / 60 + ' ' + labels.min : period;
}
