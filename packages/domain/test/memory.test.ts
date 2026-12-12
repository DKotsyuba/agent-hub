/** Agent Memory contract: route queries and the tolerant response decoders. */
import assert from 'node:assert/strict';
import test from 'node:test';
import { API_RESPONSES, memoryOverview, memorySearch, parseApiRequest } from '../src/index.ts';

/** Parses a memory route and narrows the result. */
function query(path: string) {
  const request = parseApiRequest(new URL('http://hub.test/api/v1' + path));
  if (!request || (request.route !== 'memory' && request.route !== 'memorySearch')) throw new Error('not a memory request');
  return request;
}

test('the overview takes no query and the search needs a workspace and text', () => {
  assert.deepEqual(query('/memory'), { route: 'memory' });
  assert.throws(() => query('/memory?workspace=a'), TypeError);
  assert.deepEqual(query('/memory/search?workspace=canary-main&q=%20settle%20entry%20'), { route: 'memorySearch', workspace: 'canary-main', q: 'settle entry', k: 8 });
  assert.equal(query('/memory/search?workspace=w&q=x&k=20').route, 'memorySearch');
  for (const bad of ['/memory/search', '/memory/search?workspace=w', '/memory/search?q=x', '/memory/search?workspace=w&q=%20%20', '/memory/search?workspace=w&q=x&k=0',
    '/memory/search?workspace=w&q=x&k=21', '/memory/search?workspace=../w&q=x', '/memory/search?workspace=w&q=a%00b', '/memory/search?workspace=w&q=x&extra=1',
    '/memory/search?workspace=w&workspace=v&q=x']) {
    assert.throws(() => query(bad), TypeError, bad);
  }
});

test('decoders ignore additive fields and accept a resident that omits optional report fields', () => {
  const workspace = {
    name: 'canary-main', state: 'building', summary: 's', lastResult: null, failure: null, structured: false, future: 1,
    progress: { phase: 'indexing', percent: null, elapsedMs: 1000, filesDone: null, filesTotal: null, chunks: 5, inputsDone: null, inputsTotal: null, etaMs: null },
    build: null, members: [], fetch: null, warnings: [], pool: null, embedding: null,
  };
  const decoded = memoryOverview({ configured: false, workspaces: [{ name: 'canary-main', code: null, workspace }] });
  assert.equal(decoded.workspaces[0].workspace?.progress?.percent, null);
  assert.throws(() => memoryOverview({ configured: false, workspaces: [{ name: 'canary-main', code: null, workspace: { ...workspace, state: 'asleep' } }] }), TypeError);
  assert.throws(() => memoryOverview({ configured: 'no', workspaces: [] }), TypeError);
  const found = memorySearch({ workspace: 'w', query: 'q', more: false, hits: [{ rank: 1, role: 'doc', reference: 'r', current: false, lines: [{ line: null, text: 't' }] }] });
  assert.equal(found.hits[0].lines[0].line, null);
});

test('the memory source carries its own observation and a null body for an unreachable resident', () => {
  const body = { data: null, observations: [{ source: 'memory', outcome: 'unavailable', producerAtMs: null, observedAtMs: 1 }] };
  assert.equal(API_RESPONSES.memory(body).data, null);
  assert.equal(API_RESPONSES.memorySearch(body).observations[0].source, 'memory');
});

test('the cleanup block is optional, nullable per run and keeps operation names as received', () => {
  const workspace = {
    name: 'canary-main', state: 'ready', summary: 's', lastResult: null, failure: null, structured: true, progress: null,
    build: null, members: [], fetch: null, warnings: [], pool: null, embedding: null,
  };
  const entry = (extra: object) => ({ configured: true, workspaces: [{ name: 'canary-main', code: null, workspace: { ...workspace, ...extra } }] });
  assert.equal('vacuum' in (memoryOverview(entry({})).workspaces[0].workspace ?? {}), false);
  const run = { state: 'finished', model: null, startedAtMs: 1, finishedAtMs: null, actions: 2, maxActions: null, byAction: [{ action: 'merged', count: 2 }], future: 1 };
  const vacuum = { enabled: false, models: [], window: null, nextAtMs: null, lastRun: null, lastCompleted: run };
  const decoded = memoryOverview(entry({ vacuum })).workspaces[0].workspace?.vacuum;
  assert.deepEqual(decoded?.lastCompleted?.byAction, [{ action: 'merged', count: 2 }]);
  assert.equal(decoded?.lastRun, null);
  assert.throws(() => memoryOverview(entry({ vacuum: { ...vacuum, enabled: 'yes' } })), TypeError);
  assert.throws(() => memoryOverview(entry({ vacuum: { ...vacuum, lastRun: { ...run, actions: -1 } } })), TypeError);
});
