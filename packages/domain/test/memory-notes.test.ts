/** Agent Memory notes contract: route queries and the tolerant response decoders. */
import assert from 'node:assert/strict';
import test from 'node:test';
import { API_RESPONSES, memoryOverview, parseApiRequest } from '../src/index.ts';

/** Parses a notes route and narrows the result. */
function query(path: string) {
  const request = parseApiRequest(new URL('http://hub.test/api/v1' + path));
  if (!request || (request.route !== 'memoryNotes' && request.route !== 'memoryNotesDigest')) throw new Error('not a notes request');
  return request;
}

test('a notes list needs a workspace and normalizes its filters', () => {
  assert.deepEqual(query('/memory/notes?workspace=canary-main'), {
    route: 'memoryNotes', workspace: 'canary-main', category: null, state: 'active', label: null, status: null, assignee: null, after: null, limit: 10,
  });
  assert.deepEqual(query('/memory/notes?workspace=w&category=task&state=unverified&label=Socket&status=in_progress&assignee=ag-canary-9c1&after=o20&limit=20'), {
    route: 'memoryNotes', workspace: 'w', category: 'task', state: 'unverified', label: 'socket', status: 'in_progress', assignee: 'ag-canary-9c1', after: 'o20', limit: 20,
  });
  const experiment = query('/memory/notes?workspace=w&category=experiment');
  assert.equal(experiment.route === 'memoryNotes' && experiment.category, 'experiment');
  assert.deepEqual(query('/memory/notes/digest?workspace=w'), { route: 'memoryNotesDigest', workspace: 'w' });
  for (const bad of ['/memory/notes', '/memory/notes?workspace=../w', '/memory/notes?workspace=w&category=journal', '/memory/notes?workspace=w&state=forgotten', '/memory/notes?workspace=w&state=all',
    '/memory/notes?workspace=w&limit=0', '/memory/notes?workspace=w&limit=21', '/memory/notes?workspace=w&after=20', '/memory/notes?workspace=w&after=o-1', '/memory/notes?workspace=w&cursor=o10', '/memory/notes?workspace=w&label=a%20b',
    '/memory/notes?workspace=w&label=' + 'x'.repeat(33), '/memory/notes?workspace=w&status=IN%20PROGRESS', '/memory/notes?workspace=w&assignee=a%00b', '/memory/notes?workspace=w&q=x',
    '/memory/notes?workspace=w&category=fact&category=task', '/memory/notes/digest', '/memory/notes/digest?workspace=w&state=active']) {
    assert.throws(() => query(bad), TypeError, bad);
  }
});

test('notes decoders accept a resident that omits optional detail and ignore additive fields', () => {
  const item = { id: 'note-1', category: 'fact', state: 'active', title: 't', updated: '2026-12-01', author: 'owner', labels: [], status: null, stale: null, detail: null, future: 1 };
  const page = API_RESPONSES.memoryNotes({ data: { workspace: 'w', support: 'ok', state: 'active', category: null, total: 1, items: [item], next: null }, observations: [] });
  assert.equal(page.data?.items[0].detail, null);
  assert.equal(page.data?.items[0].dependency_warnings, undefined);
  assert.throws(() => API_RESPONSES.memoryNotes({ data: { workspace: 'w', support: 'maybe', state: 'active', category: null, total: 0, items: [], next: null }, observations: [] }), TypeError);
  assert.throws(() => API_RESPONSES.memoryNotes({ data: { workspace: 'w', support: 'ok', state: 'active', category: null, total: -1, items: [], next: null }, observations: [] }), TypeError);
  assert.equal(API_RESPONSES.memoryNotesDigest({ data: null, observations: [] }).data, null);
  // A total the resident could not separate from documents is null, never a guessed number.
  const unknown = API_RESPONSES.memoryNotes({ data: { workspace: 'w', support: 'ok', state: 'active', category: null, total: null, items: [], next: 'o20' }, observations: [] });
  assert.deepEqual([unknown.data?.total, unknown.data?.next], [null, 'o20']);
  // The notes filter has no document category: documents are read through the documents routes only.
  assert.throws(() => query('/memory/notes?workspace=w&category=document'), TypeError);
});

test('a workspace status carries optional notes counters and still decodes without them', () => {
  const workspace = {
    name: 'w', state: 'ready', summary: 's', lastResult: null, failure: null, structured: true, progress: null, build: null, members: [], fetch: null, warnings: [], pool: null, embedding: null,
  };
  const counters = { live: 3, unverified: 1, oldest: '2026-12-07', stale: 1, openTasks: 0, backlogTasks: 0, pending: null, categories: [{ name: 'fact', count: 3 }] };
  assert.deepEqual(memoryOverview({ configured: true, workspaces: [{ name: 'w', code: null, workspace: { ...workspace, notes: counters } }] }).workspaces[0].workspace?.notes, counters);
  assert.equal(memoryOverview({ configured: true, workspaces: [{ name: 'w', code: null, workspace }] }).workspaces[0].workspace?.notes, undefined);
  assert.equal(memoryOverview({ configured: true, workspaces: [{ name: 'w', code: null, workspace: { ...workspace, notes: null } }] }).workspaces[0].workspace?.notes, null);
});
