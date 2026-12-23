/** Redeem action tests against a fake Agent Quota Unix socket. */
import assert from 'node:assert/strict';
import test from 'node:test';
import { createServer, type Server, type Socket } from 'node:net';
import { chmod, mkdtemp, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { REDEEM_HEADER, REDEEM_HEADER_VALUE, REDEEM_PATH, redeemRecord } from '@agent-hub/domain';
import { createHttp } from '../src/http.ts';
import { createQuotaRedeemClient, createRedeemService, resolveQuotaEndpoint, resolveRedeemEndpoint, snapshotProvesCredit } from '../src/redeem.ts';
import { HubError } from '../src/errors.ts';
import type { NativeResponse, ObservationClient } from '../src/observer.ts';

const ORIGIN = 'https://hub.example';
const uuid4 = /^[0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/;

/** A read-only observer that is never expected to be used by redeem routes. */
const observer: ObservationClient = {
  async read(resource): Promise<NativeResponse> { throw new Error('observer must not be used: ' + resource); },
  async close() {},
};

/** What the fake Quota does with one request line. */
type Behavior = (request: Record<string, unknown>, socket: Socket) => unknown;

/** Starts a fake Quota socket owned by the current user, recording every received request. */
async function fakeQuota(behavior: Behavior) {
  const directory = await mkdtemp(join(tmpdir(), 'hub-redeem-'));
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
      const reply = behavior(request, socket);
      if (reply === 'close') socket.destroy();
      else if (reply === 'garbage') socket.end('not json\n');
      else if (reply !== 'hang') socket.end(JSON.stringify(reply) + '\n');
    });
  });
  await new Promise<void>(resolve => server.listen(path, resolve));
  await chmod(path, 0o660);
  return {
    path, requests, uid: process.getuid!(),
    async close() { server.close(); await rm(directory, { recursive: true, force: true }); },
  };
}

/** Builds a record for a request, as Agent Quota replies. */
function record(request: Record<string, unknown>, state: string, reason: string | null = null) {
  return { request_id: request.request_id, account: request.account, credit_id: request.credit_id, state, reason, created_at: 100, updated_at: 101 };
}

/** Standard fake: redeem → pending, then status reports the configured final state. */
function lifecycle(final: { state: string; reason?: string | null }): Behavior {
  const seen = new Map<string, Record<string, unknown>>();
  return request => {
    if (request.method === 'redeem_reset_credit') { seen.set(request.request_id as string, request); return record(request, 'pending'); }
    const original = seen.get(request.request_id as string);
    return original ? record(original, final.state, final.reason ?? null) : { version: 1, error: 'unknown_request' };
  };
}

/** Wires the real HTTP handler to the real narrow client and a fake Quota. */
async function setup(behavior: Behavior, options: { missing?: boolean } = {}) {
  const quota = await fakeQuota(behavior);
  const endpoint = { socket: options.missing ? quota.path + '.absent' : quota.path, uid: quota.uid };
  const redeem = createRedeemService(createQuotaRedeemClient(async () => endpoint, 1000));
  const http = createHttp(observer, { localHost: 'localhost', publicOrigin: ORIGIN, release: 'test', webRoot: '/does-not-exist', redeem });
  const log = console.error;
  const lines: string[] = [];
  console.error = (line: string) => { lines.push(String(line)); };
  return {
    quota, http, lines,
    async close() { console.error = log; await http.close(); await quota.close(); },
  };
}

/** Sends a redeem POST with all protections by default; overrides remove or alter them. */
function post(http: ReturnType<typeof createHttp>, body: unknown, headers: Record<string, string | null> = {}) {
  const base: Record<string, string> = { Host: 'localhost', Origin: ORIGIN, 'Content-Type': 'application/json', [REDEEM_HEADER]: REDEEM_HEADER_VALUE };
  for (const [key, value] of Object.entries(headers)) { if (value === null) delete base[key]; else base[key] = value; }
  const text = typeof body === 'string' ? body : JSON.stringify(body);
  return http.fetch(new Request('http://localhost' + REDEEM_PATH, { method: 'POST', headers: base, body: text }));
}

const credit = { account: 'acct-test', credit_id: 'credit-1' };

test('redeem sends the exact Quota op with a server-generated UUID v4 and returns the record', async () => {
  const env = await setup(lifecycle({ state: 'redeemed' }));
  try {
    const response = await post(env.http, credit);
    assert.equal(response.status, 200);
    assert.equal(response.headers.get('cache-control'), 'no-store');
    const body = redeemRecord(await response.json());
    assert.equal(body.state, 'pending');
    assert.equal(env.quota.requests.length, 1);
    const sent = env.quota.requests[0]!;
    assert.deepEqual(Object.keys(sent).sort(), ['account', 'credit_id', 'method', 'request_id', 'version']);
    assert.equal(sent.method, 'redeem_reset_credit');
    assert.match(sent.request_id as string, uuid4);
    assert.equal(body.request_id, sent.request_id);
    const status = await env.http.fetch(new Request('http://localhost' + REDEEM_PATH + '/' + body.request_id, { headers: { Host: 'localhost' } }));
    assert.equal(status.status, 200);
    assert.equal(redeemRecord(await status.json()).state, 'redeemed');
    assert.deepEqual(env.quota.requests[1], { version: 1, method: 'redeem_status', request_id: body.request_id });
    assert.ok(env.lines.some(line => line.includes('"event":"quota_redeem"') && line.includes(body.request_id) && line.includes('acct-test')));
  } finally { await env.close(); }
});

test('a rejected redemption carries its reason, and the envelope form is accepted', async () => {
  const env = await setup(request => ({ version: 1, result: record(request, 'rejected', 'credit_expired') }));
  try {
    const body = redeemRecord(await (await post(env.http, credit)).json());
    assert.equal(body.state, 'rejected');
    assert.equal(body.reason, 'credit_expired');
  } finally { await env.close(); }
});

test('a Quota permission error becomes 403 and is not retried', async () => {
  const env = await setup(() => ({ version: 1, error: 'forbidden' }));
  try {
    const response = await post(env.http, credit);
    assert.equal(response.status, 403);
    assert.equal((await response.json()).error.code, 'forbidden');
    assert.equal(env.quota.requests.length, 1);
    assert.ok(env.lines.some(line => line.includes('forbidden')));
  } finally { await env.close(); }
});

test('a dropped connection after sending is unknown and a retry asks about the same request ID', async () => {
  let drop = true;
  const env = await setup((request, socket) => {
    if (request.method === 'redeem_reset_credit') return drop ? 'close' : record(request, 'pending');
    socket.destroy();
    return 'close';
  });
  try {
    const first = redeemRecord(await (await post(env.http, credit)).json());
    assert.equal(first.state, 'unknown');
    assert.match(first.request_id, uuid4);
    drop = false;
    const second = redeemRecord(await (await post(env.http, credit)).json());
    assert.equal(second.request_id, first.request_id);
    assert.equal(second.state, 'unknown');
    assert.equal(env.quota.requests.filter(request => request.method === 'redeem_reset_credit').length, 1);
    assert.equal(env.quota.requests.at(-1)!.method, 'redeem_status');
    assert.equal(env.quota.requests.at(-1)!.request_id, first.request_id);
  } finally { await env.close(); }
});

test('malformed or mismatched replies are unknown, never a success', async () => {
  for (const reply of ['garbage', { ...record({ request_id: '00000000-0000-4000-8000-000000000000', account: 'acct-test', credit_id: 'credit-1' }, 'redeemed') }, { version: 1, error: 'internal secret=abc' }] as const) {
    const env = await setup(() => reply);
    try {
      const response = await post(env.http, credit);
      assert.equal(response.status, 200);
      const body = redeemRecord(await response.json());
      assert.equal(body.state, 'unknown');
      assert.doesNotMatch(JSON.stringify(body), /secret/);
    } finally { await env.close(); }
  }
});

test('an unreachable Quota socket is a safe, retryable failure with no request in flight', async () => {
  const env = await setup(() => 'hang', { missing: true });
  try {
    const body = redeemRecord(await (await post(env.http, credit)).json());
    assert.equal(body.state, 'failed');
    assert.equal(body.reason, 'quota_unavailable');
    assert.equal(env.quota.requests.length, 0);
  } finally { await env.close(); }
});

test('a silent Quota times out as unknown', async () => {
  const env = await setup(() => 'hang');
  try {
    const body = redeemRecord(await (await post(env.http, credit)).json());
    assert.equal(body.state, 'unknown');
  } finally { await env.close(); }
});

test('origin, header, content type and fetch-metadata refusals never reach Quota', async () => {
  const env = await setup(lifecycle({ state: 'redeemed' }));
  try {
    const cases: [string, Record<string, string | null>, number][] = [
      ['no Origin', { Origin: null }, 403],
      ['foreign Origin', { Origin: 'https://evil.example' }, 400],
      ['foreign Host', { Host: 'evil.example' }, 400],
      ['no action header', { [REDEEM_HEADER]: null }, 403],
      ['wrong action header', { [REDEEM_HEADER]: 'other' }, 403],
      ['cross-site fetch metadata', { 'Sec-Fetch-Site': 'cross-site' }, 403],
      ['same-site fetch metadata', { 'Sec-Fetch-Site': 'same-site' }, 403],
      ['form content type', { 'Content-Type': 'application/x-www-form-urlencoded' }, 400],
      ['text content type', { 'Content-Type': 'text/plain' }, 400],
      ['no content type', { 'Content-Type': null }, 400],
    ];
    for (const [name, headers, status] of cases) {
      const response = await post(env.http, credit, headers);
      assert.equal(response.status, status, name);
    }
    const ok = await post(env.http, credit, { 'Sec-Fetch-Site': 'same-origin', 'Content-Type': 'application/json; charset=utf-8' });
    assert.equal(ok.status, 200);
    assert.equal(env.quota.requests.length, 1);
  } finally { await env.close(); }
});

test('strict input validation rejects before contacting Quota', async () => {
  const env = await setup(lifecycle({ state: 'redeemed' }));
  try {
    const bad: unknown[] = [
      '', 'not json', '[]', 'null', '"x"', {}, { account: 'a' }, { credit_id: 'c' },
      { ...credit, extra: 1 }, { ...credit, request_id: '00000000-0000-4000-8000-000000000000' },
      { account: 1, credit_id: 'c' }, { account: '', credit_id: 'c' }, { account: 'a b', credit_id: 'c' },
      { account: '../x', credit_id: 'c' }, { account: 'a\n', credit_id: 'c' }, { account: 'a', credit_id: '-leading' },
      { account: 'a'.repeat(129), credit_id: 'c' }, { account: 'a', credit_id: 'c'.repeat(129) },
      { account: 'a', credit_id: 'c', pad: 'x'.repeat(1100) }, '{"account":"a","account":"b","credit_id":"c","credit_id":"d"}'.replace('"b"', '"b", "x":1'),
    ];
    for (const body of bad) assert.equal((await post(env.http, body)).status, 400, JSON.stringify(body)?.slice(0, 60));
    const query = await env.http.fetch(new Request('http://localhost' + REDEEM_PATH + '?x=1', { method: 'POST',
      headers: { Host: 'localhost', Origin: ORIGIN, 'Content-Type': 'application/json', [REDEEM_HEADER]: REDEEM_HEADER_VALUE }, body: JSON.stringify(credit) }));
    assert.equal(query.status, 400);
    assert.equal(env.quota.requests.length, 0);
  } finally { await env.close(); }
});

test('double submit returns the existing attempt, including concurrent submissions', async () => {
  const env = await setup(lifecycle({ state: 'pending' }));
  try {
    const [a, b, c] = await Promise.all([post(env.http, credit), post(env.http, credit), post(env.http, credit)]);
    const ids = new Set((await Promise.all([a, b, c].map(async response => redeemRecord(await response.json())))).map(item => item.request_id));
    assert.equal(ids.size, 1);
    const later = redeemRecord(await (await post(env.http, credit)).json());
    assert.ok(ids.has(later.request_id));
    assert.equal(env.quota.requests.filter(request => request.method === 'redeem_reset_credit').length, 1);
    // A different credit is an independent attempt.
    const other = redeemRecord(await (await post(env.http, { ...credit, credit_id: 'credit-2' })).json());
    assert.ok(!ids.has(other.request_id));
  } finally { await env.close(); }
});

test('a redeemed credit is not spent again, but a rejected attempt can be retried', async () => {
  const done = await setup(lifecycle({ state: 'redeemed' }));
  try {
    const first = redeemRecord(await (await post(done.http, credit)).json());
    const again = redeemRecord(await (await post(done.http, credit)).json());
    assert.equal(again.request_id, first.request_id);
    assert.equal(again.state, 'redeemed');
    assert.equal(done.quota.requests.filter(request => request.method === 'redeem_reset_credit').length, 1);
  } finally { await done.close(); }
  const rejected = await setup(lifecycle({ state: 'rejected', reason: 'nope' }));
  try {
    const first = redeemRecord(await (await post(rejected.http, credit)).json());
    const retry = redeemRecord(await (await post(rejected.http, credit)).json());
    assert.notEqual(retry.request_id, first.request_id);
  } finally { await rejected.close(); }
});

test('status reads validate the ID, fall back to the last known record and report permission errors', async () => {
  let reachable = true;
  const env = await setup((request, socket) => {
    if (!reachable) { socket.destroy(); return 'close'; }
    return lifecycle({ state: 'redeemed' })(request, socket);
  });
  try {
    const first = redeemRecord(await (await post(env.http, credit)).json());
    const get = (id: string) => env.http.fetch(new Request('http://localhost' + REDEEM_PATH + '/' + id, { headers: { Host: 'localhost' } }));
    assert.equal((await get('not-a-uuid')).status, 400);
    assert.equal((await get('00000000-0000-1000-8000-000000000000')).status, 400);
    reachable = false;
    const cached = redeemRecord(await (await get(first.request_id)).json());
    assert.equal(cached.state, 'unknown');
    assert.equal(cached.request_id, first.request_id);
    assert.equal((await get('00000000-0000-4000-8000-000000000000')).status, 503);
  } finally { await env.close(); }
  const denied = await setup(() => ({ version: 1, error: 'unauthorized' }));
  try {
    const response = await denied.http.fetch(new Request('http://localhost' + REDEEM_PATH + '/00000000-0000-4000-8000-000000000000', { headers: { Host: 'localhost' } }));
    assert.equal(response.status, 403);
  } finally { await denied.close(); }
});

test('without a redeem capability the server stays read-only and other POSTs stay refused', async () => {
  const http = createHttp(observer, { localHost: 'localhost', publicOrigin: ORIGIN, release: 'test', webRoot: '/does-not-exist' });
  try {
    assert.equal((await post(http, credit)).status, 422);
    const other = await http.fetch(new Request('http://localhost/api/v1/quota', { method: 'POST', headers: { Host: 'localhost', Origin: ORIGIN } }));
    assert.equal(other.status, 405);
    const put = await http.fetch(new Request('http://localhost' + REDEEM_PATH, { method: 'PUT', headers: { Host: 'localhost', Origin: ORIGIN } }));
    assert.equal(put.status, 405);
  } finally { await http.close(); }
});

test('the Quota endpoint follows the observer configuration order', async () => {
  const directory = await mkdtemp(join(tmpdir(), 'hub-redeem-config-'));
  try {
    const config = join(directory, 'connections.json');
    await writeFile(config, JSON.stringify({ schema_version: 1, quota: { socket: '/run/custom/q.sock', server_uid: 42 } }));
    assert.deepEqual(await resolveQuotaEndpoint({ AGENT_HUB_CONFIG: config }, 'linux'), { socket: '/run/custom/q.sock', uid: 42 });
    await writeFile(config, JSON.stringify({ schema_version: 1 }));
    assert.deepEqual(await resolveQuotaEndpoint({ AGENT_HUB_CONFIG: config }, 'linux'), { socket: '/run/agent-quota/quota.sock', uid: 999 });
    assert.equal(await resolveQuotaEndpoint({ AGENT_HUB_CONFIG: config }, 'darwin'), null);
    await writeFile(config, JSON.stringify({ schema_version: 1, quota: { socket: 'relative.sock', server_uid: 1 } }));
    assert.equal(await resolveQuotaEndpoint({ AGENT_HUB_CONFIG: config }, 'linux'), null);
    await writeFile(config, JSON.stringify({ schema_version: 1, quota: { socket: '/run/x.sock' } }));
    assert.equal(await resolveQuotaEndpoint({ AGENT_HUB_CONFIG: config }, 'linux'), null);
    assert.equal(await resolveQuotaEndpoint({ AGENT_HUB_CONFIG: join(directory, 'missing.json') }, 'linux'), null);
    assert.equal(await resolveQuotaEndpoint({ AGENT_HUB_CONFIG: 'relative.json' }, 'linux'), null);
  } finally { await rm(directory, { recursive: true, force: true }); }
});

/** Resolves the redeem endpoint exactly as the production client does, from a connection file. */
async function configured(config: unknown) {
  const directory = await mkdtemp(join(tmpdir(), 'hub-redeem-split-config-'));
  const path = join(directory, 'connections.json');
  await writeFile(path, JSON.stringify({ schema_version: 1, ...config as object }));
  const env = { AGENT_HUB_CONFIG: path };
  return {
    redeem: () => resolveRedeemEndpoint(env, 'linux'),
    quota: () => resolveQuotaEndpoint(env, 'linux'),
    async close() { await rm(directory, { recursive: true, force: true }); },
  };
}

test('without a quota.redeem block the redeem endpoint is the ordinary Quota endpoint', async () => {
  const plain = await configured({ quota: { socket: '/run/custom/q.sock', server_uid: 42 } });
  const absent = await configured({ schema_version: 1 });
  const other = await configured({ run: { socket: '/run/api.sock', broker_uid: 7 }, quota: { socket: '/run/custom/q.sock', server_uid: 42, unexpected: 1 } });
  try {
    for (const item of [plain, absent, other]) {
      const ordinary = await item.quota();
      assert.deepEqual(await item.redeem(), ordinary);
      assert.ok(ordinary);
    }
    // A split block never changes the endpoint of reads, priority and plan.
    const split = await configured({ quota: { socket: '/run/custom/q.sock', server_uid: 42, redeem: { socket: '/run/quota-redeem/quota.sock', server_uid: 43 } } });
    assert.deepEqual(await split.quota(), { socket: '/run/custom/q.sock', uid: 42 });
    assert.deepEqual(await split.redeem(), { socket: '/run/quota-redeem/quota.sock', uid: 43, split: true });
    await split.close();
  } finally { await Promise.all([plain.close(), absent.close(), other.close()]); }
});

test('a malformed or non-split quota.redeem block disables the action instead of falling back', async () => {
  const good = { socket: '/run/custom/q.sock', server_uid: 42 };
  const rejected: unknown[] = [
    { ...good, redeem: { socket: '/run/quota-redeem/quota.sock' } },
    { ...good, redeem: { server_uid: 43 } },
    { ...good, redeem: { socket: 'relative.sock', server_uid: 43 } },
    { ...good, redeem: { socket: '/run/quota-redeem/quota.sock', server_uid: '43' } },
    { ...good, redeem: { socket: '/run/quota-redeem/quota.sock', server_uid: -1 } },
    { ...good, redeem: { socket: '/run/quota-redeem/quota.sock', server_uid: 0 } },
    { ...good, redeem: { socket: '/run/quota-redeem/quota.sock', server_uid: 999 } },
    { ...good, redeem: { ...good } },
    { ...good, redeem: { ...good, server_uid: 43 } },
    // The same path under another UID, written plainly or unnormalized.
    { ...good, redeem: { socket: '/run/custom/q.sock', server_uid: 43 } },
    { ...good, redeem: { socket: '/run/custom/./q.sock', server_uid: 43 } },
    { ...good, redeem: { socket: '/run/custom/x/../q.sock', server_uid: 43 } },
    // Another path under the ordinary UID.
    { ...good, redeem: { socket: '/run/quota-redeem/quota.sock', server_uid: 42 } },
    { ...good, redeem: 'yes' }, { ...good, redeem: null }, { ...good, redeem: [] }, { ...good, redeem: true }, { ...good, redeem: 0 },
    { socket: '/run/custom/q.sock', redeem: { socket: '/run/quota-redeem/quota.sock', server_uid: 43 } },
    { socket: 'relative.sock', server_uid: 42, redeem: { socket: '/run/quota-redeem/quota.sock', server_uid: 43 } },
  ];
  const defaultSplit = { socket: '/run/quota-redeem/quota.sock', server_uid: 43 };
  const accepted: unknown[] = [
    // The ordinary endpoint may be the Linux default (UID 999).
    { redeem: defaultSplit },
    { socket: '/run/custom/q.sock', server_uid: 42, redeem: defaultSplit },
    { ...good, redeem: { socket: '/run/custom/../quota-redeem/quota.sock', server_uid: 43 } },
  ];
  const splitOf = (quota: { redeem: { socket: string; server_uid: number } }) => ({ socket: quota.redeem.socket, uid: quota.redeem.server_uid, split: true });
  try {
    for (const quota of rejected) {
      const item = await configured({ quota });
      try { assert.equal(await item.redeem(), null, JSON.stringify(quota)); } finally { await item.close(); }
    }
    for (const quota of accepted) {
      const item = await configured({ quota });
      try { assert.deepEqual(await item.redeem(), splitOf(quota as Parameters<typeof splitOf>[0]), JSON.stringify(quota)); } finally { await item.close(); }
    }
    // An explicit missing or relative file disables the action; with only the default lookup both resolvers agree.
    assert.equal(await resolveRedeemEndpoint({ AGENT_HUB_CONFIG: join(tmpdir(), 'hub-redeem-absent', 'x.json') }, 'linux'), null);
    assert.equal(await resolveRedeemEndpoint({ AGENT_HUB_CONFIG: 'relative.json' }, 'linux'), null);
    assert.deepEqual(await resolveRedeemEndpoint({}, 'darwin'), await resolveQuotaEndpoint({}, 'darwin'));
  } finally { /* only short-lived config directories, closed above */ }
});

test('with no connection file the redeem endpoint is the same default as the ordinary one', async () => {
  const env = { HOME: join(tmpdir(), 'hub-redeem-no-home'), XDG_CONFIG_HOME: join(tmpdir(), 'hub-redeem-no-xdg') };
  const ordinary = await resolveQuotaEndpoint(env, 'linux');
  assert.ok(ordinary);
  assert.deepEqual(await resolveRedeemEndpoint(env, 'linux'), ordinary);
});

const methods = (requests: Record<string, unknown>[]) => requests.map(request => request.method);

/** Native v1 snapshot envelope for one account, as Agent Quota frames it. */
function snapshot(accounts: unknown[]) {
  return { version: 1, result: { schema_version: 2, revision: 1, evaluated_at: 100, coverage: { state: 'complete' }, accounts } };
}

/** A snapshot row whose single credit is usable now. */
function creditRow(overrides: Record<string, unknown> = {}, credit: Record<string, unknown> = {}) {
  return { account: 'acct-test', reset_credits: { known: true, available_count: 1, observed_at: 100, credits: [
    { id: 'credit-1', provider_kind: 'codex', label: 'Banked reset', scope: 'all', resets_left: 2, usable_now: true, granted_at: 80, expires_at: 200, ...credit },
  ] }, ...overrides };
}

test('only an exact native snapshot proves a credit', () => {
  const proves = (reply: unknown) => snapshotProvesCredit(reply, 'acct-test', 'credit-1');
  assert.equal(proves(snapshot([creditRow()])), true);
  assert.equal(proves(snapshot([creditRow({}, { resets_left: null })])), true);
  for (const resets_left of [undefined, -1, 0.5, '1', 2 ** 32]) {
    assert.equal(proves(snapshot([creditRow({}, { resets_left })])), false);
  }
  assert.equal(proves(snapshot([creditRow({ account: 'other' }), creditRow()])), true);
  const refused: unknown[] = [
    null, 'x', [], {}, { version: 2, result: snapshot([]).result }, { result: snapshot([]).result },
    { ...snapshot([]), error: 'forbidden' }, { version: 1 }, { version: 1, result: snapshot([]).result, extra: 1 },
    { version: 1, error: 'unknown_account' }, { version: 1, error: 'forbidden' },
    { version: 1, result: { schema_version: 1, accounts: [creditRow()] } }, { version: 1, result: { schema_version: 2, accounts: {} } },
    { version: 1, result: { schema_version: 2, accounts: [creditRow()] } },
    { version: 1, result: { schema_version: 2, accounts: [creditRow({ account: 'other' })] } },
    // A duplicated or missing account is not a unique exact match.
    snapshot([creditRow({ account: 'other' })]), snapshot([]), snapshot([creditRow(), creditRow()]), snapshot([null, 'x']),
    // Unknown, empty or malformed inventory.
    snapshot([creditRow({ reset_credits: undefined })]), snapshot([creditRow({ reset_credits: { known: false } })]),
    snapshot([creditRow({ reset_credits: { known: true, available_count: 0, observed_at: 100, credits: [] } })]),
    snapshot([creditRow({ reset_credits: { known: true, available_count: null, observed_at: 100, credits: [{ id: 'credit-1', usable_now: true }] } })]),
    snapshot([creditRow({ reset_credits: { known: true, available_count: 1, credits: [{ id: 'credit-1', usable_now: true }] } })]),
    snapshot([creditRow({ reset_credits: { known: true, available_count: 1, observed_at: -1, credits: [{ id: 'credit-1', usable_now: true }] } })]),
    snapshot([creditRow({ reset_credits: { known: true, available_count: 1, observed_at: '100', credits: [{ id: 'credit-1', usable_now: true }] } })]),
    snapshot([creditRow({ reset_credits: { known: true, available_count: 1, observed_at: 100, credits: {} } })]),
    // The requested credit must exist once, be usable now and unspent.
    snapshot([creditRow({}, { id: 'credit-2' })]), snapshot([creditRow({}, { usable_now: false })]), snapshot([creditRow({}, { usable_now: 'true' })]),
    snapshot([creditRow({}, { resets_left: 0 })]), snapshot([creditRow({ reset_credits: { known: true, available_count: 2, observed_at: 100,
      credits: [{ id: 'credit-1', usable_now: true }, { id: 'credit-1', usable_now: true }] } })]),
  ];
  for (const reply of refused) assert.equal(proves(reply), false, JSON.stringify(reply)?.slice(0, 90));
  assert.equal(snapshotProvesCredit(snapshot([creditRow()]), 'acct-tes', 'credit-1'), false);
});

test('a split endpoint proves the credit with one snapshot, then receives redeem and status only', async () => {
  const ordinary = await fakeQuota(lifecycle({ state: 'redeemed' }));
  const writes = lifecycle({ state: 'redeemed' });
  const split = await fakeQuota((request, socket) => request.method === 'snapshot' ? snapshot([creditRow()]) : writes(request, socket));
  // The split names another path and another UID than the ordinary endpoint, as the configuration requires.
  const config = await configured({ quota: { socket: ordinary.path, server_uid: split.uid + 1000, redeem: { socket: split.path, server_uid: split.uid } } });
  const redeem = createRedeemService(createQuotaRedeemClient(config.redeem, 1000));
  try {
    const first = await redeem.submit('acct-test', 'credit-1');
    assert.equal(first.state, 'pending');
    assert.equal((await redeem.status(first.request_id)).state, 'redeemed');
    assert.equal(ordinary.requests.length, 0);
    assert.deepEqual(methods(split.requests), ['snapshot', 'redeem_reset_credit', 'redeem_status']);
    assert.deepEqual(split.requests[0], { version: 1, method: 'snapshot', accounts: ['acct-test'] });
    // The submission goes to the same resolved protected socket, with the unchanged request shape.
    assert.deepEqual(Object.keys(split.requests[1]!).sort(), ['account', 'credit_id', 'method', 'request_id', 'version']);
    // Reads, priority and plan keep the ordinary endpoint from the same file.
    assert.deepEqual(await config.quota(), { socket: ordinary.path, uid: split.uid + 1000 });
  } finally { await config.close(); await split.close(); await ordinary.close(); }
});

test('without a split the client never asks for a snapshot', async () => {
  const quota = await fakeQuota(lifecycle({ state: 'redeemed' }));
  try {
    const redeem = createRedeemService(createQuotaRedeemClient(async () => ({ socket: quota.path, uid: quota.uid }), 1000));
    const first = redeemRecord(await redeem.submit('acct-test', 'credit-1'));
    await redeem.status(first.request_id);
    assert.deepEqual(methods(quota.requests), ['redeem_reset_credit', 'redeem_status']);
  } finally { await quota.close(); }
});

test('a split submission that the protected snapshot does not prove is refused without a redeem', async () => {
  const refused: [string, unknown][] = [
    ['wrong account', snapshot([creditRow({ account: 'other' })])],
    ['duplicated account', snapshot([creditRow(), creditRow()])],
    ['credit not usable now', snapshot([creditRow({}, { usable_now: false })])],
    ['other credit is usable', snapshot([creditRow({}, { id: 'credit-2' })])],
    ['spent credit', snapshot([creditRow({}, { resets_left: 0 })])],
    ['unknown inventory', snapshot([creditRow({ reset_credits: { known: false } })])],
    ['empty inventory', snapshot([creditRow({ reset_credits: { known: true, available_count: 0, observed_at: 100, credits: [] } })])],
    ['no observation time', snapshot([creditRow({ reset_credits: { known: true, available_count: 1, credits: [{ id: 'credit-1', usable_now: true }] } })])],
    ['other schema', { version: 1, result: { schema_version: 1, accounts: [creditRow()] } }],
    ['unknown account', { version: 1, error: 'unknown_account' }],
    ['unsupported method', { version: 1, error: 'unsupported_method' }],
    ['result and error', { ...snapshot([creditRow()]), error: 'forbidden' }],
  ];
  for (const [name, reply] of refused) {
    const ordinary = await fakeQuota(lifecycle({ state: 'redeemed' }));
    const writes = lifecycle({ state: 'redeemed' });
    const split = await fakeQuota((request, socket) => request.method === 'snapshot' ? reply : writes(request, socket));
    const config = await configured({ quota: { socket: ordinary.path, server_uid: split.uid + 1000, redeem: { socket: split.path, server_uid: split.uid } } });
    try {
      const record = await createRedeemService(createQuotaRedeemClient(config.redeem, 1000)).submit('acct-test', 'credit-1');
      assert.equal(record.state, 'failed', name);
      assert.equal(record.reason, 'credit_unavailable', name);
      assert.deepEqual(methods(split.requests), ['snapshot'], name);
      assert.equal(ordinary.requests.length, 0, name);
    } finally { await config.close(); await split.close(); await ordinary.close(); }
  }
});

test('a refused, silent or untrusted split endpoint never falls back to the ordinary socket', async () => {
  const cases: [Behavior, (service: ReturnType<typeof createRedeemService>, requestId: string) => Promise<unknown>][] = [
    // The caller is refused: 403 on the snapshot, so no redeem; status is refused too, one request each.
    [() => ({ version: 1, error: 'forbidden' }), async (service, requestId) => {
      const denied = (error: unknown) => error instanceof HubError && error.code === 'forbidden';
      assert.equal(await service.submit('acct-test', 'credit-1').then(() => false, denied), true);
      assert.equal(await service.status(requestId).then(() => false, denied), true);
      return requestId;
    }],
    // A silent split endpoint: the unanswered snapshot sends nothing; the failed attempt is not remembered, so
    // asking about it stays 503 like any unknown request.
    [() => 'hang', async service => {
      const record = redeemRecord(await service.submit('acct-test', 'credit-1'));
      assert.equal(record.state, 'failed');
      assert.equal(record.reason, 'quota_unavailable');
      const unknown = (error: unknown) => error instanceof HubError && error.code === 'source_unavailable';
      assert.equal(await service.status(record.request_id).then(() => false, unknown), true);
      return record.request_id;
    }],
    // A dropped or unreadable snapshot reply: nothing is sent and no record is invented.
    [(request, socket) => { if (request.method === 'snapshot') { socket.destroy(); return 'close'; } return record(request, 'pending'); },
      async service => {
      const record = redeemRecord(await service.submit('acct-test', 'credit-1'));
      assert.equal(record.state, 'failed');
      assert.equal(record.reason, 'quota_unavailable');
      return record.request_id;
    }],
  ];
  for (const [behavior, exercise] of cases) {
    const ordinary = await fakeQuota(lifecycle({ state: 'redeemed' }));
    const split = await fakeQuota(behavior);
    const quota = { socket: ordinary.path, server_uid: split.uid + 1000 };
    /** One connection file with the given split block, and a redeem service using its real resolver. */
    const wire = async (redeem: { socket: string; server_uid: number }) => {
      const config = await configured({ quota: { ...quota, redeem } });
      return { config, redeem: createRedeemService(createQuotaRedeemClient(config.redeem, 1000)) };
    };
    const unavailable = (record: { state: string; reason: string | null }) => { assert.equal(record.state, 'failed'); assert.equal(record.reason, 'quota_unavailable'); };
    try {
      // Another UID owns the socket: nothing is sent anywhere.
      const wrongOwner = await wire({ socket: split.path, server_uid: split.uid + 1 });
      try { unavailable(await wrongOwner.redeem.submit('acct-test', 'credit-1')); } finally { await wrongOwner.config.close(); }
      // Missing socket: nothing is sent anywhere.
      const missing = await wire({ socket: split.path + '.absent', server_uid: split.uid });
      try { unavailable(await missing.redeem.submit('acct-test', 'credit-1')); } finally { await missing.config.close(); }
      // Reachable by others: not trusted, nothing is sent.
      await chmod(split.path, 0o666);
      const open = await wire({ socket: split.path, server_uid: split.uid });
      try { unavailable(await open.redeem.submit('acct-test', 'credit-1')); } finally { await chmod(split.path, 0o660); await open.config.close(); }
      assert.equal(split.requests.length, 0);
      assert.equal(ordinary.requests.length, 0);
      // Trusted split endpoint: one snapshot, then at most one redeem; a failure is not retried.
      const trusted = await wire({ socket: split.path, server_uid: split.uid });
      try {
        const first = await exercise(trusted.redeem, '00000000-0000-4000-8000-000000000000');
        assert.match(String(first), uuid4);
      } finally { await trusted.config.close(); }
      const sent = methods(split.requests);
      assert.equal(sent[0], 'snapshot');
      // No failed snapshot authorizes a redemption.
      assert.equal(sent.filter(method => method === 'redeem_reset_credit').length, 0);
      assert.equal(sent.filter(method => method === 'snapshot').length, 1);
      assert.ok(sent.every(method => method === 'snapshot' || method === 'redeem_reset_credit' || method === 'redeem_status'), JSON.stringify(sent));
      assert.equal(ordinary.requests.length, 0);
    } finally { await split.close(); await ordinary.close(); }
  }
});

test('an endpoint owned by another uid or reachable by others is not trusted', async () => {
  const quota = await fakeQuota(lifecycle({ state: 'redeemed' }));
  try {
    const wrongUid = createRedeemService(createQuotaRedeemClient(async () => ({ socket: quota.path, uid: quota.uid + 1 }), 1000));
    assert.equal((await wrongUid.submit('acct-test', 'credit-1')).reason, 'quota_unavailable');
    await chmod(quota.path, 0o666);
    const open = createRedeemService(createQuotaRedeemClient(async () => ({ socket: quota.path, uid: quota.uid }), 1000));
    assert.equal((await open.submit('acct-test', 'credit-1')).state, 'failed');
    assert.equal(quota.requests.length, 0);
  } finally { await quota.close(); }
});
