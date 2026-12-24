/** Owner priority routes against a fake Agent Quota Unix socket. */
import assert from 'node:assert/strict';
import test from 'node:test';
import { createServer, type Server } from 'node:net';
import { chmod, mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { PRIORITY_HEADER, PRIORITY_HEADER_VALUE, PRIORITY_PATH, priorityApplied, priorityAudit, priorityConflict, priorityList } from '@agent-hub/domain';
import { createHttp } from '../src/http.ts';
import { createPriorityService } from '../src/priority.ts';
import type { NativeResponse, ObservationClient } from '../src/observer.ts';

const ORIGIN = 'https://hub.example';
const uuid4 = /^[0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/;

/** A read-only observer that is never expected to be used by priority routes. */
const observer: ObservationClient = {
  async read(resource): Promise<NativeResponse> { throw new Error('observer must not be used: ' + resource); },
  async close() {},
};

/** What the fake Quota does with one request line: a reply object, or `close` to drop the connection. */
type Behavior = (request: Record<string, unknown>) => unknown;

/** Starts a fake Quota socket owned by the current user, recording every received request. */
async function fakeQuota(behavior: Behavior) {
  const directory = await mkdtemp(join(tmpdir(), 'hub-prio-'));
  await chmod(directory, 0o750);
  const path = join(directory, 'quota.sock');
  const requests: Record<string, unknown>[] = [];
  const server: Server = createServer(socket => {
    let buffer = '';
    socket.on('error', () => {});
    socket.on('data', chunk => {
      buffer += chunk.toString();
      const end = buffer.indexOf('\n');
      if (end < 0) return;
      const request = JSON.parse(buffer.slice(0, end)) as Record<string, unknown>;
      requests.push(request);
      const reply = behavior(request);
      if (reply === 'close') socket.destroy(); else socket.end(JSON.stringify(reply) + '\n');
    });
  });
  await new Promise<void>(resolve => server.listen(path, resolve));
  await chmod(path, 0o660);
  return { path, requests, uid: process.getuid!(), async close() { server.close(); await rm(directory, { recursive: true, force: true }); } };
}

const rule = { provider: 'glm', multiplier: 2, excluded: false, expiry: 'until_reset', expires_at: 1796572800, reason: 'burn before reset',
  set_at: 1796212800, set_by_uid: 1000, revision: 4 };
const list = { priority_revision: 4, evaluated_at: 1796212900, writes_enabled: true, can_write: true,
  providers: [{ provider: 'claude', until_reset_at: 1796245200 }, { provider: 'glm', until_reset_at: null }], rules: [{ ...rule, status: 'active' }] };

/** A Quota that answers the list and audit, applies writes at revision 4 and conflicts on any other expected revision. */
const standard: Behavior = request => {
  if (request.method === 'priority_list') return { version: 1, result: list };
  if (request.method === 'priority_audit') return { version: 1, result: { priority_revision: 4, evaluated_at: 1796212900, next_before: null,
    entries: [{ id: 17, revision: 4, at: 1796212800, actor_uid: 1000, request_id: '0b6f1f0e-8d0a-4c55-9d0e-2f3b6a7c8d9e', action: 'set', provider: 'glm', old: null, new: rule, expired: false }] } };
  if (request.expected_revision !== 4) return { version: 1, result: { status: 'conflict', request_id: request.request_id, provider: request.provider,
    expected_revision: request.expected_revision, priority_revision: 4, rule, replayed: false } };
  return { version: 1, result: { status: 'applied', request_id: request.request_id, provider: request.provider, priority_revision: 5, audit_id: 18,
    previous: rule, rule: request.method === 'priority_clear' ? null : { ...rule, multiplier: request.multiplier ?? null, excluded: request.excluded === true,
      expiry: request.expiry, reason: request.reason ?? null, revision: 5 }, replayed: false } };
};

/** Wires the real HTTP handler to the real priority proxy and a fake Quota. */
async function setup(behavior: Behavior = standard, options: { missing?: boolean; timeoutMs?: number } = {}) {
  const quota = await fakeQuota(behavior);
  const endpoint = { socket: options.missing ? quota.path + '.absent' : quota.path, uid: quota.uid };
  const priority = createPriorityService(async () => endpoint, { timeoutMs: options.timeoutMs ?? 1000 });
  const http = createHttp(observer, { localHost: 'localhost', publicOrigin: ORIGIN, release: 'test', webRoot: '/does-not-exist', priority });
  const log = console.error;
  const lines: string[] = [];
  console.error = (line: string) => { lines.push(String(line)); };
  return { quota, http, lines, async close() { console.error = log; await http.close(); await quota.close(); } };
}

/** Sends a priority POST with all protections by default; overrides remove or alter them. */
function post(http: ReturnType<typeof createHttp>, action: string, body: unknown, headers: Record<string, string | null> = {}) {
  const base: Record<string, string> = { Host: 'localhost', Origin: ORIGIN, 'Content-Type': 'application/json', [PRIORITY_HEADER]: PRIORITY_HEADER_VALUE };
  for (const [key, value] of Object.entries(headers)) { if (value === null) delete base[key]; else base[key] = value; }
  return http.fetch(new Request('http://localhost' + PRIORITY_PATH + '/' + action, { method: 'POST', headers: base, body: typeof body === 'string' ? body : JSON.stringify(body) }));
}

/** Sends a priority GET. */
function get(http: ReturnType<typeof createHttp>, suffix = '') {
  return http.fetch(new Request('http://localhost' + PRIORITY_PATH + suffix, { headers: { Host: 'localhost' } }));
}

test('the list and an audit page are read from Quota unchanged', async () => {
  const env = await setup();
  try {
    const response = await get(env.http);
    assert.equal(response.status, 200);
    assert.equal(response.headers.get('cache-control'), 'no-store');
    assert.deepEqual(priorityList(await response.json()), list);
    assert.deepEqual(env.quota.requests[0], { version: 1, method: 'priority_list' });
    const audit = priorityAudit(await (await get(env.http, '/audit?before=40')).json());
    assert.equal(audit.entries[0]!.provider, 'glm');
    assert.deepEqual(env.quota.requests[1], { version: 1, method: 'priority_audit', limit: 20, before: 40 });
    await get(env.http, '/audit');
    assert.deepEqual(env.quota.requests[2], { version: 1, method: 'priority_audit', limit: 20 });
    for (const bad of ['?x=1', '/audit?before=abc', '/audit?before=0', '/audit?limit=5', '/audit?before=1&before=2', '/audit?before=1&limit=5']) {
      assert.equal((await get(env.http, bad)).status, 400, bad);
    }
    assert.equal((await get(env.http, '/other')).status, 404);
    assert.equal(env.quota.requests.length, 3);
  } finally { await env.close(); }
});

test('set sends the exact Quota method with a server-generated UUID v4 and expected revision', async () => {
  const env = await setup();
  try {
    const response = await post(env.http, 'set', { provider: 'glm', multiplier: 2, expiry: 'until_reset', reason: '  burn  ', expected_revision: 4 });
    assert.equal(response.status, 200);
    const body = priorityApplied(await response.json());
    const sent = env.quota.requests[0]!;
    assert.deepEqual(Object.keys(sent).sort(), ['expected_revision', 'expiry', 'method', 'multiplier', 'provider', 'reason', 'request_id', 'version']);
    assert.equal(sent.method, 'priority_set');
    assert.equal(sent.reason, 'burn');
    assert.match(sent.request_id as string, uuid4);
    assert.equal(body.request_id, sent.request_id);
    assert.equal(body.priority_revision, 5);
    // An exclusion sends `excluded: true` without a factor; a second action gets a new request ID.
    await post(env.http, 'set', { provider: 'claude', excluded: true, expiry: 'forever', expected_revision: 4 });
    const excluded = env.quota.requests[1]!;
    assert.equal(excluded.excluded, true);
    assert.ok(!('multiplier' in excluded) && !('reason' in excluded));
    assert.notEqual(excluded.request_id, sent.request_id);
    assert.ok(env.lines.some(line => line.includes('"event":"quota_priority"') && line.includes('applied:5')));
  } finally { await env.close(); }
});

test('clear sends priority_clear and returns a null rule', async () => {
  const env = await setup();
  try {
    const body = priorityApplied(await (await post(env.http, 'clear', { provider: 'glm', expected_revision: 4 })).json());
    assert.equal(body.rule, null);
    const sent = env.quota.requests[0]!;
    assert.deepEqual(Object.keys(sent).sort(), ['expected_revision', 'method', 'provider', 'request_id', 'version']);
    assert.equal(sent.method, 'priority_clear');
  } finally { await env.close(); }
});

test('a stale expected revision is a 409 carrying the current revision and rule', async () => {
  const env = await setup();
  try {
    const response = await post(env.http, 'set', { provider: 'glm', multiplier: 3, expiry: 'day', expected_revision: 2 });
    assert.equal(response.status, 409);
    const body = priorityConflict(await response.json());
    assert.equal(body.priority_revision, 4);
    assert.equal(body.rule?.multiplier, 2);
  } finally { await env.close(); }
});

test('Quota refusals keep their machine codes', async () => {
  for (const [code, status] of [['priority_writes_disabled', 403], ['unauthorized', 403], ['reset_unavailable', 422], ['unknown_provider', 404],
    ['unknown_account', 502], ['invalid_request', 400], ['unsupported_method', 422]] as const) {
    const env = await setup(() => ({ version: 1, error: code }));
    try {
      const response = await post(env.http, 'set', { provider: 'glm', multiplier: 2, expiry: 'until_reset', expected_revision: 4 });
      assert.equal(response.status, status, code);
      assert.equal((await response.json()).error.code, code === 'unsupported_method' ? 'unsupported_capability' : status === 502 ? 'invalid_projection' : code);
      assert.equal(env.quota.requests.length, 1, 'a refusal is not retried');
    } finally { await env.close(); }
  }
});

test('a lost reply is resent once with the same request ID, then reported as unknown', async () => {
  let drops = 1;
  const env = await setup(request => drops-- > 0 ? 'close' : standard(request));
  try {
    const response = await post(env.http, 'clear', { provider: 'glm', expected_revision: 4 });
    assert.equal(response.status, 200);
    assert.equal(env.quota.requests.length, 2);
    assert.deepEqual(env.quota.requests[0], env.quota.requests[1]);
  } finally { await env.close(); }
  const lost = await setup(() => 'close');
  try {
    const response = await post(lost.http, 'clear', { provider: 'glm', expected_revision: 4 });
    assert.equal(response.status, 502);
    assert.equal((await response.json()).error.code, 'outcome_unknown');
    assert.equal(lost.quota.requests.length, 2);
  } finally { await lost.close(); }
});

test('an unreachable Quota is a retryable failure for reads and writes', async () => {
  const env = await setup(standard, { missing: true });
  try {
    for (const response of [await get(env.http), await post(env.http, 'clear', { provider: 'glm', expected_revision: 4 })]) {
      assert.equal(response.status, 503);
      assert.equal((await response.json()).error.retryable, true);
    }
  } finally { await env.close(); }
});

test('origin, header, content type and strict input refusals never reach Quota', async () => {
  const env = await setup();
  try {
    const good = { provider: 'glm', multiplier: 2, expiry: 'until_reset', expected_revision: 4 };
    assert.equal((await post(env.http, 'set', good, { Origin: null })).status, 403);
    assert.equal((await post(env.http, 'set', good, { 'Sec-Fetch-Site': 'cross-site' })).status, 403);
    assert.equal((await post(env.http, 'set', good, { [PRIORITY_HEADER]: 'redeem' })).status, 403);
    assert.equal((await post(env.http, 'set', good, { Origin: 'https://evil.example' })).status, 400);
    assert.equal((await post(env.http, 'set', good, { 'Content-Type': 'text/plain' })).status, 400);
    for (const bad of [{ ...good, multiplier: 2.5 }, { ...good, excluded: true }, { ...good, multiplier: undefined }, { ...good, expiry: 'week' },
      { ...good, extra: 1 }, { ...good, expected_revision: -1 }, { ...good, provider: '../x' }, { ...good, reason: 'x'.repeat(257) },
      { ...good, reason: 'a\nb' }, 'not json']) {
      assert.equal((await post(env.http, 'set', bad)).status, 400, JSON.stringify(bad));
    }
    assert.equal((await post(env.http, 'clear', { provider: 'glm', expected_revision: 4, expiry: 'day' })).status, 400);
    assert.equal((await post(env.http, 'reset', good)).status, 405);
    assert.equal(env.quota.requests.length, 0);
  } finally { await env.close(); }
});

/** A Quota with model rules: its list publishes `model_rules`, and writes echo the model. */
const withModels: Behavior = request => {
  if (request.method === 'priority_list') return { version: 1, result: { ...list, providers: [{ provider: 'glm', until_reset_at: null, models: ['glm-5.2'] }], model_rules: [] } };
  if (request.method !== 'priority_set' && request.method !== 'priority_clear') return standard(request);
  return { version: 1, result: { status: 'applied', request_id: request.request_id, provider: request.provider, model: request.model, priority_revision: 5, audit_id: 18,
    previous: null, rule: null, replayed: false } };
};

test('a model switch is sent with the model after the list shows model rules', async () => {
  const env = await setup(withModels);
  try {
    const response = await post(env.http, 'set', { provider: 'glm', model: 'glm-5.2', excluded: true, expiry: 'day', expected_revision: 4 });
    assert.equal(response.status, 200);
    assert.equal(priorityApplied(await response.json()).model, 'glm-5.2');
    assert.deepEqual(env.quota.requests.map(request => request.method), ['priority_list', 'priority_set']);
    const sent = env.quota.requests[1]!;
    assert.deepEqual(Object.keys(sent).sort(), ['excluded', 'expected_revision', 'expiry', 'method', 'model', 'provider', 'request_id', 'version']);
    // The web page sends the unused fields as null.
    const web = { provider: 'glm', model: 'glm-5.2', multiplier: null, excluded: true, expiry: 'forever', reason: null, expected_revision: 4 };
    assert.equal((await post(env.http, 'set', web)).status, 200);
    assert.deepEqual(Object.keys(env.quota.requests[3]!).sort(), Object.keys(sent).sort());
    await post(env.http, 'clear', { provider: 'glm', model: 'glm-5.2', expected_revision: 4 });
    assert.deepEqual(Object.keys(env.quota.requests[5]!).sort(), ['expected_revision', 'method', 'model', 'provider', 'request_id', 'version']);
    for (const bad of [{ multiplier: 2 }, { expiry: 'until_reset' }, { excluded: false }, { model: '' }, { model: 'a\nb' }]) {
      const body = { provider: 'glm', model: 'glm-5.2', excluded: true, expiry: 'day', expected_revision: 4, ...bad };
      assert.equal((await post(env.http, 'set', body)).status, 400, JSON.stringify(bad));
    }
    assert.equal(env.quota.requests.length, 6);
  } finally { await env.close(); }
});

test('an older Quota without model rules never receives a model write', async () => {
  const env = await setup();
  try {
    const response = await post(env.http, 'set', { provider: 'glm', model: 'glm-5.2', excluded: true, expiry: 'forever', expected_revision: 4 });
    assert.equal(response.status, 422);
    assert.equal((await response.json()).error.code, 'unsupported_capability');
    assert.deepEqual(env.quota.requests.map(request => request.method), ['priority_list']);
  } finally { await env.close(); }
});

test('unknown_model is a 404, and a reply for another model fails closed', async () => {
  for (const [reply, status, code] of [[{ version: 1, error: 'unknown_model' }, 404, 'unknown_model'], [null, 502, 'invalid_projection']] as const) {
    const env = await setup(request => request.method === 'priority_list' ? withModels(request)
      : reply ?? withModels({ ...request, model: 'other' }));
    try {
      const response = await post(env.http, 'set', { provider: 'glm', model: 'glm-5.2', excluded: true, expiry: 'day', expected_revision: 4 });
      assert.equal(response.status, status);
      assert.equal((await response.json()).error.code, code);
    } finally { await env.close(); }
  }
});

test('without the priority capability the routes are unsupported', async () => {
  const http = createHttp(observer, { localHost: 'localhost', publicOrigin: ORIGIN, release: 'test', webRoot: '/does-not-exist' });
  try {
    assert.equal((await get(http)).status, 422);
    assert.equal((await post(http, 'clear', { provider: 'glm', expected_revision: 4 })).status, 422);
  } finally { await http.close(); }
});
