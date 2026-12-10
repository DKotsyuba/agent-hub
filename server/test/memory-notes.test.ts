/** Agent Memory notes reads: status counters, show parsing, filtered lists, the review digest and older residents, against a fake resident socket. */
import assert from 'node:assert/strict';
import test from 'node:test';
import { API_RESPONSES } from '@agent-hub/domain';
import { canaryNotes } from '../../packages/client/fixtures/memory-notes.ts';
import { createHttp } from '../src/http.ts';
import { createMemoryService, parseMemoryStatus, parseNotesLine } from '../src/memory.ts';
import { parseNoteShow } from '../src/memory-notes.ts';
import type { NativeResponse, ObservationClient } from '../src/observer.ts';
import { CLOCK, notesLine, notesResident, renderShow, serveResident } from './notes-resident.ts';

/** A read-only observer that memory routes must never touch. */
const observer: ObservationClient = {
  async read(resource): Promise<NativeResponse> { throw new Error('observer must not be used: ' + resource); },
  async close() {},
};

/** Calls a memory route through the real HTTP handler. */
async function route(service: ReturnType<typeof createMemoryService>, path: string) {
  const http = createHttp(observer, { localHost: '127.0.0.1:4173', release: '0.0.0', webRoot: '/nonexistent', memory: service });
  const response = await http.fetch(new Request('http://127.0.0.1:4173' + path, { headers: { host: '127.0.0.1:4173' } }));
  await http.close();
  return { status: response.status, body: await response.json() as any };
}

const canary = canaryNotes(CLOCK);
const find = (id: string) => canary.find(item => item.id === id)!;

test('the Notes status line projects counters, categories, the oldest unverified date and open tasks', () => {
  assert.deepEqual(parseNotesLine('Workspace w\nNotes: 412 live (fact 120, gotcha 88, task 4) · 9 unverified (oldest 2026-12-07) · 14 stale · 3 open tasks · 2 pending projection\n'), {
    live: 412, unverified: 9, oldest: '2026-12-07', stale: 14, openTasks: 3, backlogTasks: 0, pending: 2,
    categories: [{ name: 'fact', count: 120 }, { name: 'gotcha', count: 88 }, { name: 'task', count: 4 }],
  });
  assert.deepEqual(parseNotesLine('Notes: 0 live · 0 unverified · 0 stale · 0 open tasks\n'), { live: 0, unverified: 0, oldest: null, stale: 0, openTasks: 0, backlogTasks: 0, pending: null, categories: [] });
  assert.equal(parseNotesLine('Workspace w\nService ready\n'), null);
  assert.equal(parseNotesLine('Notes: many\n'), null);
  // A 0.8 resident prints the Notes line after the pretty-printed build report; the report must still parse.
  const page = ['Workspace canary-main', 'Service ready', '{', '  "mode": "full",', '  "chunks": 12', '}', notesLine(canary)].join('\n');
  const status = parseMemoryStatus(page);
  assert.deepEqual([status.state, status.build?.mode, status.build?.chunks, status.notes?.unverified], ['ready', 'full', 12, 4]);
  assert.equal(parseMemoryStatus(['Workspace a', 'Service ready'].join('\n')).notes, null);
});

test('show text of every canary note parses back into its detail: fields, anchors, excerpts, history and supersede links', () => {
  for (const item of canary) {
    const parsed = parseNoteShow(renderShow(item, 'canary-main'));
    assert.ok(parsed, item.id);
    assert.deepEqual(parsed, item.detail, item.id);
  }
  const task = parseNoteShow(renderShow(find('note-102'), 'canary-main'))!;
  assert.deepEqual([task.priority, task.assignee, task.parent], ['p0', 'owner', 'note-101']);
  assert.equal(parseNoteShow('Notes · active · none\n'), null);
});

test('show parsing tolerates multi-line fields, a body that mentions Links, control characters and credentials', () => {
  const text = ['note-5 · gotcha · active · rev 3 · w', 'title: T', 'by tail (cli, verified) · created 2026-12-01 · updated 2026-12-02',
    'symptom: first line', 'second line of the symptom', 'severity: high', 'labels: a', '', 'Body mentions Links', '', 'and has a blank line https://user:pw@host.test/x', '\u0007bell',
    '', 'Links', '  triggered_by repo@main:src/a.rs:1-2 (fresh)', '    | let a = 1;', 'Revisions: r3 2026-12-02 cli'].join('\n');
  const parsed = parseNoteShow(text)!;
  assert.deepEqual(parsed.fields, [{ name: 'symptom', value: 'first line second line of the symptom' }, { name: 'severity', value: 'high' }]);
  assert.match(parsed.body, /^Body mentions Links\n\nand has a blank line https:\/\/host\.test\/x\n/);
  assert.doesNotMatch(parsed.body, /pw|\u0007/);
  assert.equal(parsed.anchors.length, 1);
  assert.deepEqual(parsed.anchors[0], { kind: 'triggered_by', target: 'repo@main:src/a.rs:1-2', status: 'fresh', symbol: null, excerpt: ['let a = 1;'] });
  assert.deepEqual(parsed.revisions, ['r3 2026-12-02 cli']);
});

test('a notes page lists filtered notes with their detail and sends only read methods', async () => {
  const fake = await serveResident(notesResident());
  try {
    const service = createMemoryService(async () => ({ socket: fake.path, uid: null, workspaces: ['canary-main'] }));
    const base = { route: 'memoryNotes', workspace: 'canary-main', category: null, state: 'active', label: null, status: null, assignee: null, after: null, limit: 10 } as const;
    const all = await service.notes({ ...base });
    assert.equal(all.support, 'ok');
    assert.equal(all.total, 14);
    assert.equal(all.items.length, 10);
    assert.equal(all.next, 'o10');
    assert.ok(all.items.every(item => item.detail !== null));
    const next = await service.notes({ ...base, after: 'o10' });
    assert.equal(next.items.length, 4);
    assert.equal(next.next, null);
    const tasks = await service.notes({ ...base, category: 'task', status: 'blocked' });
    assert.deepEqual(tasks.items.map(item => [item.id, item.detail?.priority, item.detail?.assignee]), [['note-102', 'p0', 'owner']]);
    const gotchas = await service.notes({ ...base, category: 'gotcha', label: 'socket' });
    assert.deepEqual(gotchas.items.map(item => item.id), ['note-57']);
    assert.deepEqual(gotchas.items[0].detail?.anchors.map(anchor => [anchor.kind, anchor.status]), [['triggered_by', 'fresh']]);
    const stale = await service.notes({ ...base, state: 'stale' });
    assert.ok(stale.items.length >= 4 && stale.items.every(item => item.stale !== null));
    assert.deepEqual(new Set(fake.requests.map(request => request.method)), new Set(['note_list', 'show']));
    assert.ok(fake.requests.every(request => request.version === 1 && request.selection.workspace === 'canary-main'));
    assert.deepEqual(fake.requests[0].arguments, { state: 'active', limit: 10 });
    assert.equal(fake.requests.filter(request => request.method === 'note_list' && request.cursor === 'o10').length, 1);
  } finally { await fake.close(); }
});

test('the review digest is requested only for a non-empty queue, never acknowledges, and reports the oldest samples with reasons', async () => {
  const fake = await serveResident(notesResident());
  const empty = await serveResident(notesResident({ notes: canary.filter(item => item.state !== 'unverified') }));
  try {
    const digest = await createMemoryService(async () => ({ socket: fake.path, uid: null, workspaces: [] })).digest('canary-main');
    assert.equal(digest.unverified, 4);
    assert.equal(digest.batch, 'b-canary-03');
    assert.match(digest.oldestAt ?? '', /^\d{4}-\d{2}-\d{2}T03:41:00Z$/);
    assert.equal(digest.sample.length, 3);
    assert.equal(digest.sample[0].reason !== null, true);
    const sent = fake.requests.find(request => request.method === 'review_digest')!;
    assert.deepEqual(sent.arguments, {});
    assert.equal(JSON.stringify(fake.requests).includes('ack'), false);
    const none = await createMemoryService(async () => ({ socket: empty.path, uid: null, workspaces: [] })).digest('canary-main');
    assert.deepEqual([none.unverified, none.sample, none.notify], [0, [], false]);
    assert.equal(empty.requests.some(request => request.method === 'review_digest'), false);
  } finally { await fake.close(); await empty.close(); }
});

test('a resident without note methods reads as unsupported while its status still works, never as an empty list', async () => {
  const fake = await serveResident(notesResident({ older: true }));
  try {
    const service = createMemoryService(async () => ({ socket: fake.path, uid: null, workspaces: ['canary-main'] }));
    const page = await service.notes({ route: 'memoryNotes', workspace: 'canary-main', category: null, state: 'active', label: null, status: null, assignee: null, after: null, limit: 10 });
    assert.deepEqual([page.support, page.total, page.items.length], ['unsupported', 0, 0]);
    const overview = await service.overview();
    assert.equal(overview.workspaces[0].workspace?.notes, null);
    const { body } = await route(service, '/api/v1/memory/notes?workspace=canary-main');
    assert.equal(API_RESPONSES.memoryNotes(body).data?.support, 'unsupported');
    assert.equal(body.observations[0].outcome, 'incompatible');
  } finally { await fake.close(); }
});

test('a dead resident stays an unavailable source and a refusal keeps its safe code', async () => {
  const missing = createMemoryService(async () => ({ socket: '/nonexistent/memory.sock', uid: null, workspaces: [] }));
  const gone = await route(missing, '/api/v1/memory/notes?workspace=canary-main');
  assert.deepEqual([gone.status, gone.body.data, gone.body.observations[0].outcome], [200, null, 'unavailable']);
  const fake = await serveResident(notesResident({ refuse: 'index_building' }));
  try {
    const { body } = await route(createMemoryService(async () => ({ socket: fake.path, uid: null, workspaces: [] })), '/api/v1/memory/notes?workspace=canary-main');
    assert.deepEqual([body.data, body.observations[0].outcome, body.observations[0].issue.code], [null, 'unavailable', 'index_building']);
  } finally { await fake.close(); }
});

test('notes routes validate their query and decode through the shared response schema', async () => {
  const fake = await serveResident(notesResident());
  try {
    const service = createMemoryService(async () => ({ socket: fake.path, uid: null, workspaces: [] }));
    const ok = await route(service, '/api/v1/memory/notes?workspace=canary-main&category=task&state=active&limit=5');
    assert.equal(ok.status, 200);
    assert.equal(API_RESPONSES.memoryNotes(ok.body).data?.items.length, 4);
    // The Hub-wide `cursor` parameter is a signed inventory cursor; the notes continuation uses its own `after`.
    const first = API_RESPONSES.memoryNotes((await route(service, '/api/v1/memory/notes?workspace=canary-main')).body).data!;
    assert.equal(first.next, 'o10');
    const second = await route(service, '/api/v1/memory/notes?workspace=canary-main&after=' + first.next);
    assert.equal(second.status, 200);
    assert.deepEqual([API_RESPONSES.memoryNotes(second.body).data?.items.length, API_RESPONSES.memoryNotes(second.body).data?.next], [4, null]);
    const digest = await route(service, '/api/v1/memory/notes/digest?workspace=canary-main');
    assert.equal(API_RESPONSES.memoryNotesDigest(digest.body).data?.unverified, 4);
    for (const bad of ['/api/v1/memory/notes', '/api/v1/memory/notes?workspace=w&category=nope', '/api/v1/memory/notes?workspace=w&state=forgotten', '/api/v1/memory/notes?workspace=w&limit=21',
      '/api/v1/memory/notes?workspace=w&after=abc', '/api/v1/memory/notes?workspace=w&label=a%20b', '/api/v1/memory/notes?workspace=w&extra=1', '/api/v1/memory/notes/digest']) {
      assert.equal((await route(service, bad)).status, 400, bad);
    }
  } finally { await fake.close(); }
});
