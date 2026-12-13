/** Exercises Markdown migration through the HTTP handler and a disposable Memory socket. */
import assert from 'node:assert/strict';
import { test } from 'node:test';
import { createHttp, type Transport } from '../src/http.ts';
import { createMemoryService } from '../src/memory.ts';
import { MEMORY_MIGRATION_PATH } from '../src/memory-migration.ts';
import type { ObservationClient } from '../src/observer.ts';
import { serveResident } from './notes-resident.ts';

const WORKSPACE = 'canary-main';
const PLAN = 'a'.repeat(64);
const LOCAL_HOST = 'localhost';
const PUBLIC_ORIGIN = 'https://hub.example.test';
const PATH = MEMORY_MIGRATION_PATH;

/** Migration talks directly to Memory and must never dispatch to the observer. */
const observer: ObservationClient = {
  async read() { throw new Error('Migration must not use the observer'); },
  async close() {},
};

/** A resident page with the default preview for the current plan. */
function preview(fields: Record<string, unknown> = {}) {
  return { workspace: WORKSPACE, state: 'ready', plan: PLAN, can_scan: true, can_apply: true,
    files: 1, sections: 2, adds: 1, duplicates: 1, review: 0, protected: 1, rows: [], next: null, error: null, ...fields };
}

/** Wraps a structured preview with producer-only prose that should never be projected. */
function page(data: unknown, cursor: unknown = null) {
  return { version: 1, result: { text: 'Private producer detail', cursor, data } };
}

/** Provides one HTTP handler that can reach only the supplied synthetic socket. */
async function withMigration(
  behavior: Parameters<typeof serveResident>[0],
  run: (fetch: (path?: string, init?: RequestInit, transport?: Transport) => Promise<Response>, requests: Awaited<ReturnType<typeof serveResident>>['requests']) => Promise<void>,
  workspaces = [WORKSPACE],
) {
  const fake = await serveResident(behavior);
  const memory = createMemoryService(async () => ({ socket: fake.path, uid: null, workspaces }));
  const http = createHttp(observer, { localHost: LOCAL_HOST, publicOrigin: PUBLIC_ORIGIN, release: '0.0.0', webRoot: '/nonexistent', memory });
  try {
    await run((path = PATH, init = {}, transport = 'unix') => {
      const headers = new Headers(init.headers);
      headers.set('host', LOCAL_HOST);
      return http.fetch(new Request('http://' + LOCAL_HOST + path, { ...init, headers }), undefined, transport);
    }, fake.requests);
  } finally {
    await http.close();
    await fake.close();
  }
}

/** Builds a manual action with the private gateway's origin and the duplicate mutation header. */
function submit(body: unknown = { workspace: WORKSPACE, action: 'scan' }): RequestInit {
  return { method: 'POST', body: JSON.stringify(body), headers: { origin: PUBLIC_ORIGIN, 'sec-fetch-site': 'same-origin',
    'content-type': 'application/json', 'x-agent-hub-duplicates': '1' } };
}

test('migration status is read-only and projects a bounded preview with numeric pagination', () => {
  const row = { repo: 'demo', path: 'docs/notes.md', line: 42, heading: 'Title\u202e', category: 'task', status: 'done',
    title: 'Source\nheading', action: 'duplicate', reason: 'See https://account:s@ecret@docs.example/item',
    note: 'note-7', protected: true, diagnostic: 'Private row detail' };
  return withMigration(() => page(preview({ rows: [row], next: 2, diagnostic: 'Private status detail' })), async (fetch, requests) => {
    const response = await fetch(PATH + '?workspace=' + WORKSPACE + '&offset=1');
    assert.equal(response.status, 200);
    assert.equal(response.headers.get('cache-control'), 'no-store');
    assert.deepEqual(await response.json(), preview({ rows: [{
      repo: 'demo', path: 'docs/notes.md', line: 42, heading: 'Title', category: 'task', status: 'done', title: 'Source heading',
      action: 'duplicate', reason: 'See https://docs.example/item', note: 'note-7', protected: true,
    }], next: 2 }));
    assert.deepEqual(requests, [{ version: 1, method: 'markdown_migration', selection: { workspace: WORKSPACE },
      arguments: { action: 'status', offset: 1 } }]);
  });
});

test('failed migration status exposes observed totals and only safe failure metadata', () => {
  const failed = preview({ state: 'failed', plan: null, can_apply: false, files: 13, sections: 104 });
  const cases = [
    { fields: { failure: 'section_limit', section_limit: 100 }, expected: { failure: 'section_limit', section_limit: 100 } },
    { fields: { failure: 'storage', section_limit: -1 }, expected: { failure: 'storage' } },
    { fields: { failure: '/private/resident diagnostic', section_limit: '100' }, expected: {} },
    { fields: { failure: 'constructor' }, expected: {} },
    { fields: { failure: null, section_limit: null }, expected: {} },
    { fields: {}, expected: {} },
  ];
  let at = 0;
  return withMigration(() => page({ ...failed, ...cases[at++].fields }), async fetch => {
    for (const { expected } of cases) {
      const response = await fetch(PATH + '?workspace=' + WORKSPACE);
      assert.equal(response.status, 200);
      assert.deepEqual(await response.json(), { ...failed, ...expected });
    }
  });
});

test('migration validates provenance, guard, action body, query and allowlist before dispatch', () =>
  withMigration(() => page(preview()), async (fetch, requests) => {
    const invalidQueries = [
      '', '?workspace=../elsewhere', '?workspace=canary-main&workspace=elsewhere', '?workspace=canary-main&action=scan',
      '?workspace=canary-main&offset=0&offset=1', '?workspace=canary-main&offset=-1', '?workspace=canary-main&offset=9007199254740992',
    ];
    for (const query of invalidQueries) assert.equal((await fetch(PATH + query)).status, 400, query);
    assert.equal((await fetch(PATH + '?workspace=elsewhere')).status, 404);
    assert.equal((await fetch(PATH, submit({ workspace: 'elsewhere', action: 'scan' }))).status, 404);
    assert.equal((await fetch(PATH, submit(), 'loopback')).status, 403);
    for (const [header, value] of [['origin', 'https://other.example'], ['sec-fetch-site', 'cross-site'], ['x-agent-hub-duplicates', '0']] as const) {
      const init = submit();
      const headers = new Headers(init.headers);
      headers.set(header, value);
      assert.equal((await fetch(PATH, { ...init, headers })).status, 403, header);
    }
    for (const body of [
      { workspace: WORKSPACE, action: 'scan', plan: PLAN },
      { workspace: WORKSPACE, action: 'status' },
      { workspace: WORKSPACE, action: 'apply' },
      { workspace: WORKSPACE, action: 'apply', plan: 'z'.repeat(64) },
      { workspace: WORKSPACE, action: 'apply', plan: PLAN, offset: 0 },
      { workspace: WORKSPACE, action: 'scan', pad: 'x'.repeat(2000) },
    ]) assert.equal((await fetch(PATH, submit(body))).status, 400, JSON.stringify(body).slice(0, 100));
    assert.equal((await fetch(PATH + '?offset=0', submit())).status, 400);
    const unsupported = await fetch(PATH, { method: 'DELETE' });
    assert.equal(unsupported.status, 405);
    assert.equal(unsupported.headers.get('allow'), 'GET, POST');
    assert.deepEqual(requests, []);
  }));

test('migration requires a workspace allowlist even when the static list is empty', () =>
  withMigration(() => page(preview()), async (fetch, requests) => {
    assert.equal((await fetch(PATH + '?workspace=' + WORKSPACE)).status, 404);
    assert.equal((await fetch(PATH, submit())).status, 404);
    assert.deepEqual(requests, []);
  }, []));

test('an explicit scan sends one action and apply uses a fresh exact plan', () => {
  let canApply = true;
  return withMigration(request => {
    if (request.arguments.action === 'scan') return page(preview({ state: 'running', can_apply: false, plan: null }));
    if (request.arguments.action === 'apply') return page(preview({ state: 'applied', can_apply: false }));
    return page(preview({ can_apply: canApply }));
  }, async (fetch, requests) => {
    assert.equal((await fetch(PATH, submit())).status, 200);
    const apply = (plan: string) => submit({ workspace: WORKSPACE, action: 'apply', plan });
    assert.equal((await fetch(PATH, apply(PLAN.toUpperCase()))).status, 409);
    canApply = false;
    assert.equal((await fetch(PATH, apply(PLAN))).status, 409);
    canApply = true;
    const response = await fetch(PATH, apply(PLAN));
    assert.equal(response.status, 200);
    assert.equal((await response.json() as { state: string }).state, 'applied');
    assert.deepEqual(requests.map(request => request.arguments), [
      { action: 'scan' }, { action: 'status', offset: 0 }, { action: 'status', offset: 0 },
      { action: 'status', offset: 0 }, { action: 'apply', plan: PLAN },
    ]);
  });
});

test('malformed plans, response rows and continuations fail closed without leaking resident text', () => {
  const invalid = [
    page(preview({ workspace: 'other', error: '/private/memory' })),
    page(preview({ plan: null })),
    page(preview({ rows: [{ repo: 'demo', path: '/private/notes.md', line: 1, heading: 'H', category: 'fact',
      title: 'T', action: 'add', reason: '', note: null, protected: false }] })),
    page(preview({ next: 0 })),
    page(preview({ rows: Array(257).fill({}) })),
    page(preview(), 12),
  ];
  let at = 0;
  return withMigration(() => invalid[at++], async (fetch, requests) => {
    const apply = submit({ workspace: WORKSPACE, action: 'apply', plan: PLAN });
    for (const _reply of invalid) {
      const response = await fetch(PATH, apply);
      assert.equal(response.status, 502);
      assert.doesNotMatch(await response.text(), /private|producer/i);
    }
    assert.deepEqual(requests.map(request => request.arguments.action), invalid.map(() => 'status'));
  });
});

test('migration never resends an action after a resident failure or a lost reply', () => {
  let attempt = 0;
  return withMigration(request => {
    if (request.arguments.action === 'status') return page(preview());
    switch (++attempt) {
      case 1: return page(preview({ error: 'stale_plan' }));
      case 2: return page(preview({ state: 'failed', can_apply: false, error: '/private/resident diagnostic' }));
      case 3: return page(preview({ state: 'applied', can_apply: false, plan: 'b'.repeat(64) }));
      default: return 'close';
    }
  }, async (fetch, requests) => {
    const apply = submit({ workspace: WORKSPACE, action: 'apply', plan: PLAN });
    for (const [status, code] of [
      [409, 'stale_boundary'], [503, 'migration_failed'], [502, 'outcome_unknown'], [502, 'outcome_unknown'],
    ] as const) {
      const response = await fetch(PATH, apply);
      assert.equal(response.status, status);
      const raw = await response.text();
      assert.doesNotMatch(raw, /private|diagnostic/i);
      const error = JSON.parse(raw).error;
      assert.equal(error.code, code);
      assert.equal(error.retryable, false);
    }
    assert.deepEqual(requests.map(request => request.arguments.action), [
      'status', 'apply', 'status', 'apply', 'status', 'apply', 'status', 'apply',
    ]);
  });
});

test('migration status keeps reliable progress and a bounded tail of a large evidence set', () => {
  const running = preview({ state: 'running', plan: null, can_apply: false, sections: 6205, files: 706 });
  const row = { repo: 'demo', path: 'docs/last.md', line: 42, heading: 'Last', category: 'task',
    title: 'Last', action: 'review', reason: '', note: null, protected: false };
  const reports = [
    { ...running, classification_sections_done: 5750, classification_eta_seconds: 91, classification_finished: 43, classification_total: 51 },
    { ...running, classification_sections_done: 6206, classification_eta_seconds: '/private' },
    preview({ sections: 6205, rows_total: 6205, adds: 5700, duplicates: 400, review: 105, planned_writes: 5700, write_rate_scope: 'approved_migration', rows: [row] }),
  ];
  let at = 0;
  return withMigration(() => page(reports[at++]), async (fetch, requests) => {
    const statusPath = PATH + '?workspace=' + WORKSPACE;
    const valid = await fetch(statusPath);
    assert.equal(valid.status, 200);
    assert.deepEqual(await valid.json(), reports[0]);
    const invalid = await fetch(statusPath);
    assert.equal(invalid.status, 200);
    assert.deepEqual(await invalid.json(), running);
    const tail = await fetch(statusPath + '&offset=6204');
    assert.equal(tail.status, 200);
    assert.deepEqual(await tail.json(), reports[2]);
    assert.deepEqual(requests.at(-1)?.arguments, { action: 'status', offset: 6204 });
  });
});

test('migration evidence accepts a Git path up to the resident UTF-8 byte limit', () => {
  const path = ('é'.repeat(100) + '/').repeat(20) + 'x'.repeat(73) + '.md';
  assert.equal(Buffer.byteLength(path), 4096);
  let current = path;
  const row = { repo: 'demo', line: 42, heading: 'Title', category: 'task',
    title: 'Title', action: 'review', reason: '', note: null, protected: false };
  return withMigration(() => page(preview({ rows: [{ ...row, path: current }] })), async fetch => {
    const statusPath = PATH + '?workspace=' + WORKSPACE;
    const valid = await fetch(statusPath);
    assert.equal(valid.status, 200);
    assert.deepEqual((await valid.json()).rows, [{ ...row, path }]);
    current = path + 'é';
    const invalid = await fetch(statusPath);
    assert.equal(invalid.status, 502);
    assert.equal((await invalid.json()).error.code, 'invalid_projection');
  });
});
