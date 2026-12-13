/**
 * Projections of the resident's duplicate views: `duplicate_summary`, `duplicates`, `duplicate_candidates` and
 * `duplicate_check` (Agent Memory releases after 0.8.18, structured `data` pages), plus the check view of a
 * `duplicate_check_start` reply.
 *
 * Reads never start anything. The single write, the owner's manual start of a semantic check, lives in `memory.ts`
 * (`startCheck`) behind the HTTP mutation guard; it spends model quota and the resident refuses it unless the workspace opted
 * in (`[agents.jobs.semantic_check] enabled = true`) and the socket caller may run it. `canStart` is projected from the
 * resident's `can_start` and is false when the resident omits it. Every producer string is cleaned and every list bounded here
 * before it leaves the server.
 */
import {
  DUPLICATE_CHECK_START_ERROR_STATUS, type DuplicateCheckStartErrorCode, type DuplicateCheckStarted, DUPLICATE_COPIES_SHOWN, DUPLICATE_CORPORA, DUPLICATE_MODES, type DuplicateCheck, type DuplicateCheckCorpus, type DuplicateCorpus, type DuplicateCopy, type DuplicateCounts,
  type DuplicateGroup, type DuplicateMode, type DuplicatePair, type DuplicateResult, type DuplicateSide, type DuplicateSummary, type DuplicateTrendPoint,
  type MemoryDuplicateCandidates, type MemoryDuplicateCheck, type MemoryDuplicateGroups, type MemoryDuplicates,
} from '@agent-hub/domain';
import { clean, finite, record, str, whole } from './memory-text.ts';

/** Most rows of one page, whatever the resident sends: its pages are byte-bounded, this is a second bound. */
const ROWS = 100;
/** Bound of the judge's reason and of an agent error. */
const REASON_LIMIT = 400;
/** Bound of one displayed reference or name. */
const REFERENCE_LIMIT = 400;

/** `{exact, renamed, near}` with every count present, or null: an absent count is never read as zero. */
function counts(raw: unknown): DuplicateCounts | null {
  const fields = record(raw);
  const exact = whole(fields.exact), renamed = whole(fields.renamed), near = whole(fields.near);
  return exact === null || renamed === null || near === null ? null : { exact, renamed, near };
}

/** Unix seconds as epoch milliseconds, or null. */
function millis(value: unknown): number | null {
  const seconds = whole(value);
  return seconds === null ? null : seconds * 1000;
}

/** Projects one cached summary; null when it lacks a field the page needs. */
function summaryOf(raw: unknown): DuplicateSummary | null {
  const fields = record(raw);
  const total = counts(fields.total), crossRepo = counts(fields.cross_repo);
  const computedAtMs = millis(fields.computed_at), checkedAtMs = millis(fields.checked_at);
  const files = whole(fields.files), minLines = whole(fields.min_lines), nearMinLines = whole(fields.near_min_lines), similarity = whole(fields.similarity);
  const seconds = finite(fields.seconds);
  if (!total || !crossRepo || computedAtMs === null || checkedAtMs === null || seconds === null || files === null || minLines === null || nearMinLines === null || similarity === null) return null;
  const repos = Object.entries(record(fields.repos)).flatMap(([name, value]) => {
    const found = counts(value);
    return found ? [{ name: clean(name, 80), ...found }] : [];
  }).sort((a, b) => a.name.localeCompare(b.name));
  return { computedAtMs, checkedAtMs, seconds, files, minLines, nearMinLines, similarity, total, crossRepo, repos };
}

/** Projects one trend entry; null when it is not a complete computation. */
function trendOf(raw: unknown): DuplicateTrendPoint | null {
  const fields = record(raw);
  const found = counts(fields);
  const crossRepo = counts(fields.cross_repo);
  const computedAtMs = millis(fields.computed_at);
  return found && crossRepo && computedAtMs !== null ? { computedAtMs, ...found, crossRepo } : null;
}

/** Projects `duplicate_summary` data: the cached counts and the trend, oldest entries last as the resident sends them. */
export function parseDuplicateSummary(workspace: string, data: Record<string, unknown>): MemoryDuplicates {
  const summary = data.summary === null || data.summary === undefined ? null : summaryOf(data.summary);
  // A summary that exists but cannot be read is a protocol problem, not an empty workspace.
  if (data.summary !== null && data.summary !== undefined && summary === null) throw new TypeError('duplicate summary');
  const history = (Array.isArray(data.history) ? data.history : []).slice(0, ROWS).flatMap(entry => { const point = trendOf(entry); return point ? [point] : []; });
  return { workspace, support: 'ok', summary, history };
}

/** A near or renamed group's similarity as a percent: the resident sends a fraction, at least 0.5 in near mode. */
function percent(value: unknown): number | null {
  const found = finite(value);
  if (found === null || found < 0) return null;
  return Math.round((found <= 1 ? found * 100 : found) * 10) / 10;
}

/** Projects one copy; null without a reference. */
function copyOf(raw: unknown): DuplicateCopy | null {
  const fields = record(raw);
  const reference = str(fields.reference);
  return reference ? { reference: clean(reference, REFERENCE_LIMIT), repo: str(fields.repo) ?? '', lines: whole(fields.lines) ?? 0 } : null;
}

/** Projects one group, listing at most {@link DUPLICATE_COPIES_SHOWN} copies; null without any copy. */
function groupOf(raw: unknown): DuplicateGroup | null {
  const fields = record(raw);
  const all = Array.isArray(fields.copies) ? fields.copies : [];
  const copies = all.slice(0, DUPLICATE_COPIES_SHOWN).flatMap(copy => { const found = copyOf(copy); return found ? [found] : []; });
  if (!copies.length) return null;
  return {
    copies, copiesTotal: Math.max(all.length, copies.length), total: whole(fields.total) ?? copies.reduce((sum, copy) => sum + copy.lines, 0),
    crossRepo: fields.cross_repo === true, similarity: percent(fields.similarity), differing: whole(fields.differing),
  };
}

/** Whether a mode word is one of the resident's three. */
export function duplicateMode(value: unknown): DuplicateMode | null {
  return (DUPLICATE_MODES as readonly unknown[]).includes(value) ? value as DuplicateMode : null;
}

/** Projects one `duplicates` page of groups for the requested mode. */
export function parseDuplicateGroups(workspace: string, mode: DuplicateMode, crossOnly: boolean, data: Record<string, unknown>, cursor: string | null): MemoryDuplicateGroups {
  const groups = (Array.isArray(data.groups) ? data.groups : []).slice(0, ROWS).flatMap(raw => { const group = groupOf(raw); return group ? [group] : []; });
  return { workspace, support: 'ok', mode, crossOnly, minLines: whole(data.min_lines), files: whole(data.files), groups, next: cursor };
}

/** Projects one end of a pair; null without a reference. Notes carry no repository or path. */
function sideOf(raw: unknown): DuplicateSide | null {
  const fields = record(raw);
  const reference = str(fields.reference);
  return reference ? { reference: clean(reference, REFERENCE_LIMIT), repo: str(fields.repo), path: str(fields.path), name: str(fields.name) ?? '', lines: whole(fields.lines) ?? 0 } : null;
}

/** Projects one candidate pair; null when an end or the cosine is missing. */
function pairOf(raw: unknown): DuplicatePair | null {
  const fields = record(raw);
  const a = sideOf(fields.a), b = sideOf(fields.b), similarity = finite(fields.similarity), rank = whole(fields.rank);
  return a && b && similarity !== null && rank !== null ? { rank, similarity, crossRepo: fields.cross_repo === true, a, b } : null;
}

/** Whether a corpus word is `code` or `docs`. */
function corpusOf(value: unknown): DuplicateCorpus | null {
  return (DUPLICATE_CORPORA as readonly unknown[]).includes(value) ? value as DuplicateCorpus : null;
}

/** Projects one page of semantic candidate pairs. */
export function parseDuplicateCandidates(workspace: string, corpus: DuplicateCorpus, data: Record<string, unknown>, cursor: string | null): MemoryDuplicateCandidates {
  const pairs = (Array.isArray(data.pairs) ? data.pairs : []).slice(0, ROWS).flatMap(raw => { const pair = pairOf(raw); return pair ? [pair] : []; });
  return {
    workspace, support: 'ok', corpus: corpusOf(data.corpus) ?? corpus, model: str(data.model), threshold: finite(data.threshold), topK: whole(data.top_k),
    units: whole(data.units), found: whole(data.found), pairs, next: cursor,
  };
}

/** Projects a single-corpus or aggregate check view, or null when the corpus or status is unreadable. */
export function checkOf(raw: unknown): DuplicateCheck | null {
  const fields = record(raw);
  const corpus = fields.corpus === 'all' ? fields.corpus : corpusOf(fields.corpus);
  const status = fields.status;
  if (!corpus || (status !== 'starting' && status !== 'running' && status !== 'done' && status !== 'failed')) return null;
  const rubric = ['same_logic_rewrite', 'near_copy', 'template_fork', 'wrapper_or_stub', 'same_topic_only'];
  const reported = record(fields.counts);
  const labels = [...rubric.filter(label => label in reported), ...Object.keys(reported).filter(label => !rubric.includes(label)).sort()];
  const precision = finite(fields.precision);
  return {
    corpus, status, startedAtMs: millis(fields.started_at), finishedAtMs: millis(fields.finished_at),
    models: (Array.isArray(fields.models) ? fields.models : []).slice(0, 8).flatMap(model => { const text = str(model); return text ? [text] : []; }),
    pairs: whole(fields.pairs) ?? 0, batches: whole(fields.batches) ?? 0, labelled: whole(fields.labelled) ?? 0,
    counts: labels.flatMap(label => { const count = whole(reported[label]); return count === null ? [] : [{ label: clean(label, 40), count }]; }),
    precision: precision !== null && precision >= 0 && precision <= 1 ? precision : null,
    agents: (Array.isArray(fields.agents) ? fields.agents : []).slice(0, 16).map(raw => {
      const agent = record(raw);
      return { batch: whole(agent.batch) ?? 0, pairs: whole(agent.pairs) ?? 0, model: str(agent.model), status: str(agent.status), error: agent.error ? clean(String(agent.error), REASON_LIMIT) : null };
    }),
    refusals: (Array.isArray(fields.refusals) ? fields.refusals : []).slice(0, 8).map(item => clean(typeof item === 'string' ? item : JSON.stringify(item) ?? '', REASON_LIMIT)),
    error: typeof fields.error === 'string' && fields.error ? clean(fields.error, REASON_LIMIT) : null,
  };
}

/** Projects one labelled pair with its source corpus when supplied, or null when its pair or label is unreadable. */
function resultOf(raw: unknown): DuplicateResult | null {
  const fields = record(raw);
  const pair = pairOf(fields);
  const label = str(fields.label);
  if (!pair || !label) return null;
  const confidence = whole(fields.confidence);
  const corpus = corpusOf(fields.corpus);
  return { ...pair, ...(corpus ? { corpus } : {}), label: clean(label, 40), confidence: confidence !== null && confidence >= 1 && confidence <= 3 ? confidence : null, reason: clean(typeof fields.reason === 'string' ? fields.reason : '', REASON_LIMIT) };
}

/** An optional check view: null when absent, a protocol error when present but unreadable. */
function optionalCheck(raw: unknown, field: string): DuplicateCheck | null {
  if (raw === null || raw === undefined) return null;
  const check = checkOf(raw);
  if (check === null) throw new TypeError(field);
  return check;
}

/** Projects a successful per-corpus history entry, requiring an explicit null when none exists. */
function completedCheck(raw: unknown, corpus: DuplicateCorpus): DuplicateCheck | null {
  if (raw === null) return null;
  const check = checkOf(raw);
  if (check?.status !== 'done' || check.corpus !== corpus) throw new TypeError('completed check for ' + corpus);
  return check;
}

/**
 * Projects `duplicate_check` data; `check` is null before the first check, `lastCompleted` null when no check finished or the
 * resident predates the field, and `canStart` true only for the resident's literal `can_start: true`. Combined support and
 * successful per-corpus history are included when advertised.
 */
export function parseDuplicateCheck(workspace: string, data: Record<string, unknown>, cursor: string | null): MemoryDuplicateCheck {
  const check = optionalCheck(data.check, 'duplicate check');
  const lastCompleted = optionalCheck(data.last_completed, 'last completed check');
  const results = (Array.isArray(data.results) ? data.results : []).slice(0, ROWS).flatMap(raw => { const result = resultOf(raw); return result ? [result] : []; });
  const view: MemoryDuplicateCheck = { workspace, support: 'ok', check, lastCompleted, canStart: data.can_start === true, total: whole(data.total) ?? results.length, results, next: cursor };
  if (typeof data.supports_combined === 'boolean') view.supportsCombined = data.supports_combined;
  if (data.completed_by_corpus !== undefined) {
    const history = record(data.completed_by_corpus);
    view.completedByCorpus = { code: completedCheck(history.code, 'code'), docs: completedCheck(history.docs, 'docs') };
  }
  return view;
}

/** A page of a workspace whose resident predates the duplicate methods. */
export const unsupportedDuplicates = (workspace: string): MemoryDuplicates => ({ workspace, support: 'unsupported', summary: null, history: [] });

/** A start refusal or an unknown start outcome, as a public machine code of {@link DUPLICATE_CHECK_START_ERROR_STATUS}. */
export class DuplicateStartError extends Error {
  constructor(readonly code: DuplicateCheckStartErrorCode) { super(code); }
}

/** Safe messages for the start refusals; the resident's own message is never forwarded. */
const START_MESSAGES: Record<DuplicateCheckStartErrorCode, string> = {
  check_busy: 'A semantic check is already active.', check_disabled: 'The semantic check job is not enabled for this workspace.',
  check_unavailable: 'Agent Memory cannot run agents.', check_no_candidates: 'No candidate pairs to check.',
  check_not_startable: 'Agent Memory does not allow a check start now.', outcome_unknown: 'Start outcome unknown.',
};

/** Error body in the shared `{error}` shape for a start refusal; none is retryable without a fresh read and a new user action. */
export function duplicateStartErrorResponse(error: DuplicateStartError, requestId: string): Response {
  return Response.json({ error: { code: error.code, message: START_MESSAGES[error.code], requestId, retryable: false } },
    { status: DUPLICATE_CHECK_START_ERROR_STATUS[error.code], headers: { 'Cache-Control': 'no-store' } });
}

/** Resident refusal codes of `duplicate_check_start` (its `data.error`) and their public codes. */
const START_REFUSALS: Record<string, DuplicateCheckStartErrorCode> = {
  busy: 'check_busy', disabled: 'check_disabled', unavailable: 'check_unavailable', no_candidates: 'check_no_candidates',
};

/**
 * Projects a `duplicate_check_start` reply that the resident answered with a page: the recorded check, or the refusal as a
 * {@link DuplicateStartError}. A refusal code this release does not know still means "not started"; a success page whose
 * check is unreadable or is not combined after an `all` request may have started a job, so it is an unknown outcome.
 */
export function parseDuplicateStart(workspace: string, corpus: DuplicateCheckCorpus, data: Record<string, unknown>): DuplicateCheckStarted {
  if (data.error !== undefined && data.error !== null) throw new DuplicateStartError(typeof data.error === 'string' ? START_REFUSALS[data.error] ?? 'check_not_startable' : 'check_not_startable');
  const check = checkOf(data.check);
  if (check === null || (corpus === 'all' && check.corpus !== 'all')) throw new DuplicateStartError('outcome_unknown');
  return { workspace, corpus: check.corpus, check };
}
