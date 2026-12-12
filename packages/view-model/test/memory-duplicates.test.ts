/** Memory duplicates presentation model: deltas, trend plot, label tones and reference splitting. */
import assert from 'node:assert/strict';
import test from 'node:test';
import type { DuplicateCheck, DuplicateTrendPoint } from '../../domain/src/index.ts';
import { actualModels, checkSignature, checkTone, confirmedDuplicates, duplicateCard, duplicateStartGate, deltaTone, duplicateDelta, duplicatesNoticeKey, knownLabel, labelTone, realLabel, repoRows, splitDuplicateReference, trendPlot } from '../src/index.ts';

const point = (computedAtMs: number, exact: number, renamed = 0, near = 0): DuplicateTrendPoint => ({ computedAtMs, exact, renamed, near, crossRepo: { exact: 0, renamed: 0, near: 0 } });

test('the delta compares the two newest computations; fewer is good, more warns, none is neutral', () => {
  const history = [point(3, 74, 300), point(2, 80, 300), point(1, 70)];
  assert.equal(duplicateDelta(history, 'exact'), -6);
  assert.equal(duplicateDelta(history, 'renamed'), 0);
  assert.equal(duplicateDelta(history.slice(0, 1), 'exact'), null);
  assert.equal(duplicateDelta([], 'near'), null);
  assert.deepEqual([-6, 4, 0, null].map(deltaTone), ['good', 'warning', 'neutral', 'neutral']);
});

test('the plot runs oldest to newest, scales to the series and never divides by zero', () => {
  const plot = trendPlot([point(3, 10), point(2, 20), point(1, 30)], 'exact', 100, 50, 4);
  assert.deepEqual(plot.map(item => [item.value, item.at]), [[30, 1], [20, 2], [10, 3]]);
  assert.equal(plot[0].x, 4);
  assert.equal(plot[2].x, 96);
  assert.equal(plot[0].y, 4, 'the highest value is at the top');
  assert.equal(plot[2].y, 46, 'the lowest value is at the bottom');
  const flat = trendPlot([point(2, 5), point(1, 5)], 'exact', 100, 50);
  assert.deepEqual(flat.map(item => item.y), [25, 25]);
  assert.deepEqual(trendPlot([point(1, 5)], 'exact', 100, 50).map(item => [item.x, item.y]), [[50, 25]]);
});

test('only the two unification labels are real, and unknown labels stay neutral', () => {
  assert.deepEqual(['same_logic_rewrite', 'near_copy', 'template_fork', 'wrapper_or_stub', 'same_topic_only', 'other'].map(realLabel), [true, true, false, false, false, false]);
  assert.deepEqual(['near_copy', 'template_fork'].map(labelTone), ['warning', 'neutral']);
  assert.deepEqual(['near_copy', 'other'].map(knownLabel), [true, false]);
  assert.deepEqual((['done', 'failed', 'running', 'starting'] as const).map(checkTone), ['good', 'error', 'active', 'active']);
});

test('repositories are ordered by their total, then name', () => {
  const rows = repoRows({ repos: [{ name: 'b', exact: 1, renamed: 0, near: 0 }, { name: 'c', exact: 5, renamed: 5, near: 0 }, { name: 'a', exact: 1, renamed: 0, near: 0 }] });
  assert.deepEqual(rows.map(row => row.name), ['c', 'a', 'b']);
});

test('references split into repository, revision, path and range; notes stay whole', () => {
  assert.deepEqual(splitDuplicateReference('canary-api@origin/main:src/ledger/export.rs:12-48'), { repo: 'canary-api', revision: 'origin/main', path: 'src/ledger/export.rs', range: '12-48' });
  assert.deepEqual(splitDuplicateReference('canary-docs@a1b2c3d4e5f6:docs/ledger.md'), { repo: 'canary-docs', revision: 'a1b2c3d4e5f6', path: 'docs/ledger.md', range: null });
  assert.deepEqual(splitDuplicateReference('note-90'), { raw: 'note-90' });
  assert.deepEqual(splitDuplicateReference('note-73#rollback'), { raw: 'note-73#rollback' });
});

test('the notice names an older resident, a bad workspace or a plain failure', () => {
  assert.equal(duplicatesNoticeKey('unsupported', undefined), 'Duplicates unsupported');
  assert.equal(duplicatesNoticeKey('ok', 'invalid_workspace'), 'Memory code invalid_workspace');
  assert.equal(duplicatesNoticeKey(undefined, 'index_building'), 'Duplicates unavailable');
});

const check = (over: Partial<DuplicateCheck> = {}): DuplicateCheck => ({
  corpus: 'code', status: 'done', startedAtMs: 1, finishedAtMs: 2, models: ['configured-a', 'configured-b'], pairs: 10, batches: 2, labelled: 10,
  counts: [{ label: 'same_logic_rewrite', count: 3 }, { label: 'near_copy', count: 2 }, { label: 'template_fork', count: 4 }, { label: 'same_topic_only', count: 1 }],
  precision: 0.5, agents: [], refusals: [], error: null, ...over,
});

test('confirmed duplicates are the two real labels only, and nothing labelled is unknown', () => {
  assert.equal(confirmedDuplicates(check()), 5);
  assert.equal(confirmedDuplicates(check({ counts: [{ label: 'template_fork', count: 9 }] })), 0);
  assert.equal(confirmedDuplicates(check({ counts: [], labelled: 0 })), null);
});

test('the actual models are those of agents that finished without an error, else the configured chain', () => {
  const agent = (batch: number, model: string | null, error: string | null = null, status: string | null = 'done') => ({ batch, pairs: 5, model, status, error });
  assert.deepEqual(actualModels(check({ agents: [agent(1, 'ran-a'), agent(2, 'ran-b'), agent(3, 'ran-a')] })), ['ran-a', 'ran-b']);
  assert.deepEqual(actualModels(check({ agents: [agent(1, 'refused', 'quota_exhausted'), agent(2, 'ran-b')] })), ['ran-b']);
  assert.deepEqual(actualModels(check({ agents: [agent(1, null), agent(2, 'x', null, 'failed')] })), ['configured-a', 'configured-b']);
  assert.deepEqual(actualModels(check()), ['configured-a', 'configured-b']);
});

test('the card never lets one corpus stand in for the other', () => {
  const docsDone = check({ corpus: 'docs' }), codeDone = check({ corpus: 'code' });
  assert.equal(duplicateCard({ check: codeDone, lastCompleted: docsDone }, 'code').completed, codeDone);
  assert.equal(duplicateCard({ check: codeDone, lastCompleted: docsDone }, 'docs').completed, docsDone);
  assert.equal(duplicateCard({ check: codeDone, lastCompleted: docsDone }, 'docs').latest, null);
  assert.equal(duplicateCard({ check: codeDone, lastCompleted: null }, 'docs').completed, null);
  const failed = check({ status: 'failed', error: 'boom' });
  const afterFailure = duplicateCard({ check: failed, lastCompleted: codeDone }, 'code');
  assert.equal(afterFailure.latest, failed);
  assert.equal(afterFailure.completed, codeDone, 'the last completed result stays distinct from the failed attempt');
  const running = check({ status: 'running', corpus: 'docs' });
  const elsewhere = duplicateCard({ check: running, lastCompleted: codeDone }, 'code');
  assert.deepEqual([elsewhere.busy, elsewhere.busyElsewhere, elsewhere.latest, elsewhere.completed === codeDone], [true, 'docs', null, true]);
  assert.equal(duplicateCard({ check: null }, 'code').completed, null);
});

test('the start gate follows canStart, in-flight checks and outstanding requests', () => {
  const idle = { check: check(), canStart: true };
  assert.equal(duplicateStartGate(idle, false), 'ready');
  assert.equal(duplicateStartGate(idle, true), 'busy');
  assert.equal(duplicateStartGate({ ...idle, check: null }, false), 'ready');
  for (const status of ['starting', 'running'] as const) assert.equal(duplicateStartGate({ ...idle, check: check({ status }) }, false), 'busy', status);
  assert.equal(duplicateStartGate({ ...idle, check: check({ status: 'failed' }) }, false), 'ready');
  assert.equal(duplicateStartGate({ check: check(), canStart: false }, false), 'denied');
  for (const status of ['starting', 'running'] as const) {
    assert.equal(duplicateStartGate({ check: check({ status }), canStart: false }, false), 'busy', status);
  }
  assert.equal(duplicateStartGate({ check: check() }, false), 'old');
  assert.equal(checkSignature(check()) === checkSignature(check({ status: 'running', finishedAtMs: null })), false);
  assert.equal(checkSignature(null), '');
});
