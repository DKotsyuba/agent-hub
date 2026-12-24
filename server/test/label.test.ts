/** Owner account name routes against a fake Agent Quota Unix socket. */
import assert from 'node:assert/strict';
import test from 'node:test';
import { createServer, type Server } from 'node:net';
import { chmod, mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { LABEL_HEADER, LABEL_HEADER_VALUE, LABEL_PATH, labelApplied, labelAudit, labelConflict, labelList } from '@agent-hub/domain';
import { createHttp } from '../src/http.ts';
import { createLabelService } from '../src/label.ts';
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
  const directory = await mkdtemp(join(tmpdir(), 'hub-label-'));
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

const stored = { account: 'glm-1', label: 'My GLM', set_at: 1796212800, set_by_uid: 1000, revision: 3 };
const list = { label_revision: 3, evaluated_at: 1796212900, writes_enabled: true, can_write: true,
  accounts: [{ account: 'glm-1', label: stored }, { account: 'glm-2', label: null }], labels: [stored] };

/** A Quota that answers the list and audit, applies writes at revision 3 and conflicts on any other expected revision. */
const standard: Behavior = request => {
  if (request.method === 'label_list') return { version: 1, result: list };
  if (request.method === 'label_audit') return { version: 1, result: { label_revision: 3, evaluated_at: 1796212900, next_before: null,
    entries: [{ id: 7, revision: 3, at: 1796212800, actor_uid: 1000, request_id: '0b6f1f0e-8d0a-4c55-9d0e-2f3b6a7c8d9e', action: 'set', account: 'glm-1', old: null, new: stored }] } };
  if (request.expected_revision !== 3) return { version: 1, result: { status: 'conflict', request_id: request.request_id, account: request.account,
    expected_revision: request.expected_revision, label_revision: 3, label: stored, replayed: false } };
  return { version: 1, result: { status: 'applied', request_id: request.request_id, account: request.account, label_revision: 4, audit_id: 8,
    previous: stored, label: request.method === 'label_clear' ? null : { ...stored, label: request.label, revision: 4 }, replayed: false } };
};

/** Wires the real HTTP handler to the real name proxy and a fake Quota. */
async function setup(behavior: Behavior = standard) {
  const quota = await fakeQuota(behavior);
  const label = createLabelService(async () => ({ socket: quota.path, uid: quota.uid }), { timeoutMs: 1000 });
  const http = createHttp(observer, { localHost: 'localhost', publicOrigin: ORIGIN, release: 'test', webRoot: '/does-not-exist', label });
  const log = console.error;
  const lines: string[] = [];
  console.error = (line: string) => { lines.push(String(line)); };
  return { quota, http, lines, async close() { console.error = log; await http.close(); await quota.close(); } };
}

/** Sends a label POST with all protections by default; overrides remove or alter them. */
function post(http: ReturnType<typeof createHttp>, action: string, body: unknown, headers: Record<string, string | null> = {}) {
  const base: Record<string, string> = { Host: 'localhost', Origin: ORIGIN, 'Content-Type': 'application/json', [LABEL_HEADER]: LABEL_HEADER_VALUE };
  for (const [key, value] of Object.entries(headers)) { if (value === null) delete base[key]; else base[key] = value; }
  return http.fetch(new Request('http://localhost' + LABEL_PATH + '/' + action, { method: 'POST', headers: base, body: typeof body === 'string' ? body : JSON.stringify(body) }));
}

/** Sends a label GET. */
function get(http: ReturnType<typeof createHttp>, suffix = '') {
  return http.fetch(new Request('http://localhost' + LABEL_PATH + suffix, { headers: { Host: 'localhost' } }));
}

test('the list and an audit page are read from Quota', async () => {
  const env = await setup();
  try {
    assert.deepEqual(labelList(await (await get(env.http)).json()), list);
    assert.equal(labelAudit(await (await get(env.http, '/audit?before=9')).json()).entries[0]!.new?.label, 'My GLM');
    assert.deepEqual(env.quota.requests, [{ version: 1, method: 'label_list' }, { version: 1, method: 'label_audit', limit: 20, before: 9 }]);
    assert.equal((await get(env.http, '?x=1')).status, 400);
  } finally { await env.close(); }
});

test('set and clear send the exact Quota methods; the name is trimmed and never logged', async () => {
  const env = await setup();
  try {
    const applied = labelApplied(await (await post(env.http, 'set', { account: 'glm-1', label: '  Work GLM ', expected_revision: 3 })).json());
    assert.equal(applied.label?.label, 'Work GLM');
    const sent = env.quota.requests[0]!;
    assert.deepEqual(Object.keys(sent).sort(), ['account', 'expected_revision', 'label', 'method', 'request_id', 'version']);
    assert.match(sent.request_id as string, uuid4);
    assert.equal(labelApplied(await (await post(env.http, 'clear', { account: 'glm-1', expected_revision: 3 })).json()).label, null);
    assert.equal(env.quota.requests[1]!.method, 'label_clear');
    assert.ok(env.lines.some(line => line.includes('"event":"quota_label"')) && !env.lines.some(line => line.includes('Work GLM')));
    const stale = await post(env.http, 'clear', { account: 'glm-1', expected_revision: 1 });
    assert.equal(stale.status, 409);
    assert.equal(labelConflict(await stale.json()).label_revision, 3);
  } finally { await env.close(); }
});

test('guards and strict input refusals never reach Quota', async () => {
  const env = await setup();
  try {
    const good = { account: 'glm-1', label: 'My GLM', expected_revision: 3 };
    assert.equal((await post(env.http, 'set', good, { Origin: null })).status, 403);
    assert.equal((await post(env.http, 'set', good, { 'Sec-Fetch-Site': 'cross-site' })).status, 403);
    assert.equal((await post(env.http, 'set', good, { [LABEL_HEADER]: 'plan' })).status, 403);
    assert.equal((await post(env.http, 'set', good, { 'Content-Type': 'text/plain' })).status, 400);
    for (const label of ['', '   ', 'a\nb', 'a\u202eb', 'a\u2066b', 'я'.repeat(33), 5])
      assert.equal((await post(env.http, 'set', { ...good, label })).status, 400, JSON.stringify(label));
    for (const bad of [{ ...good, extra: 1 }, { ...good, account: '../x' }, { ...good, expected_revision: -1 }])
      assert.equal((await post(env.http, 'set', bad)).status, 400);
    assert.equal(env.quota.requests.length, 0);
  } finally { await env.close(); }
});

test('Quota refusals keep their machine codes, and an older Quota is unsupported', async () => {
  for (const [code, status] of [['priority_writes_disabled', 403], ['unauthorized', 403], ['unknown_account', 404], ['storage_error', 503], ['unsupported_method', 422]] as const) {
    const env = await setup(() => ({ version: 1, error: code }));
    try {
      const response = await post(env.http, 'set', { account: 'glm-1', label: 'x', expected_revision: 3 });
      assert.equal(response.status, status, code);
      assert.equal((await response.json()).error.code, code === 'unsupported_method' ? 'unsupported_capability' : code);
      assert.equal((await get(env.http)).status, status === 503 ? 503 : status, code);
    } finally { await env.close(); }
  }
});
