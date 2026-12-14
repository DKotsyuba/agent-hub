/** Task priority writes against a synthetic Agent Memory resident. No real resident is contacted. */
import assert from 'node:assert/strict';
import test from 'node:test';
import { createHttp, type Transport } from '../src/http.ts';
import { createMemoryService, type MemoryConfig } from '../src/memory.ts';
import type { ObservationClient } from '../src/observer.ts';
import { canaryNotes } from '../../packages/client/fixtures/memory-notes.ts';
import { notesResident, serveResident } from './notes-resident.ts';

const PATH = '/api/memory/notes/priority';
const ORIGIN = 'https://hub.example.test';
const WORKSPACE = 'canary-main';
const HEADER = 'x-agent-hub-note-priority';
/** The first canary task and its revision as `show note-N` reports it. */
const TASK = canaryNotes(1_800_000_000_000).find(item => item.category === 'task' && item.detail?.revision != null)!;
const NOTE = canaryNotes(1_800_000_000_000).find(item => item.category !== 'task')!;
const WRITE = { workspace: WORKSPACE, id: TASK.id, expect_revision: TASK.detail!.revision!, priority: 'p0' };
const update = (input: typeof WRITE) => ({ version: 1, method: 'note_update', selection: { workspace: WORKSPACE }, arguments: { id: input.id, expect_revision: input.expect_revision, fields: { priority: input.priority } } });

/** Unrelated observations must never be reached by the priority write. */
const observer: ObservationClient = {
  async read(resource) { throw new Error('unexpected observation: ' + resource); },
  async close() {},
};

/** Calls the real HTTP handler with the headers of the private gateway over a fixture resident. */
async function handler(config: Pick<MemoryConfig, 'workspaces' | 'discoverWorkspaces'> = { workspaces: [WORKSPACE] }, behavior: (request: Record<string, any>) => unknown = notesResident()) {
  const resident = await serveResident(behavior);
  const memory = createMemoryService(async () => ({ socket: resident.path, uid: null, ...config }));
  const http = createHttp(observer, { localHost: 'localhost', publicOrigin: ORIGIN, release: '0.0.0', webRoot: '/nonexistent', memory });
  return {
    resident,
    close: async () => { await http.close(); await resident.close(); },
    send(input: unknown = WRITE, options: { headers?: Record<string, string>; transport?: Transport; method?: string; query?: string } = {}) {
      const method = options.method ?? 'POST';
      const headers = { host: 'localhost', origin: ORIGIN, 'sec-fetch-site': 'same-origin', 'content-type': 'application/json', [HEADER]: '1', ...options.headers };
      return http.fetch(new Request('http://localhost' + PATH + (options.query ?? ''), {
        method, headers, body: method === 'POST' ? typeof input === 'string' ? input : JSON.stringify(input) : undefined,
      }), undefined, options.transport ?? 'unix');
    },
  };
}

test('a priority change reads the task once, sends exactly one note_update with only the priority field and is never retried', async () => {
  const http = await handler();
  try {
    const response = await http.send();
    assert.equal(response.status, 200);
    assert.equal(response.headers.get('cache-control'), 'no-store');
    assert.deepEqual(await response.json(), { workspace: WORKSPACE, id: TASK.id, priority: 'p0' });
    const methods = http.resident.requests.map(request => request.method);
    assert.deepEqual(methods, ['show', 'note_update']);
    assert.deepEqual(http.resident.requests[0].arguments, { reference: TASK.id });
    assert.deepEqual(http.resident.requests[1], update(WRITE));
  } finally { await http.close(); }
});

test('clearing the priority sends null, and the next list read shows the task without one', async () => {
  const notes = canaryNotes(1_800_000_000_000);
  const http = await handler({ workspaces: [WORKSPACE] }, notesResident({ notes }));
  try {
    const response = await http.send({ ...WRITE, priority: null });
    assert.equal(response.status, 200);
    assert.equal(http.resident.requests.filter(request => request.method === 'note_update').length, 1);
    const after = notes.find(item => item.id === TASK.id)!;
    assert.equal(after.detail!.priority, null);
    assert.equal(after.detail!.revision, TASK.detail!.revision! + 1);
  } finally { await http.close(); }
});

test('a stale revision or another note is refused before any write is sent', async () => {
  const http = await handler();
  try {
    const stale = await http.send({ ...WRITE, expect_revision: WRITE.expect_revision + 1 });
    assert.equal(stale.status, 409);
    const body = await stale.json();
    assert.equal(body.error.code, 'priority_conflict');
    assert.equal(body.error.retryable, false);
    // A note of another category is never written, whatever revision is named.
    for (const expect_revision of [NOTE.detail!.revision!, WRITE.expect_revision]) {
      const other = await http.send({ ...WRITE, id: NOTE.id, expect_revision });
      assert.equal(other.status, 400);
      assert.equal((await other.json()).error.code, 'invalid_request');
    }
    assert.deepEqual(http.resident.requests.map(request => request.method), ['show', 'show', 'show']);
  } finally { await http.close(); }
});

test('a mismatched note or workspace in the show reply never authorizes a write', async () => {
  for (const text of ['note-999 · task · active · rev 1 · canary-main', TASK.id + ' · task · active · rev 1 · other']) {
    const http = await handler({ workspaces: [WORKSPACE] }, () => ({ version: 1, result: { text, data: {} } }));
    try {
      assert.equal((await http.send()).status, 502);
      assert.deepEqual(http.resident.requests.map(request => request.method), ['show']);
    } finally { await http.close(); }
  }
});

test('the private guard refuses invalid authority, body or workspace before sending a resident request', async () => {
  const http = await handler();
  const invalidBodies = [
    'null', '[]', '{', { ...WRITE, ignored: true }, { ...WRITE, priority: 'p4' }, { ...WRITE, priority: 'P0' }, { ...WRITE, priority: undefined },
    { ...WRITE, priority: 1 }, { ...WRITE, priority: '' }, { ...WRITE, id: 'note-' }, { ...WRITE, id: 'note-x' }, { ...WRITE, id: '../note-1' },
    { ...WRITE, expect_revision: -1 }, { ...WRITE, expect_revision: 1.5 }, { ...WRITE, expect_revision: '3' }, { ...WRITE, workspace: '../other' },
  ];
  try {
    const invalidAuthority: Array<[number, Parameters<typeof http.send>[1]]> = [
      [400, { headers: { host: 'other.example.test' } }],
      [403, { headers: { origin: 'https://other.example.test' } }],
      [403, { headers: { 'sec-fetch-site': 'same-site' } }],
      [403, { headers: { [HEADER]: '0', 'x-agent-hub-settings': '1' } }],
      [403, { transport: 'loopback' }],
      [400, { headers: { 'content-type': 'text/plain' } }],
      [400, { headers: { 'content-length': '1025' } }],
      [400, { query: '?workspace=canary-main' }],
      [405, { method: 'GET' }],
    ];
    for (const [status, options] of invalidAuthority) {
      const response = await http.send(WRITE, options);
      assert.equal(response.status, status, JSON.stringify(options));
      assert.equal(response.headers.get('cache-control'), 'no-store');
      assert.equal(response.headers.get('access-control-allow-origin'), null);
    }
    for (const body of invalidBodies) assert.equal((await http.send(body)).status, 400, JSON.stringify(body));
    assert.equal((await http.send({ ...WRITE, workspace: 'unknown' })).status, 404);
    assert.deepEqual(http.resident.requests, []);
  } finally { await http.close(); }
});

test('note refusals inside a well-formed envelope keep a safe code without diagnostics, and the write is sent once', async () => {
  // The resident's own shape: `result.data.error.code` in an envelope that is otherwise a success.
  const cases = [
    ['note_conflict', 409, 'priority_conflict'], ['note_forbidden', 403, 'forbidden'], ['note_quota', 429, 'priority_quota'],
    ['note_unknown', 503, 'priority_refused'],
  ] as const;
  for (const [error, status, code] of cases) {
    const http = await handler({ workspaces: [WORKSPACE] }, notesResident({ refuseUpdate: error }));
    try {
      const response = await http.send();
      assert.equal(response.status, status, error);
      const text = await response.text();
      assert.equal(JSON.parse(text).error.code, code);
      assert.equal(JSON.parse(text).error.retryable, false);
      assert.doesNotMatch(text, /note_|Private diagnostic/);
      assert.equal(http.resident.requests.filter(request => request.method === 'note_update').length, 1);
    } finally { await http.close(); }
  }
});

test('envelope refusals keep a safe code too', async () => {
  const cases = [
    ['unauthorized', 403, 'forbidden'], ['unsupported_method', 422, 'unsupported_capability'], ['invalid_reference', 404, 'not_found'],
    ['invalid_request', 400, 'invalid_request'], ['revision_conflict', 409, 'priority_conflict'],
  ] as const;
  for (const [error, status, code] of cases) {
    const http = await handler({ workspaces: [WORKSPACE] }, (request): unknown => request.method === 'note_update' ? { version: 1, error } : notesResident()(request));
    try {
      const response = await http.send();
      assert.equal(response.status, status, error);
      assert.equal((await response.json()).error.code, code);
      assert.equal(http.resident.requests.filter(request => request.method === 'note_update').length, 1);
    } finally { await http.close(); }
  }
});

test('a reply that is not a complete success about this task is an unknown outcome, never a saved change', async () => {
  const good = { action: 'updated', id: Number(TASK.id.slice(5)), category: 'task', revision: TASK.detail!.revision! + 1 };
  const shapes: unknown[] = [
    { error: null }, { error: {} }, { error: { code: 7 } }, { ...good, error: { code: 'note_conflict' } },
    { ...good, id: good.id + 1 }, { ...good, category: 'fact' }, { ...good, action: 'failed' }, { ...good, revision: 'r2' }, { ...good, revision: null },
    { action: 'updated' }, {}, { action: 'unchanged', id: 'note-101', category: 'task', revision: 2 },
  ];
  for (const data of shapes) {
    const http = await handler({ workspaces: [WORKSPACE] }, (request): unknown => request.method === 'note_update'
      ? { version: 1, result: { text: 'ok', cursor: null, data } } : notesResident()(request));
    try {
      const response = await http.send();
      assert.equal(response.status, 502, JSON.stringify(data));
      assert.equal((await response.json()).error.code, 'outcome_unknown');
      assert.equal(http.resident.requests.filter(request => request.method === 'note_update').length, 1);
    } finally { await http.close(); }
  }
  // A paged reply is truncated: its continuation is not a complete success either.
  const paged = await handler({ workspaces: [WORKSPACE] }, (request): unknown => request.method === 'note_update'
    ? { version: 1, result: { text: 'ok', cursor: 'o1', data: good } } : notesResident()(request));
  try { assert.equal((await paged.send()).status, 502); } finally { await paged.close(); }
  // The complete shapes are applied: `unchanged` when the priority is already the one sent.
  const http = await handler();
  try {
    assert.equal((await http.send({ ...WRITE, priority: TASK.detail!.priority })).status, 200);
    assert.equal(http.resident.requests.filter(request => request.method === 'note_update').length, 1);
  } finally { await http.close(); }
});

test('a write requires a configured workspace or one that opt-in discovery lists now', async () => {
  const noDiscovery = await handler({ workspaces: [] });
  try {
    assert.equal((await noDiscovery.send()).status, 404);
    assert.deepEqual(noDiscovery.resident.requests, []);
  } finally { await noDiscovery.close(); }
  const listed = await handler({ workspaces: [], discoverWorkspaces: true }, (request): unknown => request.method === 'workspace_list'
    ? { version: 1, result: { text: '', cursor: null, data: { workspaces: [WORKSPACE] } } } : notesResident()(request));
  try {
    assert.equal((await listed.send()).status, 200);
    assert.deepEqual(listed.resident.requests.map(request => request.method), ['workspace_list', 'show', 'note_update']);
  } finally { await listed.close(); }
});

test('a write with a lost reply stays unknown and is never resent; a missing socket or a cancelled request is known unsent', async () => {
  const notes = canaryNotes(1_800_000_000_000);
  const http = await handler({ workspaces: [WORKSPACE] }, (request): unknown => {
    const reply = notesResident({ notes })(request);
    return request.method === 'note_update' ? 'close' : reply;
  });
  try {
    const response = await http.send();
    assert.equal(response.status, 502);
    const { error } = await response.json();
    assert.equal(error.code, 'outcome_unknown');
    assert.equal(error.retryable, false);
    assert.equal(http.resident.requests.filter(request => request.method === 'note_update').length, 1);
  } finally { await http.close(); }
  const missing = await handler({ workspaces: [WORKSPACE] }, () => 'close');
  missing.resident.path = missing.resident.path + '-missing';
  try { assert.equal((await missing.send()).status, 503); } finally { await missing.close(); }
});

test('a resident that predates the note methods reports unsupported without receiving a write', async () => {
  const http = await handler({ workspaces: [WORKSPACE] }, notesResident({ older: true }));
  try {
    const response = await http.send();
    assert.equal(response.status, 503);
    assert.equal(http.resident.requests.map(request => request.method).join(), 'show');
  } finally { await http.close(); }
});
/** The note listing keeps the resident's task order: `p0` first, unset last, and the same order on a later page. */
test('tasks are listed in priority order across pages and no sort argument is sent', async () => {
  const http = await handler();
  const memory = createMemoryService(async () => ({ socket: http.resident.path, uid: null, workspaces: [WORKSPACE] }));
  try {
    const first = await memory.notes({ route: 'memoryNotes', workspace: WORKSPACE, state: 'active', category: 'task', label: null, status: null, assignee: null, after: null, limit: 2 } as never);
    const second = await memory.notes({ route: 'memoryNotes', workspace: WORKSPACE, state: 'active', category: 'task', label: null, status: null, assignee: null, after: first.next, limit: 2 } as never);
    assert.deepEqual([...first.items, ...second.items].map(item => item.id), ['note-102', 'note-101', 'note-103', 'note-104']);
    assert.equal(http.resident.requests.filter(request => request.method === 'note_list').some(request => 'sort' in (request.arguments ?? {})), false);
  } finally { await http.close(); }
});
