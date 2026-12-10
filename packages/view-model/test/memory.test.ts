/** Memory page model: workspace choice, tones, progress counters, reference splitting and cost. */
import assert from 'node:assert/strict';
import test from 'node:test';
import type { MemoryEntry, MemoryWorkspace } from '../../domain/src/index.ts';
import { knownMemoryPhase, memoryCodeKey, memoryNotice, memoryProgressParts, memoryTone, memoryUsd, selectMemoryWorkspace, shortRevision, splitMemoryReference } from '../src/memory.ts';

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
