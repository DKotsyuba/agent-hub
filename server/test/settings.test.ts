/** Private settings requests against a synthetic Agent Memory resident. */
import assert from 'node:assert/strict';
import test from 'node:test';
import { createHttp, type Transport } from '../src/http.ts';
import { createMemoryService, type MemoryConfig } from '../src/memory.ts';
import type { ObservationClient } from '../src/observer.ts';
import { serveResident } from './notes-resident.ts';

const PATH = '/api/memory/settings';
const ORIGIN = 'https://hub.example.test';
const WORKSPACE = 'configured';
const GET = { workspace: WORKSPACE, action: 'get' };
const LIMITS = { adds_per_hour: 20, mutations_per_hour: 40, adds_per_day: 100, max_live: 200, max_unverified: 120 };
const SNAPSHOT = {
  workspace: WORKSPACE, revision: 'r1', defaults: LIMITS, base: LIMITS, effective: LIMITS, expires_at_ms: null,
  usage: {
    adds_per_hour: 0, mutations_per_hour: 15, adds_per_day: 32, max_live: 95_000, max_unverified: 3,
    hour_release_ms: null, day_release_ms: 1_800_000_000_000,
  },
};

/** Unrelated observations must never be reached by settings. */
const observer: ObservationClient = {
  async read(resource) { throw new Error('unexpected observation: ' + resource); },
  async close() {},
};

/** A resident Page with text that must stay on the socket side. */
function page(data: unknown, cursor: string | null = null) {
  return { version: 1, result: { text: 'Private diagnostic', cursor, data } };
}

/** Calls the real HTTP handler with the headers of the private gateway. */
function handler(socket: string, config: Pick<MemoryConfig, 'workspaces' | 'discoverWorkspaces'> = { workspaces: [WORKSPACE] }) {
  const memory = createMemoryService(async () => ({ socket, uid: null, ...config }));
  const http = createHttp(observer, { localHost: 'localhost', publicOrigin: ORIGIN, release: '0.0.0', webRoot: '/nonexistent', memory });
  return {
    http,
    close: http.close,
    send(input: unknown = GET, options: { headers?: Record<string, string>; transport?: Transport; method?: string; query?: string; signal?: AbortSignal } = {}) {
      const method = options.method ?? 'POST';
      const headers = { host: 'localhost', origin: ORIGIN, 'sec-fetch-site': 'same-origin', 'content-type': 'application/json',
        'x-agent-hub-settings': '1', ...options.headers };
      return http.fetch(new Request('http://localhost' + PATH + (options.query ?? ''), {
        method, headers, signal: options.signal, body: method === 'POST' ? typeof input === 'string' ? input : JSON.stringify(input) : undefined,
      }), undefined, options.transport ?? 'unix');
    },
  };
}

test('settings sends exactly one versioned call for each allowed action and returns an uncached snapshot', async () => {
  const resident = await serveResident(() => page(SNAPSHOT));
  const http = handler(resident.path);
  const actions = [
    { action: 'get' },
    { action: 'save', revision: 'r1', limits: LIMITS },
    { action: 'reset', revision: 'r1' },
  ];
  try {
    for (const args of actions) {
      const response = await http.send({ workspace: WORKSPACE, ...args });
      assert.equal(response.status, 200);
      assert.equal(response.headers.get('cache-control'), 'no-store');
      assert.deepEqual(await response.json(), SNAPSHOT);
    }
    assert.deepEqual(resident.requests, actions.map(args => ({
      version: 1, method: 'workspace_settings', selection: { workspace: WORKSPACE }, arguments: args,
    })));
  } finally { await http.close(); await resident.close(); }
});

test('a snapshot from the suspended mode passes through unchanged and a mistyped flag is an unreadable reply', async () => {
  const suspended = { ...SNAPSHOT, migration_mode: true,
    effective: { ...LIMITS, adds_per_hour: 0, mutations_per_hour: 0, adds_per_day: 0 } };
  let reply: unknown = page(suspended);
  const resident = await serveResident(() => reply);
  const http = handler(resident.path);
  try {
    const response = await http.send();
    assert.equal(response.status, 200);
    assert.deepEqual(await response.json(), suspended);
    assert.deepEqual(resident.requests, [{ version: 1, method: 'workspace_settings', selection: { workspace: WORKSPACE }, arguments: { action: 'get' } }]);
    reply = page({ ...suspended, migration_mode: 'true' });
    const invalid = await http.send();
    // The read of a mistyped flag is an unreadable snapshot, never a zero or unlimited rate.
    assert.equal(invalid.status, 502);
    assert.doesNotMatch(await invalid.text(), /migration_mode|adds_per_hour/);
  } finally { await http.close(); await resident.close(); }
});

test('the retired migration route is gone and no Memory request reaches a resident for it', async () => {
  const resident = await serveResident(() => page(SNAPSHOT));
  const http = handler(resident.path);
  const body = { workspace: WORKSPACE, action: 'scan' };
  const headers = { origin: ORIGIN, 'sec-fetch-site': 'same-origin', 'content-type': 'application/json', 'x-agent-hub-duplicates': '1' };
  try {
    const retired = 'http://localhost/api/v1/memory/migration';
    const unknown = 'http://localhost/api/v1/memory/retired-probe';
    const responses = await Promise.all([retired, unknown].flatMap(path => [
      http.http.fetch(new Request(path + '?workspace=' + WORKSPACE, { headers }), undefined, 'unix'),
      http.http.fetch(new Request(path, { method: 'POST', headers, body: JSON.stringify(body) }), undefined, 'unix'),
    ]));
    // The retired path answers exactly like any unknown API path: a generic refusal, never the old preview or action.
    const bodies = await Promise.all(responses.map(response => response.json()));
    for (const body of bodies) assert.equal(body.error.code, 'invalid_request');
    assert.deepEqual(bodies[0].error.message, bodies[2].error.message);
    assert.deepEqual(bodies[1].error.message, bodies[3].error.message);
    assert.equal(resident.requests.length, 0);
    assert.deepEqual(resident.requests, []);
    for (const request of [ { ...GET, action: 'markdown_migration', revision: 'r1' }, { ...GET, action: 'status', revision: 'r1' }]) {
      assert.equal((await http.send(request)).status, 400);
    }
    assert.deepEqual(resident.requests, []);
  } finally { await http.close(); await resident.close(); }
});

test('the private settings guard refuses invalid authority, body or workspace before sending a resident request', async () => {
  const resident = await serveResident(() => page(SNAPSHOT));
  const http = handler(resident.path);
  const save = { workspace: WORKSPACE, action: 'save', revision: 'r1', limits: LIMITS };
  const timed = { workspace: WORKSPACE, action: 'migrate', revision: 'r1' };
  const { max_live: _omit, ...partial } = LIMITS;
  const invalidBodies = [
    'null', '[]', '{', { ...GET, ignored: true }, { ...GET, workspace: '../other' }, { ...GET, action: 'status' },
    { ...GET, revision: 'r1' }, { ...GET, action: 'reset' }, { ...GET, action: 'reset', revision: '' },
    { ...GET, action: 'reset', revision: 'x'.repeat(129) }, { ...GET, action: 'reset', revision: 'r1', hours: 1 },
    { ...timed, hours: 24 }, { ...timed, hours: 2 },
    { workspace: WORKSPACE, action: 'end', revision: 'r1' },
    { ...save, hours: 24 }, { ...save, limits: partial }, { ...save, limits: { ...LIMITS, unknown: 1 } },
    { ...save, limits: { ...LIMITS, max_live: 0 } }, { ...save, limits: { ...LIMITS, max_live: 100_001 } },
    { ...save, limits: { ...LIMITS, adds_per_hour: 1.5 } },
    JSON.stringify(GET) + ' '.repeat(1024),
  ];
  try {
    const invalidAuthority: Array<[number, Parameters<typeof http.send>[1]]> = [
      [400, { headers: { host: 'other.example.test' } }],
      [403, { headers: { origin: 'https://other.example.test' } }],
      [403, { headers: { origin: '' } }],
      [403, { headers: { 'sec-fetch-site': 'same-site' } }],
      [403, { headers: { 'x-agent-hub-settings': '0', 'x-agent-hub-duplicates': '1' } }],
      [403, { transport: 'loopback' }],
      [400, { headers: { 'content-type': 'text/plain' } }],
      [400, { headers: { 'content-length': '1025' } }],
      [400, { query: '?workspace=configured' }],
      [405, { method: 'GET' }],
      [405, { method: 'OPTIONS' }],
    ];
    for (const [status, options] of invalidAuthority) {
      const response = await http.send(GET, options);
      assert.equal(response.status, status, JSON.stringify(options));
      assert.equal(response.headers.get('cache-control'), 'no-store');
      assert.equal(response.headers.get('access-control-allow-origin'), null);
      if (status === 405) assert.equal(response.headers.get('allow'), 'POST');
    }
    for (const body of invalidBodies) assert.equal((await http.send(body)).status, 400, JSON.stringify(body));
    assert.equal((await http.send({ ...GET, workspace: 'unknown' })).status, 404);
    assert.equal(resident.requests.length, 0);
  } finally { await http.close(); await resident.close(); }
});

test('the workspace must be configured or currently listed by opt-in discovery', async () => {
  const discovered = 'discovered';
  let list: unknown = page({ workspaces: [discovered] });
  const resident = await serveResident(request => request.method === 'workspace_list' ? list : page({ ...SNAPSHOT, workspace: discovered }));
  const http = handler(resident.path, { workspaces: [], discoverWorkspaces: true });
  const noDiscovery = handler(resident.path, { workspaces: [] });
  try {
    const input = { ...GET, workspace: discovered };
    assert.equal((await noDiscovery.send(input)).status, 404);
    assert.equal(resident.requests.length, 0);
    assert.equal((await http.send(input)).status, 200);
    list = page({ workspaces: [] });
    assert.equal((await http.send(input)).status, 404);
    list = { version: 1, error: 'unsupported_method' };
    assert.equal((await http.send(input)).status, 404);
    assert.deepEqual(resident.requests.map(request => request.method),
      ['workspace_list', 'workspace_settings', 'workspace_list', 'workspace_list']);
  } finally { await noDiscovery.close(); await http.close(); await resident.close(); }
});

test('resident refusals and malformed snapshots are uncached and expose no diagnostics', async () => {
  let reply: unknown;
  const resident = await serveResident(() => reply);
  const http = handler(resident.path);
  try {
    const errors = [
      ['settings_conflict', 409, 'settings_conflict'], ['invalid_settings', 400, 'invalid_settings'],
      ['settings_unavailable', 502, 'outcome_unknown'], ['unauthorized', 403, 'forbidden'],
    ] as const;
    for (const [error, status, code] of errors) {
      reply = { version: 1, error, detail: 'Private diagnostic' };
      const response = await http.send({ ...GET, action: 'reset', revision: 'stale' });
      assert.equal(response.status, status);
      assert.equal(response.headers.get('cache-control'), 'no-store');
      const text = await response.text();
      assert.equal(JSON.parse(text).error.code, code);
      assert.doesNotMatch(text, /Private diagnostic|revision/);
    }
    const malformed = [
      page({ ...SNAPSHOT, workspace: 'unknown' }), page({ ...SNAPSHOT, revision: 1 }), page({ ...SNAPSHOT, expires_at_ms: -1 }),
      page({ ...SNAPSHOT, extra: 'Private diagnostic' }), page(SNAPSHOT, 'o1'),
      page({ ...SNAPSHOT, effective: { ...LIMITS, max_live: 2 ** 32 } }),
      page({ ...SNAPSHOT, usage: { ...SNAPSHOT.usage, day_release_ms: '1800000000000' } }),
    ];
    for (const invalid of malformed) {
      reply = invalid;
      const response = await http.send();
      assert.equal(response.status, 502);
      assert.equal(response.headers.get('cache-control'), 'no-store');
      assert.doesNotMatch(await response.text(), /Private diagnostic/);
      const write = await http.send({ ...GET, action: 'reset', revision: 'r1' });
      assert.equal(write.status, 502);
      assert.equal((await write.json()).error.code, 'outcome_unknown');
    }
    reply = { version: 1, error: 'settings_unavailable' };
    const read = await http.send();
    assert.equal(read.status, 503);
    assert.equal((await read.json()).error.code, 'settings_unavailable');
    assert.equal(resident.requests.length, errors.length + 2 * malformed.length + 1);
  } finally { await http.close(); await resident.close(); }
});

test('a committed settings write with a lost reply stays unknown and is never resent', async () => {
  let current = SNAPSHOT;
  const resident = await serveResident(request => {
    if (request.arguments.action === 'get') return page(current);
    current = { ...SNAPSHOT, revision: 'r2', base: { ...LIMITS, max_live: 245 } };
    return 'close';
  });
  const http = handler(resident.path);
  try {
    const response = await http.send({ ...GET, action: 'save', revision: 'r1', limits: { ...LIMITS, max_live: 245 } });
    assert.equal(response.status, 502);
    const { error } = await response.json();
    assert.equal(error.code, 'outcome_unknown');
    assert.equal(error.retryable, false);
    assert.deepEqual(await (await http.send()).json(), current);
    assert.deepEqual(resident.requests.map(request => request.arguments.action), ['save', 'get']);
  } finally { await http.close(); await resident.close(); }
});

test('a settings write cancelled before dispatch or with a missing socket is known unsent', async () => {
  const resident = await serveResident(() => page(SNAPSHOT));
  const http = handler(resident.path);
  const missing = handler(resident.path + '-missing');
  const controller = new AbortController();
  controller.abort();
  const write = { ...GET, action: 'reset', revision: 'r1' };
  try {
    for (const response of [await http.send(write, { signal: controller.signal }), await missing.send(write)]) {
      assert.equal(response.status, 503);
      const { error } = await response.json();
      assert.equal(error.code, 'settings_not_sent');
      assert.equal(error.retryable, false);
    }
    assert.deepEqual(resident.requests, []);
  } finally { await missing.close(); await http.close(); await resident.close(); }
});

test('cancellation after the settings request is received is an unknown outcome', async () => {
  const controller = new AbortController();
  const resident = await serveResident(() => {
    controller.abort();
    return 'close';
  });
  const http = handler(resident.path);
  try {
    const response = await http.send({ ...GET, action: 'reset', revision: 'r1' }, { signal: controller.signal });
    assert.equal(response.status, 502);
    assert.equal((await response.json()).error.code, 'outcome_unknown');
    assert.equal(resident.requests.length, 1);
  } finally { await http.close(); await resident.close(); }
});
