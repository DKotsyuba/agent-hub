/** Contract checks for route normalization and evidence-bearing decoders. */
import assert from 'node:assert/strict';
import test from 'node:test';
import { API_PREFIX, API_RESPONSES, API_ROUTES, apiError, event, initialTask, parseApiRequest, quota } from '../src/index.ts';

/** Resolves relative test inputs without using a network transport. */
function request(fragment: string) {
  return parseApiRequest(new URL(API_PREFIX + fragment, 'http://hub.test'));
}

test('v1 route map has one response decoder for every non-stream route', () => {
  assert.deepEqual(Object.keys(API_ROUTES).filter(key => key !== 'events'), Object.keys(API_RESPONSES));
  assert.equal(request('/pools/one/edit'), null);
  assert.deepEqual(request('/sessions?limit=999&status=failed&q=%20demo%20&from=0&to=1'), {
    route: 'sessions', limit: 200, status: 'failed', q: 'demo', project: null, from: 0, to: 1, cursor: null,
  });
  // Agent Worktree is archived: its former routes and topics are unknown.
  assert.equal(request('/worktrees'), null);
  assert.equal(request('/worktrees/one'), null);
  assert.deepEqual(request('/pools/one/history'), {
    route: 'poolHistory', id: 'one', limit: 50, edge: null, direction: null, cursor: null,
  });
});

test('invalid filters, IDs, cursors and topic combinations fail closed', () => {
  for (const input of [
    '/sessions?limit=1&limit=1', '/overview?from=10&to=10',
    '/pools?state=unknown', '/sessions/%2Fetc%2Fpasswd',
    '/events?topic=worktrees', '/events?topic=worktree:one:detail',
    '/pools/one/sections/history', '/pools/one/sections/members?proposal=p',
    '/pools/one/content/purpose?proposal=p', '/pools?cursor=%20',
    '/bridge/incidents?includeClosed=1', '/events', '/events?topic=pool:one:unknown',
    '/events?topic=pool:one:history&topic=pool:two:history', '/events?topic=quota&interval=4',
  ]) assert.throws(() => request(input), Error, input);
  assert.deepEqual(request('/events?topic=pools&topic=pool:one:history&topic=pool:one:detail&interval=5'), {
    route: 'events', topics: ['pools', 'pool:one:history', 'pool:one:detail'], interval: 5,
  });
});

test('decoders allow additive fields and reject invalid evidence and page fields', () => {
  assert.deepEqual(API_RESPONSES.health({
    ready: true, apiVersion: 1, release: '0.1.3', mode: 'fixture', additional: true,
  }), { ready: true, apiVersion: 1, release: '0.1.3', mode: 'fixture' });
  assert.throws(() => API_RESPONSES.sessions({ data: { items: [] }, observations: [] }), /page/);
  assert.throws(() => event({ type: 'changed', topic: 'mutation', boundary: null }), /topic/);
  assert.throws(() => initialTask({
    state: 'verified', content: { text: '', offsetBytes: 0, totalBytes: 0 },
    proof: { kind: 'strict', root: { sequence: 1, execution: 'opaque', sha256: '0'.repeat(64) }, storeFenced: true, activePin: false },
  }), /activePin/);
  assert.throws(() => apiError({ error: { code: 'not_found', message: 'Missing', retryable: 'no', requestId: 'req-1' } }), /retryable/);
});

test('pool queries support lifecycle and legacy closure filters', () => {
  for (const state of ['live', 'finished', 'open', 'closed', 'all']) {
    const query = request('/pools?state=' + state);
    assert.equal(query?.route === 'pools' && query.state, state);
  }
});

test('Quota API account decoder preserves reset credit counts and tolerates absent or malformed metadata', () => {
  const base = { account: 'test', advice: [], models: [], windows: [], latches: [] };
  const credits = { known: true, availableCount: 0, observedAtMs: null, credits: [] };
  const result = quota({ status: null, snapshot: {
    revision: null, evaluatedAtMs: null, configRevision: null,
    coverage: { state: 'complete', unobserved: [], lastCollectionAtMs: null, lastCollectionOk: null, sources: [] },
    accounts: [base, { ...base, resetCredits: credits }, { ...base, resetCredits: { ...credits, availableCount: '2' } }],
  } });
  assert.deepEqual(result.snapshot?.accounts, [base, { ...base, resetCredits: credits }, base]);
});

test('System snapshot decodes disk space and tolerates an absent or null disk', () => {
  const totals = {
    sampledAtMs: 1, intervalMs: 1000, cpuCount: 2, ownUid: null,
    cpu: { user: 1, system: 1, idle: 98, iowait: 0, steal: 0 }, load: [1, 1, 1],
    memory: { totalBytes: 1, usedBytes: 1, cachedBytes: 0, freeBytes: 0, availableBytes: 0, swapTotalBytes: 0, swapUsedBytes: 0 },
    processCount: 0, threadCount: 0, agentProcessCount: 0, complete: true, agents: 'ok', matched: 0, items: [],
  };
  const disk = { mountPoint: '/', totalBytes: 100, usedBytes: 40, availableBytes: 55 };
  const others = [{ mountPoint: '/mnt/data', totalBytes: 200, usedBytes: 10, availableBytes: 190 }];
  assert.deepEqual(API_RESPONSES.system({ data: { ...totals, disk, disks: others }, observations: [] }).data?.disks, others);
  for (const absent of [{}, { disk: null, disks: null }, { disks: null }]) {
    const data = API_RESPONSES.system({ data: { ...totals, ...absent }, observations: [] }).data!;
    assert.equal(data.disk, null);
    assert.equal(data.disks, null);
  }
  assert.throws(() => API_RESPONSES.system({ data: { ...totals, disk: { mountPoint: '/' } }, observations: [] }), /disk/);
});
