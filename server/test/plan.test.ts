/** Owner plan price routes against a fake Agent Quota Unix socket. */
import assert from 'node:assert/strict';
import test from 'node:test';
import { createServer, type Server } from 'node:net';
import { chmod, mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { PLAN_HEADER, PLAN_HEADER_VALUE, PLAN_PATH, planApplied, planAudit, planConflict, planList, planWriteRequest } from '@agent-hub/domain';
import { createHttp } from '../src/http.ts';
import { createPlanService } from '../src/plan.ts';
import type { NativeResponse, ObservationClient } from '../src/observer.ts';

const ORIGIN = 'https://hub.example';
const uuid4 = /^[0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/;

/** A read-only observer that is never expected to be used by plan routes. */
const observer: ObservationClient = {
  async read(resource): Promise<NativeResponse> { throw new Error('observer must not be used: ' + resource); },
  async close() {},
};

/** What the fake Quota does with one request line: a reply object, or `close` to drop the connection. */
type Behavior = (request: Record<string, unknown>) => unknown;

/** Starts a fake Quota socket owned by the current user, recording every received request. */
async function fakeQuota(behavior: Behavior) {
  const directory = await mkdtemp(join(tmpdir(), 'hub-plan-'));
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

const plan = { account: 'claude-acct', price_usd: 200, period: 'month', note: 'Max', set_at: 1796212800, set_by_uid: 1000, revision: 4 };
const list = { plan_revision: 4, evaluated_at: 1796212900, writes_enabled: true, can_write: true,
  accounts: [{ account: 'claude-acct', plan }, { account: 'glm-acct', plan: null }], plans: [plan] };

/** A Quota that answers the list and audit, applies writes at revision 4 and conflicts on any other expected revision. */
const standard: Behavior = request => {
  if (request.method === 'plan_list') return { version: 1, result: list };
  if (request.method === 'plan_audit') return { version: 1, result: { plan_revision: 4, evaluated_at: 1796212900, next_before: null,
    entries: [{ id: 17, revision: 4, at: 1796212800, actor_uid: 1000, request_id: '0b6f1f0e-8d0a-4c55-9d0e-2f3b6a7c8d9e', action: 'set',
      account: 'claude-acct', old: null, new: plan }] } };
  if (request.expected_revision !== 4) return { version: 1, result: { status: 'conflict', request_id: request.request_id, account: request.account,
    expected_revision: request.expected_revision, plan_revision: 4, plan, replayed: false } };
  return { version: 1, result: { status: 'applied', request_id: request.request_id, account: request.account, plan_revision: 5, audit_id: 18,
    previous: plan, plan: request.method === 'plan_clear' ? null : { ...plan, account: request.account, price_usd: request.price_usd,
      period: request.period, note: request.note ?? null, revision: 5 }, replayed: false } };
};

/** Wires the real HTTP handler to the real plan proxy and a fake Quota. */
async function setup(behavior: Behavior = standard, options: { missing?: boolean } = {}) {
  const quota = await fakeQuota(behavior);
  const endpoint = { socket: options.missing ? quota.path + '.absent' : quota.path, uid: quota.uid };
  const plan = createPlanService(async () => endpoint, { timeoutMs: 1000 });
  const http = createHttp(observer, { localHost: 'localhost', publicOrigin: ORIGIN, release: 'test', webRoot: '/does-not-exist', plan });
  const log = console.error;
  const lines: string[] = [];
  console.error = (line: string) => { lines.push(String(line)); };
  return { quota, http, lines, async close() { console.error = log; await http.close(); await quota.close(); } };
}

/** Sends a plan POST with all protections by default; overrides remove or alter them. */
function post(http: ReturnType<typeof createHttp>, action: string, body: unknown, headers: Record<string, string | null> = {}) {
  const base: Record<string, string> = { Host: 'localhost', Origin: ORIGIN, 'Content-Type': 'application/json', [PLAN_HEADER]: PLAN_HEADER_VALUE };
  for (const [key, value] of Object.entries(headers)) { if (value === null) delete base[key]; else base[key] = value; }
  return http.fetch(new Request('http://localhost' + PLAN_PATH + '/' + action, { method: 'POST', headers: base, body: typeof body === 'string' ? body : JSON.stringify(body) }));
}

/** Sends a plan GET. */
function get(http: ReturnType<typeof createHttp>, suffix = '') {
  return http.fetch(new Request('http://localhost' + PLAN_PATH + suffix, { headers: { Host: 'localhost' } }));
}

test('the list and an audit page are read from Quota unchanged', async () => {
  const env = await setup();
  try {
    const response = await get(env.http);
    assert.equal(response.status, 200);
    assert.equal(response.headers.get('cache-control'), 'no-store');
    assert.deepEqual(planList(await response.json()), list);
    assert.deepEqual(env.quota.requests[0], { version: 1, method: 'plan_list' });
    const audit = planAudit(await (await get(env.http, '/audit?before=40')).json());
    assert.equal(audit.entries[0]!.account, 'claude-acct');
    assert.deepEqual(env.quota.requests[1], { version: 1, method: 'plan_audit', limit: 20, before: 40 });
    for (const bad of ['?x=1', '/audit?before=abc', '/audit?before=0', '/audit?limit=5', '/audit?before=1&before=2', '/audit?before=1&limit=5']) {
      assert.equal((await get(env.http, bad)).status, 400, bad);
    }
    assert.equal((await get(env.http, '/other')).status, 404);
    assert.equal(env.quota.requests.length, 2);
  } finally { await env.close(); }
});

test('set sends the exact Quota method with a server-generated UUID v4 and expected revision', async () => {
  const env = await setup();
  try {
    const response = await post(env.http, 'set', { account: 'claude-acct', price_usd: 199.5, period: 'month', note: '  Max  ', expected_revision: 4 });
    assert.equal(response.status, 200);
    const body = planApplied(await response.json());
    const sent = env.quota.requests[0]!;
    assert.deepEqual(Object.keys(sent).sort(), ['account', 'expected_revision', 'method', 'note', 'period', 'price_usd', 'request_id', 'version']);
    assert.equal(sent.method, 'plan_set');
    assert.equal(sent.note, 'Max');
    assert.match(sent.request_id as string, uuid4);
    assert.equal(body.request_id, sent.request_id);
    assert.equal(body.plan_revision, 5);
    // Without a note the field is absent; a second action gets a new request ID.
    await post(env.http, 'set', { account: 'glm-acct', price_usd: 20, period: 'month', note: null, expected_revision: 4 });
    const bare = env.quota.requests[1]!;
    assert.ok(!('note' in bare));
    assert.notEqual(bare.request_id, sent.request_id);
    assert.ok(env.lines.some(line => line.includes('"event":"quota_plan"') && line.includes('applied:5')));
  } finally { await env.close(); }
});

test('clear sends plan_clear and returns a null plan', async () => {
  const env = await setup();
  try {
    const body = planApplied(await (await post(env.http, 'clear', { account: 'claude-acct', expected_revision: 4 })).json());
    assert.equal(body.plan, null);
    const sent = env.quota.requests[0]!;
    assert.deepEqual(Object.keys(sent).sort(), ['account', 'expected_revision', 'method', 'request_id', 'version']);
    assert.equal(sent.method, 'plan_clear');
  } finally { await env.close(); }
});

test('a stale expected revision is a 409 carrying the current revision and plan', async () => {
  const env = await setup();
  try {
    const response = await post(env.http, 'set', { account: 'claude-acct', price_usd: 300, period: 'month', expected_revision: 2 });
    assert.equal(response.status, 409);
    const body = planConflict(await response.json());
    assert.equal(body.plan_revision, 4);
    assert.equal(body.plan?.price_usd, 200);
  } finally { await env.close(); }
});

test('Quota refusals keep their machine codes', async () => {
  for (const [code, status] of [['priority_writes_disabled', 403], ['unauthorized', 403], ['unknown_account', 404], ['request_conflict', 409],
    ['storage_error', 503], ['unknown_provider', 502], ['invalid_request', 400], ['unsupported_method', 422]] as const) {
    const env = await setup(() => ({ version: 1, error: code }));
    try {
      const response = await post(env.http, 'set', { account: 'claude-acct', price_usd: 200, period: 'month', expected_revision: 4 });
      assert.equal(response.status, status, code);
      const error = (await response.json()).error;
      assert.equal(error.code, code === 'unsupported_method' ? 'unsupported_capability' : status === 502 ? 'invalid_projection' : code);
      assert.equal(error.retryable, code === 'storage_error');
      assert.equal(env.quota.requests.length, 1, 'a refusal is not retried');
    } finally { await env.close(); }
  }
});

test('malformed reads and uncorrelated writes fail closed without resending the write', async () => {
  const env = await setup(request => request.method === 'plan_list'
    ? { version: 1, result: { ...list, plans: null } }
    : standard({ ...request, account: 'different-account' }));
  try {
    const read = await get(env.http);
    assert.equal(read.status, 502);
    assert.equal((await read.json()).error.code, 'invalid_projection');
    const write = await post(env.http, 'clear', { account: 'claude-acct', expected_revision: 4 });
    assert.equal(write.status, 502);
    assert.equal((await write.json()).error.code, 'invalid_projection');
    assert.equal(env.quota.requests.length, 2);
    assert.equal(JSON.parse(env.lines.at(-1)!).outcome, 'invalid_projection');
  } finally { await env.close(); }
});

test('a lost reply is resent once with the same request ID, then reported as unknown', async () => {
  let drops = 1;
  const env = await setup(request => drops-- > 0 ? 'close' : standard(request));
  try {
    const response = await post(env.http, 'clear', { account: 'claude-acct', expected_revision: 4 });
    assert.equal(response.status, 200);
    assert.equal(env.quota.requests.length, 2);
    assert.deepEqual(env.quota.requests[0], env.quota.requests[1]);
  } finally { await env.close(); }
  const lost = await setup(() => 'close');
  try {
    const response = await post(lost.http, 'clear', { account: 'claude-acct', expected_revision: 4 });
    assert.equal(response.status, 502);
    assert.equal((await response.json()).error.code, 'outcome_unknown');
    assert.equal(lost.quota.requests.length, 2);
  } finally { await lost.close(); }
});

test('an unreachable Quota is a retryable failure for reads and writes', async () => {
  const env = await setup(standard, { missing: true });
  try {
    for (const response of [await get(env.http), await post(env.http, 'clear', { account: 'claude-acct', expected_revision: 4 })]) {
      assert.equal(response.status, 503);
      assert.equal((await response.json()).error.retryable, true);
    }
  } finally { await env.close(); }
});

test('origin, header, content type and strict input refusals never reach Quota', async () => {
  const env = await setup();
  try {
    const good = { account: 'claude-acct', price_usd: 200, period: 'month', expected_revision: 4 };
    assert.equal((await post(env.http, 'set', good, { Origin: null })).status, 403);
    assert.equal((await post(env.http, 'set', good, { 'Sec-Fetch-Site': 'cross-site' })).status, 403);
    assert.equal((await post(env.http, 'set', good, { [PLAN_HEADER]: 'priority' })).status, 403);
    assert.equal((await post(env.http, 'set', good, { 'Content-Type': 'text/plain' })).status, 400);
    for (const bad of [{ ...good, price_usd: 0 }, { ...good, price_usd: -5 }, { ...good, price_usd: 10000.01 }, { ...good, price_usd: 199.999 },
      { ...good, price_usd: '200' }, { ...good, period: 'week' }, { ...good, extra: 1 }, { ...good, expected_revision: -1 }, { ...good, account: '../x' },
      { ...good, account: 'a b' }, { ...good, note: 'x'.repeat(257) }, { ...good, note: 'a\nb' }, 'not json']) {
      assert.equal((await post(env.http, 'set', bad)).status, 400, JSON.stringify(bad));
    }
    assert.equal((await post(env.http, 'clear', { account: 'claude-acct', expected_revision: 4, price_usd: 1 })).status, 400);
    assert.equal((await post(env.http, 'reset', good)).status, 405);
    assert.equal(env.quota.requests.length, 0);
    // The bounds are inclusive and a note of 256 bytes passes.
    assert.deepEqual(planWriteRequest('set', { ...good, price_usd: 10000, note: 'x'.repeat(256) }), { action: 'set', account: 'claude-acct', price_usd: 10000,
      period: 'month', note: 'x'.repeat(256), expected_revision: 4 });
  } finally { await env.close(); }
});

test('without the plan capability the routes are unsupported', async () => {
  const http = createHttp(observer, { localHost: 'localhost', publicOrigin: ORIGIN, release: 'test', webRoot: '/does-not-exist' });
  try {
    assert.equal((await get(http)).status, 422);
    assert.equal((await post(http, 'clear', { account: 'claude-acct', expected_revision: 4 })).status, 422);
  } finally { await http.close(); }
});
