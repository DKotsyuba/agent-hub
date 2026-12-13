/** Deterministic Agent Memory duplicate views for explicit fixture mode and render tests; every value is synthetic canary data. */
import type {
  ApiRequest, DuplicateCheck, DuplicateGroup, DuplicatePair, DuplicateResult, DuplicateSide, DuplicateSummary, MemoryDuplicateCandidates, MemoryDuplicateCheck,
  MemoryDuplicateGroups, MemoryDuplicates, Observation,
} from '../../domain/src/index.ts';
import type { FixtureScenario } from './catalog.ts';
import { NOTES_UNSUPPORTED, NOTES_WORKSPACE } from './memory-notes.ts';

type Query = Extract<NonNullable<ApiRequest>, { route: 'memoryDuplicates' | 'memoryDuplicateGroups' | 'memoryDuplicateCandidates' | 'memoryDuplicateCheck' }>;

const DAY = 86_400_000;
/** Rows per fixture page, small enough that every list has a continuation. */
const PAGE = 4;
/** The resident's continuation shape: an offset and a list key. */
const cursor = (offset: number) => offset + ':9f3a6c1e5b7d2a40';
const offsetOf = (after: string | null) => after ? Number(after.slice(0, after.indexOf(':'))) : 0;


/** The cached counts of `canary-main` at the fixture clock, with three repositories and a cross-repository share. */
function summary(clockMs: number): DuplicateSummary {
  return {
    computedAtMs: clockMs - 3 * 3_600_000, checkedAtMs: clockMs - 7 * 60_000, seconds: 1.84, files: 3_912, minLines: 6, nearMinLines: 8, similarity: 85,
    total: { exact: 74, renamed: 312, near: 286 }, crossRepo: { exact: 9, renamed: 41, near: 17 },
    repos: [
      { name: 'canary-api', exact: 52, renamed: 221, near: 198 },
      { name: 'canary-docs', exact: 3, renamed: 12, near: 0 },
      { name: 'canary-web', exact: 28, renamed: 150, near: 109 },
    ],
  };
}

/** Twelve computations, newest first, with a fall of the exact count, a rise of the renamed count since the previous computation, an unchanged near count and one jump when the web repository was added. */
function history(clockMs: number): MemoryDuplicates['history'] {
  const exact = [74, 80, 80, 79, 79, 80, 80, 80, 83, 41, 40, 40];
  const renamed = [312, 300, 318, 330, 331, 331, 331, 340, 351, 190, 188, 188];
  const near = [286, 286, 290, 301, 305, 305, 309, 312, 330, 120, 118, 118];
  return exact.map((value, index) => ({
    computedAtMs: clockMs - 3 * 3_600_000 - index * DAY, exact: value, renamed: renamed[index], near: near[index],
    crossRepo: { exact: Math.round(value / 8), renamed: Math.round(renamed[index] / 8), near: Math.round(near[index] / 17) },
  }));
}

/** The summary and trend for one workspace, empty before the first computation. */
function overview(query: Extract<Query, { route: 'memoryDuplicates' }>, scenario: FixtureScenario, clockMs: number): MemoryDuplicates {
  if (NOTES_UNSUPPORTED.includes(query.workspace)) return { workspace: query.workspace, support: 'unsupported', summary: null, history: [] };
  const empty = scenario === 'empty' || query.workspace !== NOTES_WORKSPACE;
  return { workspace: query.workspace, support: 'ok', summary: empty ? null : summary(clockMs), history: empty ? [] : history(clockMs).slice(0, query.history) };
}

/** A copy of one duplicated block at a pinned reference. */
const copy = (repo: string, path: string, range: string, lines: number) => ({ reference: `${repo}@origin/main:${path}:${range}`, repo, lines });

/** Canary groups of each mode, largest first; the last exact group has more copies than the page lists. */
function groups(mode: 'exact' | 'renamed' | 'near'): DuplicateGroup[] {
  const near = mode === 'near';
  return [
    { copies: [copy('canary-api', 'src/ledger/export.rs', '12-48', 37), copy('canary-web', 'server/export.ts', '88-124', 37)], copiesTotal: 2, total: 74, crossRepo: true,
      similarity: near ? 91.2 : mode === 'renamed' ? 100 : null, differing: near ? 6 : mode === 'renamed' ? 0 : null },
    { copies: [copy('canary-api', 'src/ledger/settle.rs', '20-52', 33), copy('canary-api', 'src/ledger/refund.rs', '14-46', 33)], copiesTotal: 2, total: 66, crossRepo: false,
      similarity: near ? 88.5 : mode === 'renamed' ? 100 : null, differing: near ? 8 : mode === 'renamed' ? 0 : null },
    { copies: [copy('canary-web', 'src/format/money.ts', '1-30', 30), copy('canary-web', 'src/format/fee.ts', '1-30', 30), copy('canary-docs', 'scripts/money.ts', '5-34', 30)], copiesTotal: 3, total: 90, crossRepo: true,
      similarity: near ? 86.1 : mode === 'renamed' ? 100 : null, differing: near ? 9 : mode === 'renamed' ? 0 : null },
    { copies: Array.from({ length: 8 }, (_, index) => copy('canary-api', `src/handlers/h${index}.rs`, '3-20', 18)), copiesTotal: 11, total: 198, crossRepo: false,
      similarity: near ? 85.4 : mode === 'renamed' ? 100 : null, differing: near ? 10 : mode === 'renamed' ? 0 : null },
    { copies: [copy('canary-api', 'src/retry.rs', '9-24', 16), copy('canary-web', 'server/retry.ts', '40-55', 16)], copiesTotal: 2, total: 32, crossRepo: true,
      similarity: near ? 85 : mode === 'renamed' ? 100 : null, differing: near ? 11 : mode === 'renamed' ? 0 : null },
    { copies: [copy('canary-api', 'src/clock.rs', '4-14', 11), copy('canary-api', 'src/time.rs', '2-12', 11)], copiesTotal: 2, total: 22, crossRepo: false,
      similarity: near ? 85 : mode === 'renamed' ? 100 : null, differing: near ? 12 : mode === 'renamed' ? 0 : null },
  ];
}

/** One page of groups of a mode, with the resident's byte-bounded continuation modelled as a fixed row count. */
function groupsPage(query: Extract<Query, { route: 'memoryDuplicateGroups' }>, scenario: FixtureScenario): MemoryDuplicateGroups {
  const unsupported = NOTES_UNSUPPORTED.includes(query.workspace);
  const empty = scenario === 'empty' || unsupported || query.workspace !== NOTES_WORKSPACE;
  const all = empty ? [] : groups(query.mode).filter(group => !query.crossOnly || group.crossRepo);
  const offset = offsetOf(query.after);
  const end = offset + PAGE;
  return {
    workspace: query.workspace, support: unsupported ? 'unsupported' : 'ok', mode: query.mode, crossOnly: query.crossOnly,
    minLines: unsupported ? null : query.mode === 'near' ? 8 : 6, files: empty ? null : 3_912, groups: all.slice(offset, end), next: end < all.length ? cursor(end) : null,
  };
}

const side = (repo: string | null, path: string | null, name: string, lines: number, reference: string): DuplicateSide => ({ reference, repo, path, name, lines });

/** Canary candidate pairs for one corpus, most similar first. */
function pairs(corpus: 'code' | 'docs'): DuplicatePair[] {
  if (corpus === 'docs') {
    return [
      { rank: 1, similarity: 0.962, crossRepo: false, a: side('canary-docs', 'docs/ledger.md', 'Ledger settlement', 14, 'canary-docs@origin/main:docs/ledger.md:1-14'), b: side(null, null, 'Settlement rules', 12, 'note-90') },
      { rank: 2, similarity: 0.931, crossRepo: true, a: side('canary-docs', 'docs/refunds.md', 'Refund flow', 20, 'canary-docs@origin/main:docs/refunds.md:3-22'), b: side('canary-api', 'README.md', 'Refunds', 18, 'canary-api@origin/main:README.md:40-57') },
      { rank: 3, similarity: 0.884, crossRepo: false, a: side(null, null, 'Receipts are immutable', 6, 'note-73'), b: side(null, null, 'Receipt corrections', 8, 'note-74') },
    ];
  }
  return [
    { rank: 1, similarity: 0.957, crossRepo: true, a: side('canary-api', 'src/ledger/export.rs', 'export_rows', 37, 'canary-api@origin/main:src/ledger/export.rs:12-48'), b: side('canary-web', 'server/export.ts', 'exportRows', 37, 'canary-web@origin/main:server/export.ts:88-124') },
    { rank: 2, similarity: 0.941, crossRepo: false, a: side('canary-api', 'src/ledger/settle.rs', 'settle', 33, 'canary-api@origin/main:src/ledger/settle.rs:20-52'), b: side('canary-api', 'src/ledger/refund.rs', 'refund', 33, 'canary-api@origin/main:src/ledger/refund.rs:14-46') },
    { rank: 3, similarity: 0.918, crossRepo: true, a: side('canary-api', 'src/retry.rs', 'with_retry', 16, 'canary-api@origin/main:src/retry.rs:9-24'), b: side('canary-web', 'server/retry.ts', 'withRetry', 16, 'canary-web@origin/main:server/retry.ts:40-55') },
    { rank: 4, similarity: 0.903, crossRepo: false, a: side('canary-api', 'src/clock.rs', 'now_utc', 11, 'canary-api@origin/main:src/clock.rs:4-14'), b: side('canary-api', 'src/time.rs', 'utc_now', 11, 'canary-api@origin/main:src/time.rs:2-12') },
    { rank: 5, similarity: 0.874, crossRepo: false, a: side('canary-api', 'src/handlers/a.rs', 'list_accounts', 22, 'canary-api@origin/main:src/handlers/a.rs:5-26'), b: side('canary-api', 'src/handlers/b.rs', 'list_budgets', 22, 'canary-api@origin/main:src/handlers/b.rs:7-28') },
  ];
}

/** One page of semantic candidate pairs. */
function candidatesPage(query: Extract<Query, { route: 'memoryDuplicateCandidates' }>, scenario: FixtureScenario): MemoryDuplicateCandidates {
  const unsupported = NOTES_UNSUPPORTED.includes(query.workspace);
  const empty = scenario === 'empty' || unsupported || query.workspace !== NOTES_WORKSPACE;
  const all = empty ? [] : pairs(query.corpus);
  const offset = offsetOf(query.after);
  const end = offset + PAGE;
  return {
    workspace: query.workspace, support: unsupported ? 'unsupported' : 'ok', corpus: query.corpus,
    model: unsupported ? null : 'text-embedding-canary-1', threshold: unsupported ? null : 0.85, topK: unsupported ? null : 5,
    units: empty ? null : query.corpus === 'code' ? 6_599 : 1_664, found: empty ? null : query.corpus === 'code' ? 142 : 31,
    pairs: all.slice(offset, end), next: end < all.length ? cursor(end) : null,
  };
}

/** The finished check of the fixture clock: code corpus, one fallback model and all five labels. */
function check(clockMs: number): DuplicateCheck {
  return {
    corpus: 'code', status: 'done', startedAtMs: clockMs - 2 * DAY - 20 * 60_000, finishedAtMs: clockMs - 2 * DAY - 6 * 60_000,
    models: ['opencode-go/deepseek-v4.1-flash:max', 'glm/glm-5.4:low'], pairs: 142, batches: 2, labelled: 142,
    counts: [{ label: 'same_logic_rewrite', count: 21 }, { label: 'near_copy', count: 24 }, { label: 'template_fork', count: 38 }, { label: 'wrapper_or_stub', count: 17 }, { label: 'same_topic_only', count: 42 }],
    precision: 0.317,
    agents: [
      { batch: 1, pairs: 75, model: 'opencode-go/deepseek-v4.1-flash:max', status: 'done', error: null },
      { batch: 2, pairs: 67, model: 'glm/glm-5.4:low', status: 'done', error: null },
    ],
    refusals: ['opencode-go/deepseek-v4.1-flash:max: quota_exhausted'], error: null,
  };
}

/** Labelled pairs of the canary check, in candidate order. */
function results(): DuplicateResult[] {
  const labels: [string, number, string][] = [
    ['same_logic_rewrite', 3, 'Both export the same ledger rows with the same ordering and filter; only the language differs.'],
    ['near_copy', 3, 'Settle and refund share all steps except the sign of the amount.'],
    ['template_fork', 2, 'Both follow the retry scaffold of the generator and differ in the error type.'],
    ['wrapper_or_stub', 3, 'One calls the other with a different name.'],
    ['same_topic_only', 1, 'Both list rows, but the queries and filters have nothing in common.'],
  ];
  return pairs('code').map((pair, index) => ({ ...pair, label: labels[index][0], confidence: labels[index][1], reason: labels[index][2] }));
}

/**
 * The latest check and one page of its labelled pairs, optionally for one label. The populated workspace reports the finished
 * check as `lastCompleted` too and `canStart: true`, so the start control can render; the fixture service has no start route,
 * so a start from fixture mode answers an error and never launches anything. Every other workspace cannot start.
 */
function checkPage(query: Extract<Query, { route: 'memoryDuplicateCheck' }>, scenario: FixtureScenario, clockMs: number): MemoryDuplicateCheck {
  const unsupported = NOTES_UNSUPPORTED.includes(query.workspace);
  const none = scenario === 'empty' || unsupported || query.workspace !== NOTES_WORKSPACE;
  if (none) return { workspace: query.workspace, support: unsupported ? 'unsupported' : 'ok', check: null, lastCompleted: null, canStart: false, total: 0, results: [], next: null };
  const all = results().filter(result => query.label === null || result.label === query.label);
  const offset = offsetOf(query.after);
  const end = offset + PAGE;
  return { workspace: query.workspace, support: 'ok', check: check(clockMs), lastCompleted: check(clockMs), supportsCombined: true, completedByCorpus: { code: check(clockMs), docs: null }, canStart: true, total: all.length, results: all.slice(offset, end), next: end < all.length ? cursor(end) : null };
}

/** Answers the four duplicate routes: a populated workspace, an empty one still building, an older resident and the usual source scenarios. */
export function fixtureMemoryDuplicates(query: Query, scenario: FixtureScenario, clockMs: number) {
  const observation = (outcome: Observation['outcome']): Observation[] => [{ source: 'memory', outcome, producerAtMs: null, observedAtMs: clockMs }];
  if (scenario === 'unavailable') return { data: null, observations: observation('unavailable') };
  if (scenario === 'incompatible') return { data: null, observations: observation('incompatible') };
  if (query.route === 'memoryDuplicates') {
    const data = overview(query, scenario, clockMs);
    return { data, observations: observation(data.support === 'unsupported' ? 'incompatible' : data.summary ? 'ok' : 'missing') };
  }
  if (query.route === 'memoryDuplicateGroups') {
    const data = groupsPage(query, scenario);
    return { data, observations: observation(data.support === 'unsupported' ? 'incompatible' : data.groups.length ? 'ok' : 'missing') };
  }
  if (query.route === 'memoryDuplicateCandidates') {
    const data = candidatesPage(query, scenario);
    return { data, observations: observation(data.support === 'unsupported' ? 'incompatible' : data.pairs.length ? 'ok' : 'missing') };
  }
  const data = checkPage(query, scenario, clockMs);
  return { data, observations: observation(data.support === 'unsupported' ? 'incompatible' : data.check ? 'ok' : 'missing') };
}
