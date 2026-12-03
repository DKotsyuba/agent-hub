/** Framework-free Tasks tab model: durations, column sorting, outcome breakdown and reset-window labels. */
import assert from 'node:assert/strict';
import test from 'node:test';
import { taskStats, type TaskGroup } from '../../domain/src/index.ts';
import { defaultTaskDirection, sortTaskGroups, taskDuration, taskOutcomes, taskPeriod, taskQuotaPeriods, toggleTaskSort, type TaskDirection, type TaskSort } from '../src/index.ts';

/** Optional samples of one test group: a wall-time median, a mean score and quota medians by reset window. */
interface Samples {
  count?: number; wall?: number; score?: number; quota?: [period: string, p50: number][];
}

/** A group built through the contract decoder, which fills the blocks a sample leaves out. */
function group(model: string, fields: Samples = {}): TaskGroup {
  const decoded = taskStats({ window: '7d', group_by: 'model', groups: [{
    key: { model }, count: fields.count ?? 1, success_rate: 1,
    status: { succeeded: 1, failed: 0, timed_out: 0, cancelled: 0, lost: 0 },
    dist: fields.wall === undefined ? {} : { wall_s: { count: 1, mean: fields.wall, p10: fields.wall, p50: fields.wall, p90: fields.wall } },
    quota_pct: Object.fromEntries((fields.quota ?? []).map(([period, p50]) => [period, { tasks: 1, mean: p50, p10: p50, p50, p90: p50 }])),
    outcome: fields.score === undefined ? {} : {
      units: 1, rated: 1, accepted_first_pass: 1, accepted_after_rework: 0, reworked: 0, rejected: 0, replaced: 0, failed: 0,
      implicit_ok: 0, pending: 0, no_signal: 0, mean_score: fields.score,
    },
  }] }).groups[0];
  assert.ok(decoded);
  return decoded;
}

/** Model names of the groups in the order the column and direction produce. */
function order(groups: readonly TaskGroup[], column: TaskSort, dir: TaskDirection): string {
  return sortTaskGroups(groups, column, dir).map(item => item.key.model).join('');
}

test('taskDuration formats hours and minutes and keeps a missing sample as a dash', () => {
  assert.deepEqual([null, 0, 59.4, 410.2, 1520, 3599.6, 3600, 7320, 5280].map(value => taskDuration(value)), ['—', '0 s', '59 s', '6 min 50 s', '25 min 20 s', '1 h', '1 h', '2 h 2 min', '1 h 28 min']);
});

test('sorting puts missing samples last in either direction and breaks ties by the group key', () => {
  const groups = [group('b'), group('a', { wall: 10 }), group('c', { wall: 5 })];
  assert.equal(order(groups, 'wall_s', 'asc'), 'cab');
  assert.equal(order(groups, 'wall_s', 'desc'), 'acb');
  assert.equal(order(groups, 'model', 'asc'), 'abc');
  assert.equal(order(groups, 'count', 'desc'), 'abc');
  assert.equal(order([group('a', { score: 0.9 }), group('b'), group('c', { score: 0.5 })], 'mean_score', 'desc'), 'acb');
});

test('a quota column sorts by the estimate of its own reset window', () => {
  const groups = [group('a', { quota: [['7d', 9], ['5h', 2]] }), group('b'), group('c', { quota: [['5h', 9], ['7d', 4]] })];
  assert.equal(order(groups, 'quota:5h', 'desc'), 'cab');
  assert.equal(order(groups, 'quota:7d', 'asc'), 'cab');
  assert.equal(order(groups, 'quota:7d', 'desc'), 'acb');
  assert.deepEqual(taskQuotaPeriods(groups), ['5h', '7d']);
  assert.deepEqual(taskQuotaPeriods([group('b'), group('d', { quota: [['7d', 1], ['300s', 1], ['5h', 1]] })]), ['300s', '5h', '7d']);
});

test('toggling reverses the active column and applies the default direction to a new one', () => {
  const first = toggleTaskSort('wall_s');
  assert.deepEqual(first, { column: 'wall_s', dir: 'asc' });
  assert.deepEqual(toggleTaskSort('wall_s', first), { column: 'wall_s', dir: 'desc' });
  assert.deepEqual(toggleTaskSort('mean_score', first), { column: 'mean_score', dir: 'desc' });
  assert.deepEqual([defaultTaskDirection('count'), defaultTaskDirection('success_rate'), defaultTaskDirection('mean_score'), defaultTaskDirection('tool_calls')],
    ['desc', 'desc', 'desc', 'asc']);
});

test('outcomes keep implicit success apart from acceptance and merge the unrated remainder', () => {
  const outcome: TaskGroup['outcome'] = {
    units: 33, rated: 12, accepted_first_pass: 12, accepted_after_rework: 0, reworked: 0, rejected: 0, replaced: 0, failed: 0,
    implicit_ok: 7, pending: 3, no_signal: 2, mean_score: 1,
  };
  assert.deepEqual(taskOutcomes(outcome).map(part => [part.name, part.count]), [
    ['accepted_first_pass', 12], ['accepted_after_rework', 0], ['reworked', 0], ['rejected', 0], ['replaced', 0], ['failed', 0], ['implicit_ok', 7], ['unrated', 5],
  ]);
});

test('reset-window labels are described in their largest whole unit', () => {
  const labels = { min: 'min', hour: 'h', day: 'd' };
  assert.deepEqual(['5h', '7d', '300s', 'weird'].map(period => taskPeriod(period, labels)), ['5 h', '7 d', '5 min', 'weird']);
});
