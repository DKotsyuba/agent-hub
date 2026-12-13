/** Native subagent trees of one Run execution (Run 0.39.6 `subagents`) and their web projection. */
import { array, bool, count, invalid, matching, nullable, number, object, oneOf, optional, text, type Decoded, type Decoder } from './schema.ts';

/** Opaque Run subagent identity; native thread, tool-use and task ids are never exposed by Run. */
export const subagentId = matching(/sa-[A-Za-z0-9_-]{1,120}/, 'subagent ID');

/** Upper bound of tree rows in one read; Run accepts 1 to 256 and defaults to 256. */
export const SUBAGENT_LIMIT = 256;

/** Run retains at most this many context points per thread in a tree reply. */
const CONTEXT_HISTORY_LIMIT = 512;

/** How the harness lets Run follow children. `unavailable` means an empty tree proves nothing. */
export const subagentTracking = oneOf('codex_v1', 'claude_v1', 'unavailable');
/** Tracking mode of one execution. */
export type SubagentTracking = Decoded<typeof subagentTracking>;

/** Display statuses of one child; any future status maps to `unknown` instead of failing the tree. */
export const SUBAGENT_STATUSES = ['pending', 'running', 'idle', 'completed', 'errored', 'interrupted', 'shutdown', 'orphaned', 'unknown'] as const;
/** Status of one child as Run reports it. */
export type SubagentStatus = typeof SUBAGENT_STATUSES[number];
/** Statuses in which the child can still make progress. */
export const SUBAGENT_LIVE: ReadonlySet<SubagentStatus> = new Set(['pending', 'running', 'idle']);
const status: Decoder<SubagentStatus> = (value, path = '$') =>
  typeof value === 'string' ? (SUBAGENT_STATUSES as readonly string[]).includes(value) ? value as SubagentStatus : 'unknown' : invalid(path, 'string');

/** A counter that is absent or unknown stays null; it is never zero. */
const counter = optional(nullable(count));

/** One usage object of Run: root-only, one child or the subagent sum. */
const runUsage = object({
  input_tokens: counter, output_tokens: counter, cache_read_tokens: counter, cache_write_tokens: counter, reasoning_tokens: counter,
  total_tokens: counter, complete: optional(bool),
});

/** Native epoch seconds and durations; unknown stays null. */
const seconds = optional(nullable(number));

/** Run's latest context observation for a thread. */
const runContext = object({
  used_tokens: counter, window_tokens: counter, used_pct: optional(nullable(number)), free_tokens: counter,
  compact_limit_tokens: counter, compactions: count, source: text, observed_at: number,
});

/** Run context points are ordered by sample sequence. */
const runContextPoint = object({
  at: number, kind: text, used_tokens: counter, window_tokens: counter, pre_compaction_tokens: counter,
});

/** Decodes at most Run's documented number of points before visiting individual rows. */
function boundedHistory<T>(decode: Decoder<T>): Decoder<T[]> {
  const rows = array(decode);
  return (value, path = '$') => {
    if (!Array.isArray(value) || value.length > CONTEXT_HISTORY_LIMIT) {
      return invalid(path, 'at most ' + CONTEXT_HISTORY_LIMIT + ' context points');
    }
    return rows(value, path);
  };
}

/** Optional context data shared by the root and children of a Run execution. */
const runThreadContext = {
  context: optional(nullable(runContext)),
  context_history: optional(boundedHistory(runContextPoint)),
};

/** Parses the root section of the native tree. */
const runRoot = object(runThreadContext);

/** Parsed native context fields for a single thread. */
type RunThreadContext = Decoded<typeof runRoot>;

/** One native tree row. Unknown additive fields are ignored. */
const runSubagent = object({
  ...runThreadContext,
  subagent_id: subagentId, parent_subagent_id: optional(nullable(subagentId)), depth: count, kind: text,
  label: optional(nullable(text)), role: optional(nullable(text)), model: optional(nullable(text)), effort: optional(nullable(text)),
  history: optional(nullable(text)),
  background: optional(nullable(bool)), status, status_reason: optional(nullable(text)),
  started_at: seconds, finished_at: seconds, duration_seconds: seconds, active_seconds: seconds, turn_count: counter,
  task: optional(nullable(text)), task_complete: optional(bool), final_answer: optional(nullable(text)), final_answer_complete: optional(bool),
  usage: optional(nullable(runUsage)), transcript_rows: counter, transcript_complete: optional(bool),
  continues_subagent_id: optional(nullable(subagentId)),
});

/** Rejects ambiguous or oversized trees before projection. */
const runSubagentRows: Decoder<Decoded<typeof runSubagent>[]> = (value, path = '$') => {
  if (!Array.isArray(value) || value.length > SUBAGENT_LIMIT) return invalid(path, 'at most ' + SUBAGENT_LIMIT + ' subagent rows');
  const rows = array(runSubagent)(value, path);
  if (new Set(rows.map(row => row.subagent_id)).size !== rows.length) return invalid(path, 'distinct subagent IDs');
  return rows;
};

/** Reads a tracking mode; a mode this Hub does not know is `unavailable`, which never claims that no child exists. */
const tracking: Decoder<SubagentTracking> = (value, path = '$') =>
  typeof value === 'string' ? value === 'codex_v1' || value === 'claude_v1' ? value : 'unavailable' : invalid(path, 'tracking mode');

/** Parses the exact v1 `subagents` result. */
export const runSubagents = object({
  version: oneOf(1), agent_id: text, sequence: count, tracking, truncated: bool,
  root: optional(runRoot), items: runSubagentRows,
});

/** Latest context-window use; unknown token counts and percentages stay null. */
export const contextSnapshot = object({
  usedTokens: nullable(count), windowTokens: nullable(count), usedPct: nullable(number), freeTokens: nullable(count),
  compactLimitTokens: nullable(count), compactions: count, source: text, observedAtMs: nullable(count),
});
/** Latest context-window observation of one thread. */
export type ContextSnapshot = Decoded<typeof contextSnapshot>;

/** A turn or compaction observation with a millisecond clock and nullable token counts. */
const contextPoint = object({
  atMs: nullable(count), kind: text, usedTokens: nullable(count), windowTokens: nullable(count), preCompactionTokens: nullable(count),
});
/** One point of a thread's retained context history. */
export type ContextPoint = Decoded<typeof contextPoint>;

/** Web context fields remain optional for replies without the corresponding Run data. */
const threadContext = {
  context: optional(nullable(contextSnapshot)),
  contextHistory: optional(boundedHistory(contextPoint)),
};

/** Token usage of one subagent or of all of them; null counters are unknown, never zero. */
export const subagentUsage = object({
  inputTokens: nullable(count), outputTokens: nullable(count), cacheReadTokens: nullable(count), cacheWriteTokens: nullable(count),
  reasoningTokens: nullable(count), totalTokens: nullable(count), complete: bool,
});
/** Token usage with explicit completeness. */
export type SubagentUsage = Decoded<typeof subagentUsage>;

/** One subagent as Hub shows it. Clocks and durations are milliseconds. */
export const subagent = object({
  ...threadContext,
  id: subagentId, parentId: nullable(subagentId), depth: count, kind: text,
  label: nullable(text), role: nullable(text), model: nullable(text), effort: nullable(text), background: nullable(bool),
  history: optional(nullable(text)),
  status, statusReason: nullable(text), startedAtMs: nullable(count), finishedAtMs: nullable(count),
  durationMs: nullable(count), activeMs: nullable(count), turnCount: nullable(count),
  task: nullable(text), taskComplete: bool, finalAnswer: nullable(text), finalAnswerComplete: bool,
  usage: nullable(subagentUsage), transcriptRows: nullable(count), transcriptComplete: bool, continuesId: nullable(subagentId),
});
/** One displayed subagent. */
export type Subagent = Decoded<typeof subagent>;

/** Web projection of the selected execution's subagent tree. */
export const sessionSubagents = object({ ...threadContext, tracking: subagentTracking, truncated: bool, items: array(subagent) });
/** The subagent tree of one execution. */
export type SessionSubagents = Decoded<typeof sessionSubagents>;

/** Compact per-execution summary carried by Run inventory rows. */
export const subagentSummary = object({
  total: count, active: count, orphaned: count, maxDepth: count, truncated: bool, tracking: subagentTracking, usage: nullable(subagentUsage),
});
/** Counts of spawned children of one execution. */
export type SubagentSummary = Decoded<typeof subagentSummary>;

/** Converts a native usage object; a missing `complete` is not complete. */
export function projectUsage(value: Decoded<typeof runUsage> | null | undefined): SubagentUsage | null {
  if (!value) return null;
  return {
    inputTokens: value.input_tokens ?? null, outputTokens: value.output_tokens ?? null, cacheReadTokens: value.cache_read_tokens ?? null,
    cacheWriteTokens: value.cache_write_tokens ?? null, reasoningTokens: value.reasoning_tokens ?? null,
    totalTokens: value.total_tokens ?? null, complete: value.complete === true,
  };
}

/** Converts native epoch or duration seconds to milliseconds. */
function milliseconds(value: number | null | undefined): number | null {
  return value == null || !(value >= 0) || value * 1000 > Number.MAX_SAFE_INTEGER ? null : Math.round(value * 1000);
}

/** Projects the allowlisted fields of a validated native context snapshot. */
function projectContext(value: Decoded<typeof runContext>): ContextSnapshot {
  return {
    usedTokens: value.used_tokens ?? null, windowTokens: value.window_tokens ?? null, usedPct: value.used_pct ?? null,
    freeTokens: value.free_tokens ?? null, compactLimitTokens: value.compact_limit_tokens ?? null,
    compactions: value.compactions, source: value.source, observedAtMs: milliseconds(value.observed_at),
  };
}

/** Projects an optional Run inventory context sample. Invalid data leaves the inventory row usable. */
export function projectRootContext(value: unknown): ContextSnapshot | null | undefined {
  if (value === undefined || value === null) return value;
  try { return projectContext(runContext(value)); } catch { return undefined; }
}

/** Preserves unknown samples, reported empty histories, and native sample order. */
function projectThreadContext(value: RunThreadContext = {}): { context?: ContextSnapshot | null; contextHistory?: ContextPoint[] } {
  const projected: { context?: ContextSnapshot | null; contextHistory?: ContextPoint[] } = {};
  if (value.context !== undefined) {
    projected.context = value.context === null ? null : projectContext(value.context);
  }
  if (value.context_history !== undefined) {
    projected.contextHistory = value.context_history.map(point => ({
      atMs: milliseconds(point.at), kind: point.kind, usedTokens: point.used_tokens ?? null,
      windowTokens: point.window_tokens ?? null, preCompactionTokens: point.pre_compaction_tokens ?? null,
    }));
  }
  return projected;
}

/** Projects the native tree and each thread's reported context data to the web contract. */
export function projectSubagents(value: Decoded<typeof runSubagents>): SessionSubagents {
  return {
    ...projectThreadContext(value.root),
    tracking: value.tracking, truncated: value.truncated,
    items: value.items.map(row => ({
      ...projectThreadContext(row),
      ...(row.history === undefined ? {} : { history: row.history }),
      id: row.subagent_id, parentId: row.parent_subagent_id ?? null, depth: row.depth, kind: row.kind,
      label: row.label ?? null, role: row.role ?? null, model: row.model ?? null, effort: row.effort ?? null, background: row.background ?? null,
      status: row.status, statusReason: row.status_reason ?? null, startedAtMs: milliseconds(row.started_at), finishedAtMs: milliseconds(row.finished_at),
      durationMs: milliseconds(row.duration_seconds), activeMs: milliseconds(row.active_seconds), turnCount: row.turn_count ?? null,
      task: row.task ?? null, taskComplete: row.task_complete === true, finalAnswer: row.final_answer ?? null,
      finalAnswerComplete: row.final_answer_complete === true, usage: projectUsage(row.usage),
      transcriptRows: row.transcript_rows ?? null, transcriptComplete: row.transcript_complete === true, continuesId: row.continues_subagent_id ?? null,
    })),
  };
}

/** Reads the optional `subagents` summary of a Run inventory row; absent or malformed data is simply unknown. */
export function projectSubagentSummary(value: unknown): SubagentSummary | undefined {
  try {
    const raw = object({
      total: count, active: count, orphaned: optional(count), max_depth: optional(count), truncated: optional(bool),
      tracking, usage: optional(nullable(runUsage)),
    })(value);
    return { total: raw.total, active: raw.active, orphaned: raw.orphaned ?? 0, maxDepth: raw.max_depth ?? 0,
      truncated: raw.truncated === true, tracking: raw.tracking, usage: projectUsage(raw.usage) };
  } catch { return undefined; }
}
