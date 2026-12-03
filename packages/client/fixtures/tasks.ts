/** Deterministic task statistics for the explicit fixture mode and render tests. */
import { type ApiRequest, type Observation, type TaskDistribution, type TaskGroup, type TaskOutcomeCounts, type TaskQuota, type TaskStats } from '../../domain/src/index.ts';
import type { FixtureScenario } from './catalog.ts';

/** The task summary request served here. */
type Query = Extract<NonNullable<ApiRequest>, { route: 'tasks' }>;
/** A group as Agent Stats sends it: the contract shape with quota estimates still keyed by reset-window label. */
export type WireTaskGroup = Omit<TaskGroup, 'quota_pct'> & { quota_pct: Record<string, Omit<TaskQuota, 'period'>> };
/** A summary as Agent Stats sends it, with wire-form groups. */
export type WireTaskStats = Omit<TaskStats, 'groups'> & { groups: WireTaskGroup[] };

/** Window lengths in milliseconds, echoed back as the window start. */
const WINDOW_MS = { '24h': 86_400_000, '7d': 604_800_000, '30d': 2_592_000_000, '90d': 7_776_000_000, '365d': 31_536_000_000 } as const;

/** One model's samples: times in seconds, tokens and cost per task, quota estimates keyed by reset-window label. */
interface Sample {
  model: string; provider: string | null; harness: 'claude-code' | 'codex' | 'opencode'; effort: string | null; tier: 'S' | 'A' | 'B' | 'C' | 'D' | 'E' | 'F' | null;
  count: number; succeeded: number; failed: number; cancelled: number; lost: number;
  wall: number; model_s: number; tool_s: number; output: number; reasoning: number; cost: number | null; priced: number;
  /** Reset-window label, then the median share in percent, the median relative error (null when unvalidated) and whether it is an upper bound. */
  quota: Record<string, [number, number | null, boolean?]>;
  outcome: TaskOutcomeCounts;
  /** Medians of tool calls, rereads, test reruns without edit and shell reads; null means the harness has no such metric. */
  work: [number, number, number, number | null];
}

/** Outcome counts with the contract's scores: 1 for a first-pass acceptance, 0.5 after rework, 0 otherwise. */
function verdicts(units: number, first: number, after: number, reworked: number, rejected: number, replaced: number, failed: number, implicit: number, pending: number, silent: number): TaskOutcomeCounts {
  const rated = first + after + reworked + rejected + replaced + failed;
  return { units, rated, accepted_first_pass: first, accepted_after_rework: after, reworked, rejected, replaced, failed,
    implicit_ok: implicit, pending, no_signal: silent, mean_score: rated ? (first + (after + reworked) * 0.5) / rated : null };
}

/** Five models covering a rated, an unpriced, an untiered, an unrated and an empty group. */
const SAMPLES: Sample[] = [
  { model: 'glm-5.4', provider: 'zai', harness: 'claude-code', effort: 'low', tier: 'C', count: 41, succeeded: 35, failed: 4, cancelled: 1, lost: 1,
    wall: 410.2, model_s: 980, tool_s: 610, output: 50_000, reasoning: 12_000, cost: 0.31, priced: 39,
    quota: { '5h': [1.2, 0.31], '7d': [3.4, 0.28] }, outcome: verdicts(33, 12, 2, 3, 2, 1, 1, 7, 3, 2), work: [71, 3, 0, 1] },
  { model: 'claude-sonnet-5-5', provider: 'Anthropic', harness: 'claude-code', effort: 'high', tier: 'B', count: 27, succeeded: 25, failed: 2, cancelled: 0, lost: 0,
    wall: 1520, model_s: 1100, tool_s: 300, output: 84_000, reasoning: 31_000, cost: 1.84, priced: 27,
    quota: {}, outcome: verdicts(25, 11, 1, 1, 3, 0, 2, 5, 1, 1), work: [64, 2, 1, 0] },
  { model: 'gpt-6.2-sol', provider: 'OpenAI', harness: 'codex', effort: null, tier: null, count: 14, succeeded: 11, failed: 2, cancelled: 0, lost: 1,
    wall: 290, model_s: 240, tool_s: 40, output: 21_000, reasoning: 0, cost: null, priced: 0,
    quota: { '7d': [6.1, 0.22, true] }, outcome: verdicts(14, 4, 0, 1, 1, 0, 0, 2, 4, 2), work: [38, 0, 2, null] },
  { model: 'claude-haiku-5-5', provider: 'Anthropic', harness: 'claude-code', effort: 'medium', tier: 'F', count: 9, succeeded: 9, failed: 0, cancelled: 0, lost: 0,
    wall: 95, model_s: 60, tool_s: 20, output: 12_000, reasoning: 0, cost: 0.04, priced: 9,
    quota: { '5h': [0.4, null] }, outcome: verdicts(9, 0, 0, 0, 0, 0, 0, 3, 4, 2), work: [12, 1, 0, 2] },
  { model: 'claude-opus-5', provider: 'Anthropic', harness: 'claude-code', effort: null, tier: null, count: 0, succeeded: 0, failed: 0, cancelled: 0, lost: 0,
    wall: 0, model_s: 0, tool_s: 0, output: 0, reasoning: 0, cost: null, priced: 0, quota: {}, outcome: verdicts(0, 0, 0, 0, 0, 0, 0, 0, 0, 0), work: [0, 0, 0, 0] },
];

/** A sample distribution with a fixed spread, or the all-null shape Agent Stats sends without samples. */
function spread(count: number, p50: number, low = 0.4, high = 2.2): TaskDistribution {
  return count ? { count, mean: p50 * 1.15, p10: p50 * low, p50, p90: p50 * high } : { count, mean: null, p10: null, p50: null, p90: null };
}

/** Builds the group key for one grouping; dimensions outside it are omitted as in the contract. */
function key(sample: Sample, grouping: TaskStats['group_by']): TaskGroup['key'] {
  const { model, provider, effort, tier, harness } = sample;
  switch (grouping) {
    case 'model+tier': return { model, tier };
    case 'model+effort': return { model, effort };
    case 'provider+model': return { model, provider };
    case 'harness+model': return { model, harness };
    default: return { model };
  }
}

/** Groups the sample models by one dimension; `folded` marks the 90- and 365-day windows, where Stats keeps no medians. */
export function fixtureTaskGroups(grouping: TaskStats['group_by'], folded = false): WireTaskGroup[] {
  /** Sample count and median of one work metric. */
  const median = (n: number, value: number | null) => ({ n, p50: folded || value === null ? null : value });
  return SAMPLES.map(sample => {
    const eligible = sample.count - sample.cancelled;
    return {
      key: key(sample, grouping),
      count: sample.count,
      status: { succeeded: sample.succeeded, failed: sample.failed, timed_out: 0, cancelled: sample.cancelled, lost: sample.lost },
      success_rate: eligible ? sample.succeeded / eligible : null,
      dist: {
        wall_s: spread(sample.count, sample.wall, 0.3, 2.4), model_s: spread(sample.count, sample.model_s, 0.4, 2), tool_s: spread(sample.count, sample.tool_s, 0.2, 2.6),
        idle_s: spread(sample.count, sample.wall * 0.05, 0.1, 2), api_s: spread(sample.count, sample.model_s * 0.9, 0.4, 2),
        input_tokens: spread(sample.count, 180_000, 0.5, 2), output_tokens: spread(sample.count, sample.output, 0.5, 2),
        reasoning_tokens: spread(sample.reasoning ? sample.count : 0, sample.reasoning, 0.4, 2), cache_read_tokens: spread(sample.count, 1_200_000, 0.5, 1.8),
        model_calls: spread(sample.count, 48, 0.5, 2), tool_calls: spread(sample.count, sample.work[0], 0.5, 2),
        cost_usd: spread(sample.priced, sample.cost ?? 0, 0.5, 2),
      },
      priced: sample.priced, cost_usd_total: sample.cost === null ? null : sample.cost * sample.priced,
      quota_pct: Object.fromEntries(Object.entries(sample.quota).map(([period, [p50, error, upper]]) => [period, {
        tasks: sample.count, mean: p50 * 1.1, p10: p50 * 0.6, p50, p90: p50 * 1.9, basis: 'usd', cycles_min: 6,
        validation_n: error === null ? null : Math.max(1, Math.round(sample.count / 3)), median_rel_error: error, upper_bound: Boolean(upper),
      }])),
      outcome: sample.outcome,
      work: {
        tool_calls: median(sample.count, sample.work[0]), rereads: median(sample.count, sample.work[1]),
        test_reruns_without_edit: median(sample.count, sample.work[2]), shell_reads: median(sample.work[3] === null ? 0 : sample.count, sample.work[3]),
      },
    };
  });
}

/** Projects the fixture scenario through the task summary contract with matching request echoes. */
export function fixtureTasks(query: Query, scenario: FixtureScenario, clockMs: number): { data: WireTaskStats | null; observations: Observation[] } {
  const outcome: Observation['outcome'] = scenario === 'empty' ? 'missing' : scenario === 'unavailable' || scenario === 'incompatible' ? scenario : 'ok';
  const observations: Observation[] = [{ source: 'stats', outcome, producerAtMs: null, observedAtMs: clockMs }];
  const folded = query.window === '90d' || query.window === '365d';
  if (outcome === 'unavailable' || outcome === 'incompatible') return { data: null, observations };
  return { observations, data: {
    window: query.window, group_by: query.group_by,
    window_start_unix_ns: String(BigInt(Math.max(0, clockMs - WINDOW_MS[query.window])) * 1_000_000n),
    percentile_method: folded ? 'log_buckets_1pct' : 'exact', outcome_rules: 1, metrics_versions: [1],
    groups: outcome === 'missing' ? [] : fixtureTaskGroups(query.group_by, folded),
  } };
}
