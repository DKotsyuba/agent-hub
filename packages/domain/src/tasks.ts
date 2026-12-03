/** Agent Stats v1 task statistics, shared by the server, fixtures and browser. */
import { array, bool, count, invalid, matching, nullable, number, object, oneOf, optional, text, type Decoded } from './schema.ts';
import { statsLabel } from './model-speed.ts';

/** Rolling windows accepted by the task summary operation. */
export const taskWindow = oneOf('24h', '7d', '30d', '90d', '365d');
/** Dimensions supported by the task summary operation. */
export const taskGrouping = oneOf('model', 'model+tier', 'model+effort', 'provider+model', 'harness+model');
/** Task complexity letters; S is the hardest and F the easiest. */
export const taskTier = oneOf('S', 'A', 'B', 'C', 'D', 'E', 'F');
/** Runtime families whose task records Agent Stats stores. */
const harness = oneOf('claude-code', 'codex', 'opencode');
/** Length of one quota reset-window label (`5h`, `7d`, `<n>s`) in seconds; an unknown label sorts last. */
export function taskPeriodSeconds(period: string): number {
  return period === '5h' ? 18_000 : period === '7d' ? 604_800 : /^[1-9][0-9]{0,8}s$/.test(period) ? Number(period.slice(0, -1)) : Number.MAX_SAFE_INTEGER;
}
/** True for an absent or memberless value, which stands in for a measurement without samples. */
function bare(value: unknown): boolean {
  return value == null || typeof value === 'object' && !Object.keys(value).length;
}
/** Reads an optional block, substituting `fallback` when the value is omitted or empty. */
function lenient<T>(decode: (value: unknown, path?: string) => T, fallback: T) {
  return (value: unknown, path = '$'): T => bare(value) ? fallback : decode(value, path);
}
/** A nullable statistic that an omitted field also reports as unknown. */
const statistic = lenient(nullable(number), null);

const distributionFields = object({ count, mean: statistic, p10: statistic, p50: statistic, p90: statistic });
/** Per-record distribution of one metric; every statistic is null when there is no sample. */
export type TaskDistribution = Decoded<typeof distributionFields>;
const distribution = lenient(distributionFields, { count: 0, mean: null, p10: null, p50: null, p90: null });

/** Per-record distributions; times are in seconds and every metric has its own sample count. */
export const taskDist = object({
  wall_s: distribution, model_s: distribution, tool_s: distribution, idle_s: distribution, api_s: distribution, input_tokens: distribution,
  output_tokens: distribution, reasoning_tokens: distribution, cache_read_tokens: distribution, model_calls: distribution, tool_calls: distribution, cost_usd: distribution,
});
export type TaskDist = Decoded<typeof taskDist>;

const medianFields = object({ n: count, p50: statistic });
/** Sample count and median of one work metric; the median is null beyond 30 days. */
export type TaskMedian = Decoded<typeof medianFields>;
const median = lenient(medianFields, { n: 0, p50: null });
/** Medians of the work-quality metrics the Tasks page shows; other metrics of the contract are ignored. */
export const taskWork = object({ tool_calls: median, rereads: median, test_reruns_without_edit: median, shell_reads: median });
export type TaskWork = Decoded<typeof taskWork>;

/** Terminal status counts; cancelled tasks leave the success-rate denominator. */
const statusCounts = object({ succeeded: count, failed: count, timed_out: count, cancelled: count, lost: count });
export type TaskStatusCounts = Decoded<typeof statusCounts>;

const outcomeFields = object({
  units: count, rated: count, accepted_first_pass: count, accepted_after_rework: count, reworked: count, rejected: count, replaced: count, failed: count,
  implicit_ok: count, pending: count, no_signal: count, mean_score: statistic,
});
/** Unit counts by outcome; mean_score covers rated units only and is null without them. */
export type TaskOutcomeCounts = Decoded<typeof outcomeFields>;
const noOutcome: TaskOutcomeCounts = {
  units: 0, rated: 0, accepted_first_pass: 0, accepted_after_rework: 0, reworked: 0, rejected: 0, replaced: 0, failed: 0, implicit_ok: 0, pending: 0, no_signal: 0, mean_score: null,
};

const quotaFields = object({
  tasks: count, mean: statistic, p10: statistic, p50: statistic, p90: statistic, basis: optional(nullable(text)),
  cycles_min: optional(nullable(count)), validation_n: optional(nullable(count)), median_rel_error: optional(nullable(number)), upper_bound: optional(bool),
});
/** Estimated share of one reset window that a task consumes, in percent of the window. */
export type TaskQuota = Decoded<typeof quotaFields> & { period: string };
/** Reads the estimates in ascending period length: keyed by reset-window label on the wire, or already decoded with a `period` field. */
const quota = (value: unknown, path = '$'): TaskQuota[] => {
  /** Entries as `[label, fields]`, from either form; the decoded form lets the server re-validate its own output. */
  const entries: [string, unknown][] = Array.isArray(value)
    ? value.map((item: unknown, index: number) => {
      const period = typeof item === 'object' && item !== null ? (item as { period?: unknown }).period : undefined;
      if (typeof period !== 'string') return invalid(path + '.' + index, 'reset-window label');
      return [period, item];
    })
    : value !== null && typeof value === 'object' ? Object.entries(value) : invalid(path, 'object');
  return entries.map(([period, item]) => ({ period, ...quotaFields(item, path + '.' + period) }))
    .sort((a, b) => taskPeriodSeconds(a.period) - taskPeriodSeconds(b.period));
};

/** One group of task records; an unknown tier, effort or provider is explicitly null. */
export const taskGroup = object({
  key: object({
    model: statsLabel, tier: optional(nullable(taskTier)), effort: optional(nullable(statsLabel)), provider: optional(nullable(statsLabel)), harness: optional(nullable(harness)),
  }),
  count, status: statusCounts, success_rate: nullable(number), dist: lenient(taskDist, taskDist({})),
  priced: optional(count), cost_usd_total: optional(nullable(number)),
  quota_pct: lenient(quota, []), outcome: lenient(outcomeFields, noOutcome), work: lenient(taskWork, taskWork({})),
});
export type TaskGroup = Decoded<typeof taskGroup>;

/** Grouped task summary. percentile_method says whether quantiles are exact or read from 1 % log buckets. */
export const taskStats = object({
  window: taskWindow, group_by: taskGrouping,
  window_start_unix_ns: optional(matching(/(?:0|[1-9][0-9]{0,18})/, 'decimal epoch nanoseconds')),
  percentile_method: optional(matching(/[a-z][a-z0-9_]{0,31}/, 'percentile method')),
  outcome_rules: optional(count), metrics_versions: optional(array(count)), groups: array(taskGroup),
});
export type TaskStats = Decoded<typeof taskStats>;
