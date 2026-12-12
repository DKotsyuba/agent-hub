/** Deterministic Agent Memory data for explicit fixture mode and render tests; every value is synthetic canary data. */
import type { ApiRequest, MemoryOverview, MemorySearch, MemoryVacuum, MemoryWorkspace, Observation } from '../../domain/src/index.ts';
import type { FixtureScenario } from './catalog.ts';
import { NOTES_WORKSPACE, canaryNotes, notesSummary } from './memory-notes.ts';

type Overview = Extract<NonNullable<ApiRequest>, { route: 'memory' }>;
type Search = Extract<NonNullable<ApiRequest>, { route: 'memorySearch' }>;

const sha = (seed: string) => (seed.repeat(40)).slice(0, 40);
const MIB = 1024 * 1024;

/** A ready workspace with every section populated, several members and two snapshot revisions for one of them. */
function ready(clockMs: number): MemoryWorkspace {
  return {
    name: 'canary-main', state: 'ready', summary: 'incremental refresh, 48210 chunks', lastResult: 'incremental refresh, 48210 chunks',
    failure: null, structured: true, progress: null,
    build: {
      builtAtMs: clockMs - 7 * 60_000, mode: 'incremental', seconds: 18.4, chunks: 48_210, files: 3_912, commits: 640, reports: 58,
      indexBytes: 612 * MIB, sources: [{ kind: 'code', count: 41_300 }, { kind: 'doc', count: 3_120 }, { kind: 'report', count: 2_900 }, { kind: 'commit', count: 890 }],
    },
    members: [
      { name: 'canary-api', base: 'origin/main', revisions: [sha('a1'), sha('b2')], fetch: { outcome: 'updated', ageSeconds: 120, error: null } },
      { name: 'canary-web', base: 'origin/main', revisions: [sha('c3')], fetch: { outcome: 'unchanged', ageSeconds: 240, error: null } },
      { name: 'canary-docs', base: 'origin/release', revisions: [sha('d4')], fetch: { outcome: 'failed', ageSeconds: 240, error: 'fetch origin/release: exit status: 128: remote hung up unexpectedly' } },
      { name: 'canary-tools', base: null, revisions: [sha('e5')], fetch: null },
    ],
    fetch: { seconds: 300, disabled: false },
    warnings: ['canary-web: skipped worktree /w/canary-web-old: resolve HEAD: exit status: 128'],
    pool: { reachable: true, poolsSeen: 12, poolsInScope: 4, poolsLinked: 3, runAttestations: 9 },
    embedding: { model: 'text-embedding-canary-1', host: 'embeddings.canary.test', dimensions: 1536, embeddedChunks: 48_210, reusedVectors: 48_100, tokens: 41_800, estimatedUsd: 0.000836 },
  };
}

/** A workspace whose first build is running, with the structured progress line. */
function building(): MemoryWorkspace {
  return {
    name: 'canary-lab', state: 'building', summary: 'building: indexing, 74 s elapsed, 20500 chunks; last result: awaiting source check',
    lastResult: 'awaiting source check', failure: null, structured: true,
    progress: { phase: 'embed', percent: 63, elapsedMs: 130_000, filesDone: 2_711, filesTotal: 4_214, chunks: 20_500, inputsDone: 12_400, inputsTotal: 19_800, etaMs: 75_000 },
    build: null, members: [{ name: 'canary-lab', base: 'HEAD', revisions: [], fetch: null }], fetch: null, warnings: [], pool: null, embedding: null,
  };
}

/** A workspace whose last refresh failed while the previous index keeps serving. */
function failed(clockMs: number): MemoryWorkspace {
  return {
    ...ready(clockMs), name: 'canary-old', state: 'failed',
    summary: 'refresh failed, previous committed index retained: embedding provider returned 429',
    lastResult: 'refresh failed, previous committed index retained: embedding provider returned 429',
    failure: 'refresh failed, previous committed index retained: embedding provider returned 429',
    build: { ...ready(clockMs).build!, builtAtMs: clockMs - 3 * 86_400_000 }, warnings: [], pool: null,
    members: [{ name: 'canary-old', base: 'origin/main', revisions: [sha('f6')], fetch: { outcome: 'updated', ageSeconds: 60, error: null } }],
  };
}

/** A resident older than the structured progress line: building with only the legacy status line, no fetch board, no pool health. */
function legacy(): MemoryWorkspace {
  return {
    name: 'canary-legacy', state: 'building', summary: 'building: indexing, 23 s elapsed, 97970 chunks; last result: incremental refresh, 97970 chunks',
    lastResult: 'incremental refresh, 97970 chunks', failure: null, structured: false,
    progress: { phase: 'indexing', percent: null, elapsedMs: 23_000, filesDone: null, filesTotal: null, chunks: 97_970, inputsDone: null, inputsTotal: null, etaMs: null },
    build: { builtAtMs: 1_796_856_680_000, mode: 'incremental', seconds: 29.3, chunks: 97_970, files: null, commits: null, reports: 145, indexBytes: 1_111_515_136, sources: [{ kind: 'code', count: 90_833 }] },
    members: [{ name: 'canary-api', base: null, revisions: [sha('a7')], fetch: null }], fetch: null, warnings: [], pool: null,
    embedding: { model: 'text-embedding-canary-1', host: null, dimensions: 1536, embeddedChunks: 97_970, reusedVectors: 97_918, tokens: 1_464, estimatedUsd: 0.00002928 },
  };
}

/** Synthetic cleanup states per workspace: a refused latest attempt over an older completed batch, no history, a disabled cleanup and an older resident. */
function vacuum(name: string, clockMs: number): MemoryVacuum | undefined {
  const hour = 3_600_000;
  switch (name) {
    case 'canary-main': return {
      enabled: true, models: ['canary-model-a', 'canary-model-b'], window: '02:00–05:00', nextAtMs: clockMs + 5 * hour,
      lastRun: { state: 'refused', model: null, startedAtMs: clockMs - 2 * hour, finishedAtMs: null, actions: null, maxActions: null, byAction: null },
      lastCompleted: {
        state: 'finished', model: 'canary-model-b', startedAtMs: clockMs - 26 * hour, finishedAtMs: clockMs - 26 * hour + 192_000, actions: 14, maxActions: 60,
        byAction: [{ action: 'updated', count: 7 }, { action: 'flagged', count: 4 }, { action: 'merged', count: 3 }],
      },
    };
    case 'canary-lab': return { enabled: true, models: ['canary-model-a'], window: null, nextAtMs: null, lastRun: null, lastCompleted: null };
    case 'canary-old': return {
      enabled: false, models: ['canary-model-a'], window: null, nextAtMs: null, lastRun: null,
      lastCompleted: { state: 'finished', model: 'canary-model-a', startedAtMs: clockMs - 9 * 86_400_000, finishedAtMs: null, actions: 0, maxActions: 60, byAction: [] },
    };
    default: return undefined;
  }
}

/** Answers the overview route: four lifecycle states, or an empty or unreachable resident per scenario. */
export function fixtureMemory(_query: Overview, scenario: FixtureScenario, clockMs: number): { data: MemoryOverview | null; observations: Observation[] } {
  const observation = (outcome: Observation['outcome']): Observation[] => [{ source: 'memory', outcome, producerAtMs: null, observedAtMs: clockMs }];
  if (scenario === 'unavailable') return { data: null, observations: observation('unavailable') };
  if (scenario === 'incompatible') return { data: null, observations: observation('incompatible') };
  if (scenario === 'empty') return { data: { configured: false, workspaces: [] }, observations: observation('missing') };
  const workspaces = [ready(clockMs), building(), failed(clockMs), legacy()]
    .map(workspace => ({
      ...workspace, notes: workspace.name === NOTES_WORKSPACE ? notesSummary(canaryNotes(clockMs)) : null,
      ...vacuum(workspace.name, clockMs) ? { vacuum: vacuum(workspace.name, clockMs) } : {},
    }));
  return { data: { configured: true, workspaces: workspaces.map(workspace => ({ name: workspace.name, code: null, workspace })) }, observations: observation('ok') };
}

/** Answers the search route with canary evidence for any query except `nothing`, which finds none. */
export function fixtureMemorySearch(query: Search, scenario: FixtureScenario, clockMs: number): { data: MemorySearch | null; observations: Observation[] } {
  const observation = (outcome: Observation['outcome']): Observation[] => [{ source: 'memory', outcome, producerAtMs: null, observedAtMs: clockMs }];
  if (scenario === 'unavailable') return { data: null, observations: observation('unavailable') };
  if (scenario === 'incompatible') return { data: null, observations: observation('incompatible') };
  const none = scenario === 'empty' || query.q === 'nothing';
  const hits = none ? [] : [
    { rank: 1, role: 'production', reference: 'canary-api/src/ledger.rs:120-148@origin/main', current: true, lines: [
      { line: 120, text: 'pub fn settle(entry: &Entry) -> Result<Receipt> {' }, { line: 121, text: '    ensure!(entry.balance >= 0, Error::Overdrawn);' },
      { line: 122, text: '    Receipt::new(entry.id, entry.balance)' }] },
    { rank: 2, role: 'test', reference: 'canary-api/tests/ledger.rs:40-52@origin/main', current: false, lines: [
      { line: 40, text: 'fn settle_rejects_overdrawn_entries() {' }, { line: 41, text: '    assert!(settle(&entry(-1)).is_err());' }] },
    { rank: 3, role: 'doc', reference: 'canary-docs/docs/ledger.md:1-20@origin/release', current: false, lines: [{ line: null, text: '# Ledger settlement' }, { line: null, text: 'Settlement never writes a negative balance.' }] },
  ];
  return { data: { workspace: query.workspace, query: query.q, hits, more: false }, observations: observation(hits.length ? 'ok' : 'missing') };
}
