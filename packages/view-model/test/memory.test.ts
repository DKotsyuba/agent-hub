/** Memory page model: workspace choice, tones, progress counters, reference splitting and cost. */
import assert from 'node:assert/strict';
import test from 'node:test';
import type { MemoryEntry, MemoryVacuum, MemoryVacuumRun, MemoryWorkspace } from '../../domain/src/index.ts';
import { knownMemoryPhase, memoryCodeKey, memoryNotice, memoryProgressParts, memoryTone, memoryUsd, selectMemoryWorkspace, shortRevision, splitMemoryReference,
  knownVacuumState, sameVacuumRun, vacuumDuration, vacuumInProgress, vacuumOperationKey, vacuumSections, vacuumTone } from '../src/memory.ts';

/** An entry whose workspace has only the fields the selection reads. */
const entry = (name: string, state: MemoryWorkspace['state'] | null): MemoryEntry =>
  ({ name, code: state ? null : 'invalid_workspace', workspace: state ? { name, state } as MemoryWorkspace : null });

test('the requested workspace wins; otherwise the first one needing attention; otherwise the first', () => {
  const entries = [entry('a', 'ready'), entry('b', 'building'), entry('c', 'failed')];
  assert.equal(selectMemoryWorkspace(entries, 'c'), 'c');
  assert.equal(selectMemoryWorkspace(entries, 'gone'), 'b');
  assert.equal(selectMemoryWorkspace(entries, null), 'b');
  assert.equal(selectMemoryWorkspace([entry('a', 'ready'), entry('b', 'ready')], null), 'a');
  assert.equal(selectMemoryWorkspace([entry('a', 'ready'), entry('x', null)], null), 'x');
  assert.equal(selectMemoryWorkspace([], 'a'), null);
});

test('states map to the shared tones', () => {
  assert.deepEqual((['ready', 'building', 'failed', 'unbuilt'] as const).map(memoryTone), ['good', 'active', 'error', 'neutral']);
});

test('progress counters hide unknown totals and keep the legacy chunk count', () => {
  const base = { phase: null, percent: null, elapsedMs: null, filesDone: null, filesTotal: null, chunks: null, inputsDone: null, inputsTotal: null, etaMs: null };
  assert.deepEqual(memoryProgressParts({ ...base, chunks: 97_970 }), [{ kind: 'chunks', done: 97_970, total: null }]);
  assert.deepEqual(memoryProgressParts({ ...base, filesDone: 2, filesTotal: 9, inputsDone: 0, inputsTotal: 0, chunks: 4 }),
    [{ kind: 'files', done: 2, total: 9 }, { kind: 'chunks', done: 4, total: null }]);
  assert.deepEqual(memoryProgressParts(base), []);
  assert.equal(knownMemoryPhase('embed'), true);
  assert.equal(knownMemoryPhase('indexing'), false);
  assert.equal(knownMemoryPhase(null), false);
});

test('references split into path, line range and pinned revision', () => {
  assert.deepEqual(splitMemoryReference('canary-api/src/a.rs:120-148@origin/main'), { path: 'canary-api/src/a.rs', range: '120-148', revision: 'origin/main' });
  assert.deepEqual(splitMemoryReference('canary-api/src/a.rs:7@abc'), { path: 'canary-api/src/a.rs', range: '7', revision: 'abc' });
  assert.deepEqual(splitMemoryReference('docs/a.md'), { path: 'docs/a.md', range: null, revision: null });
  assert.equal(shortRevision('0123456789abcdef'), '0123456789');
});

test('cost keeps significant digits for tiny amounts and notices follow the outcome', () => {
  assert.equal(memoryUsd(0.00002928, 'en-GB'), '$0.00003');
  assert.equal(memoryUsd(0.0125, 'en-GB'), '$0.0125');
  assert.equal(memoryUsd(3.5, 'en-GB'), '$3.50');
  assert.equal(memoryUsd(0, 'en-GB'), '$0.00');
  assert.equal(memoryNotice({ outcome: 'unavailable' }, false), 'Memory unavailable');
  assert.equal(memoryNotice({ outcome: 'incompatible' }, true), 'Memory incompatible');
  assert.equal(memoryNotice({ outcome: 'missing' }, false), 'Memory not configured');
  assert.equal(memoryNotice({ outcome: 'ok' }, true), 'Memory no workspaces');
  assert.equal(memoryNotice(undefined, false), 'Memory unavailable');
  assert.equal(memoryCodeKey('index_building'), 'Memory code index_building');
  assert.equal(memoryCodeKey('weird'), 'Memory code unavailable');
});

/** A finished cleanup run; each test overrides only what it checks. */
const run = (over: Partial<MemoryVacuumRun> = {}): MemoryVacuumRun =>
  ({ state: 'finished', model: 'canary-model-a', startedAtMs: 1_000, finishedAtMs: 4_000, actions: 3, maxActions: 60, byAction: [], ...over });

test('cleanup states have tones and unknown ones stay neutral and unlabelled', () => {
  assert.deepEqual(['finished', 'running', 'starting', 'failed', 'refused', 'skipped', 'odd'].map(vacuumTone), ['good', 'active', 'active', 'error', 'neutral', 'neutral', 'neutral']);
  assert.equal(knownVacuumState('refused'), true);
  assert.equal(knownVacuumState('odd'), false);
});

test('a cleanup duration needs both ends in order', () => {
  assert.equal(vacuumDuration(run()), 3_000);
  assert.equal(vacuumDuration(run({ finishedAtMs: null })), null);
  assert.equal(vacuumDuration(run({ startedAtMs: null })), null);
  assert.equal(vacuumDuration(run({ finishedAtMs: 500 })), null);
});

test('the attempt and the completed batch are shown apart unless they are the same batch', () => {
  const refused = run({ state: 'refused', model: null, finishedAtMs: null, actions: null });
  const base = { enabled: true, models: [], window: null, nextAtMs: null } satisfies Partial<MemoryVacuum>;
  assert.deepEqual(vacuumSections({ ...base, lastRun: refused, lastCompleted: run() }).map(section => section.kind), ['attempt', 'completed']);
  assert.deepEqual(vacuumSections({ ...base, lastRun: run(), lastCompleted: run() }).map(section => section.kind), ['completed']);
  assert.deepEqual(vacuumSections({ ...base, lastRun: null, lastCompleted: run() }).map(section => section.kind), ['completed']);
  assert.deepEqual(vacuumSections({ ...base, lastRun: refused, lastCompleted: null }).map(section => section.kind), ['attempt']);
  assert.deepEqual(vacuumSections({ ...base, lastRun: null, lastCompleted: null }), []);
  assert.equal(sameVacuumRun(null, null), false);
  assert.equal(sameVacuumRun(run(), run({ actions: 4 })), false);
});

test('the scheduler attempt and the database record of one pass merge into the completed section despite millisecond skew', () => {
  const base = { enabled: true, models: [], window: null, nextAtMs: null } satisfies Partial<MemoryVacuum>;
  const byAction = [{ action: 'merged', count: 2 }, { action: 'updated', count: 1 }, { action: 'flag', count: 0 }];
  const attempt = run({ startedAtMs: 1_000_034, finishedAtMs: 4_000_051, byAction });
  const completed = run({ startedAtMs: 1_000_000, finishedAtMs: 4_000_000, byAction: [{ action: 'updated', count: 1 }, { action: 'merged', count: 2 }] });
  assert.equal(sameVacuumRun(attempt, completed), true);
  const sections = vacuumSections({ ...base, lastRun: attempt, lastCompleted: completed });
  assert.deepEqual(sections.map(section => section.kind), ['completed']);
  assert.equal(sections[0].run, completed, 'the database record is the one kept');
});

test('nearby runs that differ in state, model, counters or by a visible time gap are never merged', () => {
  const near = { startedAtMs: 1_034, finishedAtMs: 4_051 };
  const finished = run();
  assert.equal(sameVacuumRun(run(near), finished), true, 'the control: the same skew with equal fields does merge');
  for (const state of ['running', 'starting', 'refused', 'failed', 'skipped', 'odd']) {
    assert.equal(sameVacuumRun(run({ state, ...near }), run({ state })), false, state + ' attempt');
    assert.equal(sameVacuumRun(run({ state, ...near }), run({ state, ...near })), false, state + ' twice');
  }
  assert.equal(sameVacuumRun(run({ ...near, state: 'completed' }), finished), false, 'a different state word');
  assert.equal(sameVacuumRun(run({ ...near, model: 'canary-model-b' }), finished), false);
  assert.equal(sameVacuumRun(run({ ...near, model: null }), finished), false);
  assert.equal(sameVacuumRun(run({ ...near, actions: 4 }), finished), false);
  assert.equal(sameVacuumRun(run({ ...near, maxActions: 30 }), finished), false);
  assert.equal(sameVacuumRun(run({ ...near, byAction: [{ action: 'merged', count: 1 }] }), run({ byAction: [{ action: 'merged', count: 2 }] })), false);
  assert.equal(sameVacuumRun(run({ ...near, byAction: [{ action: 'merged', count: 1 }] }), run({ byAction: [{ action: 'updated', count: 1 }] })), false);
  assert.equal(sameVacuumRun(run({ startedAtMs: 1_000 + 2_000, finishedAtMs: 4_000 }), finished), false, 'start two seconds apart');
  assert.equal(sameVacuumRun(run({ startedAtMs: 1_000, finishedAtMs: 4_000 + 600 }), finished), false, 'finish beyond the bound');
  assert.equal(sameVacuumRun(run({ startedAtMs: 1_000 + 500, finishedAtMs: 4_000 - 500 }), finished), true, 'the bound itself is inclusive');
  assert.equal(sameVacuumRun(run({ startedAtMs: 1_000 + 501 }), finished), false);
  assert.equal(sameVacuumRun(run({ finishedAtMs: null }), run({ finishedAtMs: null })), false, 'an unfinished pair has no finish to match');
  assert.equal(sameVacuumRun(run({ startedAtMs: 1_000 + 86_400_000, finishedAtMs: 4_000 + 86_400_000 }), finished), false, 'the next daily pass');
  const base = { enabled: true, models: [], window: null, nextAtMs: null } satisfies Partial<MemoryVacuum>;
  assert.deepEqual(vacuumSections({ ...base, lastRun: run({ state: 'running', ...near }), lastCompleted: finished }).map(section => section.kind), ['attempt', 'completed']);
  assert.deepEqual(vacuumSections({ ...base, lastRun: run({ ...near, actions: 5 }), lastCompleted: finished }).map(section => section.kind), ['attempt', 'completed']);
});

test('a shared run identifier decides alone and differing identifiers keep the runs apart', () => {
  const withId = (id: string | null, over: Partial<MemoryVacuumRun> = {}) => ({ ...run(over), id }) as MemoryVacuumRun;
  assert.equal(sameVacuumRun(withId('r1', { startedAtMs: 9 }), withId('r1')), true);
  assert.equal(sameVacuumRun(withId('r1'), withId('r2')), false);
  assert.equal(sameVacuumRun(withId(null, { startedAtMs: 1_034, finishedAtMs: 4_051 }), withId('r1')), true, 'an id on one side falls back to the fields');
});

test('only known operation names are localized; others are shown as recorded', () => {
  assert.equal(vacuumOperationKey('merged'), 'Memory vacuum op merge');
  assert.equal(vacuumOperationKey('Updated'), 'Memory vacuum op update');
  assert.equal(vacuumOperationKey('flag'), 'Memory vacuum op flag');
  assert.equal(vacuumOperationKey('rebalance'), null);
  assert.equal(vacuumOperationKey('constructor'), null);
});

test('the cleanup is in progress only while the scheduler reports starting or running', () => {
  const vacuum = (state: string | null): Pick<MemoryVacuum, 'lastRun'> => ({ lastRun: state === null ? null : run({ state }) });
  assert.deepEqual(['starting', 'running', ' Running '].map(state => vacuumInProgress(vacuum(state))), [true, true, true]);
  assert.deepEqual(['finished', 'failed', 'refused', 'skipped', 'odd'].map(state => vacuumInProgress(vacuum(state))), [false, false, false, false, false]);
  assert.equal(vacuumInProgress(vacuum(null)), false);
  assert.equal(vacuumInProgress(undefined), false);
});
