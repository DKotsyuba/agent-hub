/** Agent Memory notes reads: status counters, show parsing, filtered lists, the review digest and older residents, against a fake resident socket. */
import assert from 'node:assert/strict';
import test from 'node:test';
import { API_RESPONSES } from '@agent-hub/domain';
import { canaryDocuments, canaryMixed, canaryNotes } from '../../packages/client/fixtures/memory-notes.ts';
import { createHttp } from '../src/http.ts';
import { createMemoryService, parseMemoryStatus, parseNotesLine } from '../src/memory.ts';
import type { MemoryNotesPage, NoteItem } from '@agent-hub/domain';
import { dropDocuments, parseNoteShow } from '../src/memory-notes.ts';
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
    // Probe the new producer contract, then reuse the old resident's page when no documents matched.
    assert.deepEqual(fake.requests[0].arguments, { state: 'active', limit: 10, notes_only: true, include_detail: true });
    assert.deepEqual(fake.requests[1].arguments, { state: 'active', category: 'document', limit: 1 });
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

/** The default notes query of these tests; every field is overridable. */
type NotesArgs = Parameters<ReturnType<typeof createMemoryService>['notes']>[0];
const base: NotesArgs = { route: 'memoryNotes', workspace: 'canary-main', category: null, state: 'active', label: null, status: null, assignee: null, after: null, limit: 10 };

/** A plain active fact listed `updated` (a date) with an id, cloned from a canary note so it has a readable detail. */
const plain = (id: number, updated: string): NoteItem => ({ ...find('note-90'), id: 'note-' + id, title: 'Plain fact ' + id, updated });
/** A document row cloned from the canary documents. */
const document = (id: number, updated: string, state = 'active'): NoteItem => ({ ...canaryDocuments(CLOCK)[0], id: 'note-' + id, title: 'Document ' + id, updated, state });

/** Walks every page of one query through the service, with a bound against a loop that does not end. */
async function walk(service: ReturnType<typeof createMemoryService>, query: Partial<NotesArgs> = {}): Promise<MemoryNotesPage[]> {
  const pages: MemoryNotesPage[] = [];
  let after: string | null = null;
  for (let turn = 0; turn < 60; turn++) {
    const page: MemoryNotesPage = await service.notes({ ...base, ...query, after });
    pages.push(page);
    if (!page.next) return pages;
    after = page.next;
  }
  throw new Error('the pages did not end');
}

/** Serves a note set through a fake resident and hands the service plus the recorded requests to `check`. */
async function withResident(notes: NoteItem[], check: (service: ReturnType<typeof createMemoryService>, requests: Record<string, any>[]) => Promise<void>, options: { withoutDocuments?: boolean } = {}) {
  const fake = await serveResident(notesResident({ notes, ...options }));
  try { await check(createMemoryService(async () => ({ socket: fake.path, uid: null, workspaces: ['canary-main'] })), fake.requests); } finally { await fake.close(); }
}

test('mixed documents and notes: the list never shows a document, in any page size, and its total counts notes only', async () => {
  const mixed = canaryMixed(CLOCK);
  const documentIds = new Set(mixed.filter(item => item.category === 'document').map(item => item.id));
  await withResident(mixed, async (service, requests) => {
    for (const [state, expected] of [['active', 14], ['unverified', 4], ['superseded', 1]] as const) {
      for (const limit of [1, 3, 5, 10, 20]) {
        const pages = await walk(service, { state, limit });
        const ids = pages.flatMap(page => page.items.map(item => item.id));
        assert.equal(new Set(ids).size, ids.length, state + ' ' + limit + ' repeats a note');
        assert.equal(ids.length, expected, state + ' ' + limit);
        assert.ok(ids.every(id => !documentIds.has(id)), state + ' ' + limit + ' lists a document');
        assert.ok(pages.every(page => page.total === expected), state + ' ' + limit + ' total');
        // Every page but the last is full: a document gap never shortens a page that has a successor.
        assert.ok(pages.slice(0, -1).every(page => page.items.length === limit), state + ' ' + limit + ' short page');
        assert.ok(pages.every(page => page.items.length > 0 || pages.length === 1));
      }
    }
    // Documents are never fetched: no `show` names one, and no note body of the long documents is read.
    const shown = requests.filter(request => request.method === 'show').map(request => request.arguments.reference);
    assert.ok(shown.length > 0 && shown.every(id => !documentIds.has(id)));
    assert.deepEqual(new Set(requests.map(request => request.method)), new Set(['note_list', 'show']));
    // An explicit note category is the resident's own filter: no document read is added for it.
    const before = requests.length;
    const gotchas = await service.notes({ ...base, category: 'gotcha' });
    assert.deepEqual([gotchas.total, gotchas.items.map(item => item.id)], [2, ['note-57', 'note-31']]);
    assert.equal(requests.slice(before).some(request => request.arguments?.category === 'document'), false);
    // Every document count is a one-row read.
    assert.ok(requests.filter(request => request.arguments?.category === 'document').every(request => request.arguments.limit === 1));
  });
});

test('a page that begins with documents is filled from the notes behind them and continues exactly after its last row', async () => {
  // The newest rows are documents; all notes are older.
  const notes = [...Array.from({ length: 12 }, (_, index) => document(500 + index, '2026-12-01')), ...Array.from({ length: 25 }, (_, index) => plain(600 + index, '2026-11-' + String(10 + index % 10).padStart(2, '0')))];
  await withResident(notes, async (service, requests) => {
    const first = await service.notes({ ...base, limit: 10 });
    assert.equal(first.items.length, 10);
    assert.equal(first.total, 25);
    assert.ok(first.items.every(item => item.category === 'fact'));
    const pages = await walk(service, { limit: 10 });
    assert.deepEqual(pages.map(page => page.items.length), [10, 10, 5]);
    assert.equal(new Set(pages.flatMap(page => page.items.map(item => item.id))).size, 25);
    assert.equal(pages.at(-1)!.next, null);
    // The first read asked for room for the documents too and the walk never exceeded the bounded scan.
    const lists = requests.filter(request => request.method === 'note_list' && request.arguments.category !== 'document' && !request.arguments.include_detail);
    assert.equal(lists[0].arguments.limit, 20);
    assert.ok(lists.length <= pages.length * 5 + 1);
    assert.ok(lists.every(request => request.arguments.limit <= 20));
  });
});

test('a notes page that is only documents continues past them instead of coming back empty while notes remain', async () => {
  // 130 newest rows are documents: more than the bounded scan of one page can skip.
  const notes = [...Array.from({ length: 130 }, (_, index) => document(1000 + index, '2026-12-05')), plain(5, '2026-11-02'), plain(6, '2026-11-01'), plain(7, '2026-10-30')];
  await withResident(notes, async (service, requests) => {
    const first = await service.notes({ ...base, limit: 10 });
    assert.equal(first.total, 3);
    // The scan stops at its read budget: a short page that still points at the rows it did not read.
    assert.deepEqual([first.items.length, first.next], [0, 'o100']);
    assert.ok(requests.filter(request => request.method === 'note_list' && request.arguments.category !== 'document' && !request.arguments.include_detail).length <= 5);
    const second = await service.notes({ ...base, limit: 10, after: first.next });
    assert.deepEqual([second.items.map(item => item.id), second.next, second.total], [['note-5', 'note-6', 'note-7'], null, 3]);
    assert.equal(requests.some(request => request.method === 'show' && /^note-1\d{3}$/.test(request.arguments.reference)), false);
    // A workspace that holds nothing but documents lists no notes at all and says so with a total of zero.
    const only = notes.slice(0, 130);
    await withResident(only, async other => {
      const page = await other.notes({ ...base });
      assert.deepEqual([page.items, page.total, page.support], [[], 0, 'ok']);
      assert.equal(page.next === null || (await other.notes({ ...base, after: page.next })).items.length === 0, true);
    });
  });
});

test('documents at the end of the listing never leave a Show more control behind the last note', async () => {
  const notes = [...Array.from({ length: 10 }, (_, index) => plain(700 + index, '2026-12-0' + (1 + index % 9))), ...Array.from({ length: 4 }, (_, index) => document(800 + index, '2026-01-0' + (1 + index)))];
  await withResident(notes, async service => {
    const page = await service.notes({ ...base, limit: 10 });
    assert.deepEqual([page.items.length, page.next, page.total], [10, null, 10]);
    // With a smaller page the continuation is exact: the second page is the last and ends cleanly.
    const small = await walk(service, { limit: 4 });
    assert.deepEqual(small.map(item => [item.items.length, item.next === null]), [[4, false], [4, false], [2, true]]);
  });
});

test('the unverified queue and its digest leave documents out: count, sample, oldest date and the cause text', async () => {
  const mixed = canaryMixed(CLOCK);
  await withResident(mixed, async (service, requests) => {
    const digest = await service.digest('canary-main');
    // Four unverified notes plus two unverified documents are in the resident's queue.
    assert.equal(digest.unverified, 4);
    assert.ok(digest.sample.length > 0 && digest.sample.every(sample => sample.category !== 'document'));
    // The oldest unverified item is a document, so the resident's oldest date is not a note's and is withheld.
    assert.equal(digest.oldestAt, null);
    assert.equal(digest.why, null);
    assert.equal(requests.some(request => request.method === 'review_digest' && request.arguments.ack !== undefined), false);
  });
  // With no document ahead of the notes the resident's oldest date is kept.
  await withResident([...canaryNotes(CLOCK), ...canaryDocuments(CLOCK).filter(item => item.id === 'note-212')], async service => {
    const digest = await service.digest('canary-main');
    assert.equal(digest.unverified, 4);
    assert.match(digest.oldestAt ?? '', /^\d{4}-\d{2}-\d{2}T/);
    assert.equal(digest.why, null);
  });
  // Documents alone make no queue: the digest is not even requested.
  await withResident(canaryDocuments(CLOCK), async (service, requests) => {
    assert.deepEqual([(await service.digest('canary-main')).unverified, requests.some(request => request.method === 'review_digest')], [0, false]);
  });
});

test('the workspace notes counters, including the unverified badge, count notes only', async () => {
  await withResident(canaryMixed(CLOCK), async (service, requests) => {
    const notes = (await service.overview()).workspaces[0].workspace?.notes;
    assert.ok(notes);
    const plainSummary = parseNotesLine(notesLine(canary))!;
    assert.deepEqual([notes.live, notes.unverified, notes.stale, notes.openTasks, notes.backlogTasks], [plainSummary.live, plainSummary.unverified, plainSummary.stale, plainSummary.openTasks, plainSummary.backlogTasks]);
    assert.equal(notes.categories.some(item => item.name === 'document'), false);
    assert.deepEqual(notes.categories, plainSummary.categories);
    assert.equal(notes.oldest, null);
    // Only the unverified document count and the stale documents were read besides status.
    assert.deepEqual(requests.filter(request => request.method === 'note_list')
      .map(request => [request.arguments.state, request.arguments.category, request.arguments.limit]).sort(),
      [['stale', 'document', 20], ['unverified', 'document', 1]]);
  });
  await withResident(canaryDocuments(CLOCK), async service => {
    const notes = (await service.overview()).workspaces[0].workspace?.notes;
    assert.deepEqual([notes?.live, notes?.unverified, notes?.categories], [0, 0, []]);
  });
  // A workspace without documents makes no extra read.
  await withResident(canary, async (service, requests) => {
    assert.equal((await service.overview()).workspaces[0].workspace?.notes?.unverified, 4);
    assert.equal(requests.every(request => request.method === 'status'), true);
  });
});

test('the stale counter subtracts only live stale documents, never a stale superseded one, and is withheld when it cannot be exact', async () => {
  const staleDocument = (id: number, state: string): NoteItem => ({ ...document(id, '2026-12-01', state), stale: 'lines-changed' });
  const expected = parseNotesLine(notesLine(canary))!.stale!;
  assert.ok(expected > 0);
  // A stale superseded document is outside the resident's stale count; a stale active one is inside it.
  await withResident([...canary, staleDocument(900, 'superseded'), staleDocument(901, 'active'), staleDocument(902, 'superseded')], async service => {
    assert.equal((await service.overview()).workspaces[0].workspace?.notes?.stale, expected);
  });
  await withResident([...canary, staleDocument(900, 'superseded')], async service => {
    assert.equal((await service.overview()).workspaces[0].workspace?.notes?.stale, expected);
  });
  // More stale documents than the bounded read covers: the figure is withheld, not guessed.
  await withResident([...canary, document(899, '2026-12-01'), ...Array.from({ length: 61 }, (_, index) => staleDocument(1000 + index, 'superseded'))], async service => {
    const notes = (await service.overview()).workspaces[0].workspace?.notes;
    assert.deepEqual([notes?.stale, notes?.unverified, notes?.live], [null, 4, parseNotesLine(notesLine(canary))!.live]);
  });
});

test('a resident that predates documents keeps its totals and cursors, with no document count claimed from it', async () => {
  await withResident(canary, async (service, requests) => {
    const pages = await walk(service, { limit: 10 });
    assert.deepEqual(pages.map(page => [page.items.length, page.total, page.next]), [[10, 14, 'o10'], [4, 14, null]]);
    // The probe is refused as an unknown category, so the first read keeps the caller's page size.
    assert.equal(requests.filter(request => request.method === 'note_list' && request.arguments.category !== 'document')[0].arguments.limit, 10);
  }, { withoutDocuments: true });
  // Rows of a document that slipped through such a resident still never reach the list, and the total is then not claimed.
  await withResident(canaryMixed(CLOCK), async service => {
    const page = await service.notes({ ...base, limit: 20 });
    assert.ok(page.items.every(item => item.category !== 'document'));
    assert.equal(page.total, null);
    assert.equal(API_RESPONSES.memoryNotes({ data: page, observations: [{ source: 'memory', outcome: 'ok', producerAtMs: null, observedAtMs: 0 }] }).data?.total, null);
  }, { withoutDocuments: true });
});

test('dropDocuments keeps unreadable counts, clears the oldest date a document may hold and never goes below zero', () => {
  const summary = { live: 10, unverified: 3, oldest: '2026-12-01', stale: 2, openTasks: 1, backlogTasks: 0, pending: null, categories: [{ name: 'document', count: 4 }, { name: 'fact', count: 6 }] };
  assert.deepEqual(dropDocuments(summary, { live: 4, unverified: 0, stale: 0 }), { ...summary, live: 6, categories: [{ name: 'fact', count: 6 }] });
  assert.deepEqual(dropDocuments(summary, { live: 4, unverified: 1, stale: 1 }), { ...summary, live: 6, unverified: 2, stale: 1, oldest: null, categories: [{ name: 'fact', count: 6 }] });
  assert.deepEqual(dropDocuments(summary, { live: 4, unverified: null, stale: null }), { ...summary, live: 6, stale: null, categories: [{ name: 'fact', count: 6 }] });
  assert.deepEqual(dropDocuments(summary, { live: 40, unverified: 9, stale: 9 }), { ...summary, live: 0, unverified: 0, stale: 0, oldest: null, categories: [{ name: 'fact', count: 6 }] });
});

test('the HTTP notes route hides documents and its response decodes through the shared schema', async () => {
  await withResident(canaryMixed(CLOCK), async service => {
    const { status, body } = await route(service, '/api/v1/memory/notes?workspace=canary-main&limit=20');
    assert.equal(status, 200);
    const page = API_RESPONSES.memoryNotes(body).data!;
    assert.deepEqual([page.total, page.items.length, page.next], [14, 14, null]);
    assert.ok(page.items.every(item => item.category !== 'document'));
    assert.equal((await route(service, '/api/v1/memory/notes?workspace=canary-main&category=document')).status, 400);
  });
});

test('experiment notes retain state, fields and dependency traces through the HTTP list', async () => {
  const base = find('note-31');
  const item: NoteItem = {
    ...base, category: 'experiment',
    dependency_warnings: [{ issue: 19, possible: true, target: 'dataset:v3', reason: 'Possible missing rows',
      trace: [{ source: 'note-32@2', kind: 'source', target: 'dataset:v3' }] }],
    detail: { ...base.detail!, fields: [
      { name: 'metrics', value: '{"returns":{"source":"note-31","value":2}}' },
      { name: 'subject', value: 'Sample run' },
    ] },
  };
  const fake = await serveResident(notesResident({ notes: [item] }));
  try {
    const service = createMemoryService(async () => ({ socket: fake.path, uid: null, workspaces: [] }));
    const response = await route(service, '/api/v1/memory/notes?workspace=canary-main&category=experiment');
    assert.equal(response.status, 200);
    const decoded = API_RESPONSES.memoryNotes(response.body).data?.items[0];
    assert.equal(decoded?.state, item.state);
    assert.deepEqual(decoded?.dependency_warnings, item.dependency_warnings);
    assert.deepEqual(decoded?.detail?.fields, item.detail?.fields);
    assert.deepEqual(fake.requests.map(request => request.method), ['note_list', 'show']);
  } finally { await fake.close(); }
});

test('native notes-only list, summary and digest use exact producer results without per-note reads', async () => {
  const summary = parseNotesLine(notesLine(canary))!;
  const item = find('note-31');
  const first = { ...item, detail: { ...item.detail!, body: 'Notes at https://token@docs.example/item\u0000.' } };
  const last = find('note-57');
  const fake = await serveResident(request => {
    const data = (body: unknown) => ({ version: 1, result: { text: 'Unused producer display', cursor: null, data: body } });
    if (request.method === 'status') return { version: 1, result: {
      text: 'Workspace canary-main\nService ready\n' + notesLine(canaryMixed(CLOCK)), cursor: null, data: { notes_summary: summary },
    } };
    if (request.method === 'note_list') {
      assert.equal(request.arguments.notes_only, true);
      if (request.arguments.state === 'unverified') return data({ notes_only: true, total: 4, items: [], cursor: null });
      assert.equal(request.arguments.include_detail, true);
      return request.cursor === 'o1' ? data({ notes_only: true, total: 2, items: [last] })
        : data({ notes_only: true, total: 2, items: [first], cursor: 'o1' });
    }
    assert.equal(request.method, 'review_digest');
    assert.deepEqual(request.arguments, { notes_only: true });
    return data({ notes_only: true, unverified: 4, oldest_at: '2026-11-08T03:41:00Z', batch: null,
      sample: [{ id: 'note-31', category: item.category, title: item.title, reason: null }], notify: false, why: null });
  });
  const service = createMemoryService(async () => ({ socket: fake.path, uid: null, workspaces: ['canary-main'] }));
  try {
    assert.deepEqual((await service.overview()).workspaces[0].workspace?.notes, summary);
    const pages = await walk(service, { limit: 2 });
    assert.deepEqual(pages.map(page => [page.total, page.next, page.items.map(note => note.id)]),
      [[2, 'o1', ['note-31']], [2, null, ['note-57']]]);
    assert.equal(pages[0].items[0].detail?.body, 'Notes at https://docs.example/item .');
    assert.deepEqual(pages[1].items[0].detail?.anchors, last.detail?.anchors);
    const digest = await service.digest('canary-main');
    assert.deepEqual([digest.unverified, digest.oldestAt, digest.notify, digest.why], [4, '2026-11-08T03:41:00Z', false, null]);
    assert.deepEqual(fake.requests.map(request => request.method), ['status', 'note_list', 'note_list', 'note_list', 'review_digest']);
  } finally { await fake.close(); }
});

test('native notes-only empty digest never opens a writer or falls back to document counts', async () => {
  const fake = await serveResident(request => {
    assert.equal(request.method, 'note_list');
    assert.deepEqual(request.arguments, { state: 'unverified', limit: 1, notes_only: true });
    return { version: 1, result: { text: '', cursor: null, data: { notes_only: true, total: 0, items: [] } } };
  });
  try {
    const service = createMemoryService(async () => ({ socket: fake.path, uid: null, workspaces: ['canary-main'] }));
    assert.equal((await service.digest('canary-main')).unverified, 0);
    assert.equal(fake.requests.length, 1);
  } finally { await fake.close(); }
});
