/** Versioned Run process data shared by the observer projections and both viewers. */
import { array, bool, count, invalid, matching, nullable, number, object, oneOf, optional, text, type Decoded, type Decoder } from './schema.ts';

/** Opaque stable process incarnation. */
export const processId = matching(/^proc_[0-9a-f]{64}$/, 'process ID');
/** Opaque source bound to one observed process. */
export const processSourceId = matching(/^src_[0-9a-f]{64}$/, 'process source ID');
const kind = oneOf('watch_log', 'stdout', 'stderr', 'claude_task', 'codex_unified_exec');
const available = oneOf('available', 'unavailable');
const coverageReason = oneOf('enumeration_partial', 'account_observation_partial', 'observation_budget',
  'ambiguous_attribution', 'watch_observation_unavailable', 'metrics_unavailable', 'clock_changed', 'prior_identity_unconfirmed');
const unavailableReason = oneOf('source_missing', 'file_output_disabled', 'screening_unavailable', 'source_changed_or_unreadable');
const exitCode: Decoder<number> = (value, path = '$') =>
  typeof value === 'number' && Number.isSafeInteger(value) ? value : invalid(path, 'exit code');
const exit = object({ kind: nullable(text), code: optional(nullable(exitCode)), observed_at_ms: count, exited_at_ms: nullable(count) });

/** Decodes one redacted row keyed by process incarnation, never by PID. */
export const processRow = object({
  process_id: processId, pid: count, label: nullable(text), program: nullable(text), command_line: nullable(text),
  attribution: oneOf('harness', 'descendant', 'cgroup', 'watch'),
  state: oneOf('running', 'sleeping', 'stopped', 'zombie', 'exited', 'unknown'),
  started_at_ms: nullable(count), elapsed_ms: nullable(count), cpu_percent: nullable(number),
  rss_bytes: nullable(count), exit: nullable(exit),
  sources: array(object({ source_id: processSourceId, kind, availability: available })),
});

/** Rejects oversized or identity-ambiguous process lists before rendering. */
export const processRows: Decoder<Decoded<typeof processRow>[]> = (value, path = '$') => {
  if (!Array.isArray(value) || value.length > 64) return invalid(path, 'at most 64 process rows');
  const rows = array(processRow)(value, path);
  if (new Set(rows.map(row => row.process_id)).size !== rows.length ||
      rows.some(row => new Set(row.sources.map(source => source.source_id)).size !== row.sources.length)) {
    return invalid(path, 'distinct process and source IDs');
  }
  return rows;
};

/** Describes the observation window and any producer-reported limits. */
export const processCoverage = object({ complete: bool, truncated: bool, reasons: array(coverageReason) });
const fields = {
  version: oneOf(1), agent_id: text, sequence: count,
  store_id: matching(/^store_[0-9a-f]{32}$/, 'store ID'),
  execution_ref: matching(/^ex1_[0-9a-f]{64}$/, 'execution ref'), sampled_at_ms: count,
};
const tailFields = {
  process_id: processId, source_id: processSourceId, kind: nullable(kind), availability: available,
  text: nullable(text), reason: nullable(unavailableReason), truncated: bool,
};

/** Parses the exact v1 Run snapshot before presentation or HTTP projection. */
export const runProcesses = object({ ...fields, coverage: processCoverage, items: processRows });

const tailShape = object(tailFields);

/** Rejects inconsistent availability or output outside Run's byte budget. */
function checkedTail<T extends Decoded<typeof tailShape>>(tail: T, path = '$'): T {
  if (tail.availability === 'available' ? tail.text === null || tail.kind === null || tail.reason !== null
    || new TextEncoder().encode(tail.text).length > 16_384 : tail.text !== null || tail.reason === null || tail.truncated) {
    return invalid(path, 'bounded process output with consistent availability');
  }
  return tail;
}

/** Parses a Run tail with all execution and source fences. */
export const runProcessOutput = (value: unknown) => checkedTail(object({ ...fields, ...tailFields })(value));

/** Identifies the selected execution without exposing Run's store identity in HTTP. */
export const processBoundary = matching(/^[A-Za-z0-9_-]{43}$/, 'process execution boundary');

/** Web snapshot carries a stable display boundary for independently polled tails. */
export const sessionProcesses = object({
  sampled_at_ms: count, coverage: processCoverage, items: processRows, boundary: processBoundary,
});

/** Web tail carries the same output projection and a correlated selection. */
export const sessionProcessOutput = (value: unknown) => checkedTail(tailShape(value));

/** Selected process row with redacted metadata and opaque output sources. */
export type ProcessRow = Decoded<typeof processRow>;
/** Process list projection used by the viewers. */
export type ProcessSnapshot = Decoded<typeof sessionProcesses>;
/** Read-only output projection shared by both transports. */
export type ProcessTail = Decoded<typeof sessionProcessOutput>;
