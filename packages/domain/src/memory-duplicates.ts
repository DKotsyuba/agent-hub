/**
 * Agent Memory duplicate views: the cached exact, renamed and near counts with their trend, the group drilldown, semantic
 * candidate pairs and the latest semantic check. Hub reads the resident's `duplicate_summary`, `duplicates`,
 * `duplicate_candidates` and `duplicate_check` methods. Its only duplicate write is the owner's manual start of one semantic
 * check (`duplicate_check_start`) through {@link DUPLICATE_CHECK_START_PATH}, offered only while the resident reports `can_start`.
 */
import { API_PREFIX, resourceId } from './common.ts';
import { array, bool, count, invalid, matching, nullable, number, object, oneOf, optional, text, type Decoded } from './schema.ts';

/** How far two blocks may differ: identical, identical up to names and literals, or whole functions that differ in a few lines. */
export const DUPLICATE_MODES = ['exact', 'renamed', 'near'] as const;
/** One duplicate mode. */
export type DuplicateMode = (typeof DUPLICATE_MODES)[number];

/** What the semantic views compare: whole functions of production code, or documentation sections and agent notes. */
export const DUPLICATE_CORPORA = ['code', 'docs'] as const;
/** One semantic corpus. */
export type DuplicateCorpus = (typeof DUPLICATE_CORPORA)[number];

/** A semantic check can cover one corpus or both in a single job. */
export const duplicateCheckCorpus = oneOf(...DUPLICATE_CORPORA, 'all');
/** The corpus scope of a check or start request. */
export type DuplicateCheckCorpus = Decoded<typeof duplicateCheckCorpus>;

/**
 * The resident's check rubric. `same_logic_rewrite` and `near_copy` are real unification candidates; the other three are
 * not (a template fork, a thin wrapper or stub, or the same topic only).
 */
export const DUPLICATE_LABELS = ['same_logic_rewrite', 'near_copy', 'template_fork', 'wrapper_or_stub', 'same_topic_only'] as const;
/** One label of the check rubric. */
export type DuplicateLabel = (typeof DUPLICATE_LABELS)[number];

/** The labels that name a real unification candidate. */
export const DUPLICATE_REAL_LABELS: readonly DuplicateLabel[] = ['same_logic_rewrite', 'near_copy'];

/** Trend length bounds: the resident keeps 200 entries and answers up to 100. */
export const DUPLICATE_HISTORY = { default: 30, max: 100 } as const;

/** The resident's list continuation: an offset and the digest or key of the list it belongs to, e.g. `2048:9f3a…`. */
export const duplicateCursor = matching(/[0-9]{1,9}:[0-9a-f]{16,64}/, 'duplicates continuation');

/** Candidate pairs requested from the resident; the semantic check's own default, so cursors stay valid across pages. */
export const DUPLICATE_CANDIDATE_LIMIT = 300;

/** Whether the resident answers the duplicate methods; an older one closes the connection while its status still reads. */
export const duplicateSupport = oneOf('ok', 'unsupported');

/** Exact, renamed and near group counts. `renamed` leaves out groups whose copies are all identical (those are `exact`). */
export const duplicateCounts = object({ exact: count, renamed: count, near: count });
export type DuplicateCounts = Decoded<typeof duplicateCounts>;

/**
 * The counts the resident cached at its latest index refresh. They are recomputed only when the indexed code changed;
 * otherwise only `checkedAtMs` moves. Times are epoch milliseconds.
 */
export const duplicateSummary = object({
  computedAtMs: count, checkedAtMs: count, seconds: number, files: count,
  /** Exact and renamed blocks of at least this many lines. */
  minLines: count,
  /** Near pairs: whole functions of at least this many normalized lines. */
  nearMinLines: count,
  /** Near pairs are at least this alike, in percent. */
  similarity: count,
  total: duplicateCounts, crossRepo: duplicateCounts,
  /** Groups with at least one copy in the repository, by repository name. */
  repos: array(object({ name: text, exact: count, renamed: count, near: count })),
});
export type DuplicateSummary = Decoded<typeof duplicateSummary>;

/** One cached computation of the trend, newest first in the list. */
export const duplicateTrendPoint = object({ computedAtMs: count, exact: count, renamed: count, near: count, crossRepo: duplicateCounts });
export type DuplicateTrendPoint = Decoded<typeof duplicateTrendPoint>;

/** The summary and its trend; `summary` is null before the first computation (the resident computes it after an index refresh). */
export const memoryDuplicates = object({
  workspace: resourceId, support: duplicateSupport, summary: nullable(duplicateSummary), history: array(duplicateTrendPoint),
});
export type MemoryDuplicates = Decoded<typeof memoryDuplicates>;

/** Most copies one group lists; `copiesTotal` carries the real number. */
export const DUPLICATE_COPIES_SHOWN = 8;

/** One occurrence of a duplicated block: the pinned reference, its repository and its span. */
export const duplicateCopy = object({ reference: text, repo: text, lines: count });
export type DuplicateCopy = Decoded<typeof duplicateCopy>;

/** One group of identical, renamed or near-identical blocks; `similarity` (percent) and `differing` lines exist for near and renamed groups. */
export const duplicateGroup = object({
  copies: array(duplicateCopy), copiesTotal: count, total: count, crossRepo: bool,
  similarity: nullable(number), differing: nullable(count),
});
export type DuplicateGroup = Decoded<typeof duplicateGroup>;

/** One page of groups of a mode, largest first, as the resident ranks them. */
export const memoryDuplicateGroups = object({
  workspace: resourceId, support: duplicateSupport, mode: oneOf(...DUPLICATE_MODES), crossOnly: bool,
  minLines: nullable(count), files: nullable(count), groups: array(duplicateGroup), next: nullable(duplicateCursor),
});
export type MemoryDuplicateGroups = Decoded<typeof memoryDuplicateGroups>;

/** One end of a semantic pair. Notes have no repository or path; documentation chunks and functions have both. */
export const duplicateSide = object({
  reference: text, repo: nullable(text), path: nullable(text), name: text, lines: count,
});
export type DuplicateSide = Decoded<typeof duplicateSide>;

/** One candidate pair: the cosine of the two stored vectors and its ends. */
export const duplicatePair = object({ rank: count, similarity: number, crossRepo: bool, a: duplicateSide, b: duplicateSide });
export type DuplicatePair = Decoded<typeof duplicatePair>;

/**
 * Semantic candidate pairs from the stored embeddings, most similar first. The threshold only bounds the set: the resident
 * measured about 31% real duplicates across it, so a pair is a candidate to read, not a verdict.
 */
export const memoryDuplicateCandidates = object({
  workspace: resourceId, support: duplicateSupport, corpus: oneOf(...DUPLICATE_CORPORA),
  model: nullable(text), threshold: nullable(number), topK: nullable(count), units: nullable(count),
  /** Pairs found before the page limit. */
  found: nullable(count), pairs: array(duplicatePair), next: nullable(duplicateCursor),
});
export type MemoryDuplicateCandidates = Decoded<typeof memoryDuplicateCandidates>;

/** Lifecycle of a semantic check. */
export const duplicateCheckStatus = oneOf('starting', 'running', 'done', 'failed');
export type DuplicateCheckStatus = Decoded<typeof duplicateCheckStatus>;

/** One judging agent of a check: its batch, model, state and, when it failed, why. */
export const duplicateCheckAgent = object({ batch: count, pairs: count, model: nullable(text), status: nullable(text), error: nullable(text) });
export type DuplicateCheckAgent = Decoded<typeof duplicateCheckAgent>;

/** The latest semantic check: when, with which models, how many pairs are labelled and the label counts. Times are epoch milliseconds. */
export const duplicateCheck = object({
  corpus: duplicateCheckCorpus, status: duplicateCheckStatus, startedAtMs: nullable(count), finishedAtMs: nullable(count),
  models: array(text), pairs: count, batches: count, labelled: count,
  counts: array(object({ label: text, count })),
  /** Share of labelled pairs that are `same_logic_rewrite` or `near_copy`, 0 to 1; null before any label. */
  precision: nullable(number),
  agents: array(duplicateCheckAgent), refusals: array(text), error: nullable(text),
});
export type DuplicateCheck = Decoded<typeof duplicateCheck>;

/** One labelled pair with the judge's confidence (1 to 3), its reason and its source corpus when reported. */
export const duplicateResult = object({
  rank: count, similarity: number, crossRepo: bool, a: duplicateSide, b: duplicateSide,
  corpus: optional(oneOf(...DUPLICATE_CORPORA)), label: text, confidence: nullable(count), reason: text,
});
export type DuplicateResult = Decoded<typeof duplicateResult>;

/**
 * The latest check and one page of its labelled pairs; `check` is null before the first check. `lastCompleted` is the latest
 * successful check (`done`), null when none finished or the resident does not report it. `canStart` mirrors the
 * resident's `can_start` (job opted in, socket caller allowed, nothing active) and is false whenever the resident omits it, so an
 * older resident stays read-only. Combined checks use corpus `all` in both check aliases. When the resident reports
 * per-corpus history, `completedByCorpus` holds the newest successful check for each corpus, including single-corpus jobs.
 */
export const memoryDuplicateCheck = object({
  workspace: resourceId, support: duplicateSupport, check: nullable(duplicateCheck), lastCompleted: nullable(duplicateCheck), canStart: bool,
  supportsCombined: optional(bool),
  completedByCorpus: optional(object({ code: nullable(duplicateCheck), docs: nullable(duplicateCheck) })),
  total: count, results: array(duplicateResult), next: nullable(duplicateCursor),
});
export type MemoryDuplicateCheck = Decoded<typeof memoryDuplicateCheck>;

/** The manual start of one semantic check (POST only, never a read route). */
export const DUPLICATE_CHECK_START_PATH = `${API_PREFIX}/memory/duplicates/check/start`;

/** Required on the start POST with the value {@link DUPLICATE_CHECK_START_HEADER_VALUE}, like the Docker action header. */
export const DUPLICATE_CHECK_START_HEADER = 'X-Agent-Hub-Duplicates';
export const DUPLICATE_CHECK_START_HEADER_VALUE = '1';

/** A validated start request: exactly the workspace and a single or combined corpus, no pair limit (the resident's default applies). */
export interface DuplicateCheckStartRequest { workspace: string; corpus: DuplicateCheckCorpus }

/** Parses the start body `{workspace, corpus}`; any other field, a missing field or an unknown corpus is refused. */
export function duplicateCheckStartRequest(value: unknown): DuplicateCheckStartRequest {
  if (!value || typeof value !== 'object' || Array.isArray(value)) return invalid('$', 'object');
  const fields = value as Record<string, unknown>;
  for (const key of Object.keys(fields)) if (key !== 'workspace' && key !== 'corpus') invalid('$.' + key, 'no such field');
  return { workspace: resourceId(fields.workspace, '$.workspace'), corpus: duplicateCheckCorpus(fields.corpus, '$.corpus') };
}

/** Accepted start (HTTP 202): the check the resident recorded, usually `starting`. Progress is read through the check route. */
export const duplicateCheckStarted = object({ workspace: resourceId, corpus: duplicateCheckCorpus, check: duplicateCheck });
export type DuplicateCheckStarted = Decoded<typeof duplicateCheckStarted>;

/**
 * Start refusals in the shared `{error}` shape. The first four are the resident's own refusals; `check_not_startable` is Hub's
 * pre-read finding `can_start` false (not opted in, caller not allowed or a check active); `outcome_unknown` means the request
 * may have reached the resident and its reply was lost: Hub never resends it.
 */
export const DUPLICATE_CHECK_START_ERROR_STATUS = {
  check_busy: 409, check_disabled: 403, check_unavailable: 503, check_no_candidates: 422, check_not_startable: 403, outcome_unknown: 502,
} as const;
export type DuplicateCheckStartErrorCode = keyof typeof DUPLICATE_CHECK_START_ERROR_STATUS;
