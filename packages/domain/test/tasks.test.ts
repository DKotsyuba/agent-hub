/** Task summary contract: route queries, tolerant decoding and the unavailable envelope. */
import assert from 'node:assert/strict';
import test from 'node:test';
import { API_RESPONSES, parseApiRequest, taskPeriodSeconds, taskStats } from '../src/index.ts';

/** A minimal group: the strict core, without any analysis block. */
const group = { key: { model: 'glm-5.4' }, count: 3, status: { succeeded: 2, failed: 1, timed_out: 0, cancelled: 0, lost: 0 }, success_rate: 2 / 3 };

/** Parses the tasks route with the given query string and narrows the result to the tasks request. */
function query(search: string) {
  const request = parseApiRequest(new URL('http://hub.test/api/v1/tasks' + search));
  if (request?.route !== 'tasks') throw new Error('not a tasks request');
  return request;
}

test('tasks route accepts the rolling windows and groupings of the contract', () => {
  assert.deepEqual([query('').window, query('').group_by], ['7d', 'model']);
  const tiered = query('?window=30d&group_by=model%2Btier');
  assert.deepEqual([tiered.window, tiered.group_by], ['30d', 'model+tier']);
  const harnessed = query('?window=90d&group_by=harness%2Bmodel');
  assert.deepEqual([harnessed.window, harnessed.group_by], ['90d', 'harness+model']);
  for (const search of ['?window=all', '?window=90', '?window=7dd', '?group_by=tier', '?group_by=model%2Bprovider']) {
    assert.throws(() => query(search), TypeError, search);
  }
});

test('task_stats decoder ignores unknown fields and reads absent samples as null', () => {
  const wire = {
    window: '7d', group_by: 'provider+model', future_flag: true,
    groups: [{
      ...group, key: { model: 'glm-5.4', provider: 'zai', extra: 1 }, success_rate: null, priced: 2,
      dist: { wall_s: { count: 3, mean: 2, p10: 1, p50: 2, p90: 3 }, tool_s: {}, future_metric: { p50: 9 } },
      quota_pct: {
        '7d': { tasks: 2, mean: 3.1, p10: 0.5, p50: 3.4, p90: 6, upper_bound: true },
        '5h': { tasks: 2, mean: null, p10: null, p50: 1.2, p90: null },
        '300s': { tasks: 1, mean: 1, p10: 1, p50: 1, p90: 1 },
      },
      outcome: { units: 3, rated: 2, accepted_first_pass: 2, accepted_after_rework: 0, reworked: 0, rejected: 0, replaced: 0, failed: 0, implicit_ok: 1, pending: 0, no_signal: 0, mean_score: 1 },
      work: { tool_calls: { n: 3, p50: 4 }, rereads: {} },
    }],
  };
  // The server re-validates its own decoded output, so decoding accepts the decoded form as well.
  assert.deepEqual(taskStats(taskStats(wire)).groups[0]?.quota_pct.map(item => item.period), ['300s', '5h', '7d']);
  const decoded = taskStats(wire).groups[0];
  assert.ok(decoded);
  assert.equal(decoded.key.provider, 'zai');
  assert.equal(decoded.key.tier, undefined);
  assert.equal(decoded.success_rate, null);
  assert.equal(decoded.dist.wall_s.p50, 2);
  assert.deepEqual([decoded.dist.tool_s.count, decoded.dist.tool_s.p50, decoded.dist.idle_s.p90], [0, null, null]);
  assert.deepEqual([decoded.work.rereads.n, decoded.work.rereads.p50], [0, null]);
  assert.deepEqual(decoded.quota_pct.map(item => item.period), ['300s', '5h', '7d']);
  assert.deepEqual([decoded.quota_pct[2]?.upper_bound, decoded.quota_pct[2]?.median_rel_error, decoded.quota_pct[1]?.p50], [true, undefined, 1.2]);
  assert.deepEqual([decoded.priced, decoded.outcome.implicit_ok, decoded.outcome.mean_score], [2, 1, 1]);
});

test('a group without records decodes with empty analysis blocks', () => {
  const decoded = taskStats({ window: '24h', group_by: 'model', groups: [{
    ...group, count: 0, status: { succeeded: 0, failed: 0, timed_out: 0, cancelled: 0, lost: 0 }, success_rate: null,
  }] }).groups[0];
  assert.ok(decoded);
  assert.deepEqual(decoded.quota_pct, []);
  assert.equal(decoded.outcome.units, 0);
  assert.equal(decoded.outcome.mean_score, null);
  assert.equal(decoded.dist.wall_s.p50, null);
  assert.equal(decoded.work.shell_reads.p50, null);
  assert.equal(decoded.priced, undefined);
});

test('task_stats decoder rejects values outside the contract', () => {
  const bare = { window: '7d', group_by: 'model', groups: [group] };
  const invalid = [
    { ...bare, window: '7x' }, { ...bare, group_by: 'tier' }, { ...bare, percentile_method: 'Exact' }, { ...bare, window_start_unix_ns: '12ns' },
    { ...bare, groups: [{ ...group, count: '3' }] }, { ...bare, groups: [{ ...group, key: { tier: 'C' } }] },
    { ...bare, groups: [{ ...group, key: { model: 'x', tier: 'X' } }] }, { ...bare, groups: [{ ...group, success_rate: '1' }] },
    { ...bare, groups: [{ ...group, dist: { wall_s: { count: -1 } } }] }, { ...bare, groups: [{ ...group, quota_pct: [{}] }] },
    { ...bare, groups: [{ ...group, status: { succeeded: 3 } }] }, { ...bare, groups: [{ ...group, outcome: { units: 3, mean_score: 1 } }] },
  ];
  for (const value of invalid) assert.throws(() => taskStats(value), TypeError);
});

test('the tasks envelope keeps the unsupported-method issue for the page', () => {
  const response = API_RESPONSES.tasks({ data: null, observations: [
    { source: 'stats', outcome: 'unavailable', issue: { code: 'unsupported-method' }, producerAtMs: null, observedAtMs: 1 },
  ] });
  assert.equal(response.data, null);
  assert.equal(response.observations[0]?.issue?.code, 'unsupported-method');
});

test('reset-window labels order by length and an unknown label sorts last', () => {
  assert.deepEqual(['7d', 'weird', '300s', '5h'].sort((a, b) => taskPeriodSeconds(a) - taskPeriodSeconds(b)), ['300s', '5h', '7d', 'weird']);
});
