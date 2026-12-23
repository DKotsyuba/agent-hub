/** Exercises the owner HTTP boundary against a task-local synthetic Agent Secrets socket. */
import assert from 'node:assert/strict';
import { chmod, chown, mkdtemp, rm, symlink, writeFile } from 'node:fs/promises';
import { createServer } from 'node:net';
import { join } from 'node:path';
import test from 'node:test';
import { API_RESPONSES, SECRETS_FRAME_LIMIT, SECRETS_PATH, SECRETS_TOKEN_HEADER, parseApiRequest } from '@agent-hub/domain';
import { createHttp, type Transport } from '../src/http.ts';
import { listen } from '../src/main.ts';
import type { ObservationClient } from '../src/observer.ts';
import { secretsConfig, type SecretsConfig } from '../src/secrets.ts';

const TOKEN = 'a'.repeat(64);
const SESSION = 'b'.repeat(64);
const ACTIVATE = { op: 'vault_activate', id: 'c'.repeat(64), key: 'd'.repeat(64), recovery: 'e'.repeat(64) };
const UNLOCK = { op: 'vault_unlock', key: ACTIVATE.key };
const STATUS = { op: 'vault_status' };
const PAIR = { op: 'vault_pair', code: 'abcdef0123456789' };
const SETUP = { ...ACTIVATE, op: 'vault_setup' };
const TICKET = 'f'.repeat(64);
const KEYS = { op: 'vault_keys' };
const ORIGIN = 'https://hub.example.test';
const METADATA = {
  name: 'TEST_KEY', description: 'Fixture metadata', project: 'demo-1',
  uids: [1234], expires_at: null,
};
const LEGACY_METADATA = {
  ...METADATA, mode: 'protected', method: 'POST', url: 'https://api.example.test/legacy', revision: 1,
};
const SECRET = 'synthetic-secret-value';
const LIST = { op: 'list' };

/** Provides no observation path for Secrets management to call. */
const observer: ObservationClient = {
  async read() { throw new Error('unexpected observation'); },
  async close() {},
};

/** Starts a private Unix listener with one scripted reply per connection and tracks every request. */
async function fixture() {
  const directory = await mkdtemp(join(process.env.TMPDIR!, 's-'));
  await chown(directory, process.getuid!(), process.getgid!());
  await chmod(directory, 0o750);
  const socket = join(directory, 's');
  const tokenFile = join(directory, 'token');
  await writeFile(tokenFile, TOKEN + '\n', { mode: 0o600 });
  const requests: Record<string, unknown>[] = [];
  let connections = 0;
  let respond: (request: Record<string, unknown>) => string | Buffer = () => '{"ok":false,"error":"forbidden"}\n';
  const resident = createServer(client => {
    connections++;
    let frame = '';
    client.setEncoding('utf8');
    client.on('error', () => {});
    client.on('data', chunk => {
      frame += chunk;
      if (!frame.endsWith('\n')) return;
      const request = JSON.parse(frame);
      requests.push(request);
      client.end(respond(request));
    });
  });
  await new Promise<void>((ready, reject) => resident.once('error', reject).listen(socket, ready));
  await chmod(socket, 0o660);
  return {
    directory, config: { socket, uid: process.getuid!(), tokenFile }, requests,
    connections: () => connections,
    respondWith(reply: typeof respond) { respond = reply; },
    async close() {
      await new Promise<void>((ready, reject) => resident.close(error => error ? reject(error) : ready()));
      await rm(directory, { recursive: true, force: true });
    },
  };
}

/** Constructs the production handler, with the private HTTPS gateway's request headers by default. */
function handler(secrets?: SecretsConfig) {
  const http = createHttp(observer, { localHost: 'localhost', publicOrigin: ORIGIN, release: 'test', webRoot: '/nonexistent', secrets });
  return {
    http,
    send(input: unknown = LIST, options: {
      headers?: Record<string, string | null>; query?: string; method?: string; transport?: Transport; body?: BodyInit;
    } = {}) {
      const method = options.method ?? 'POST';
      const headers = new Headers({ host: 'localhost', origin: ORIGIN, 'sec-fetch-site': 'same-origin',
        'content-type': 'application/json', [SECRETS_TOKEN_HEADER]: TOKEN });
      for (const [name, value] of Object.entries(options.headers ?? {})) {
        if (value === null) headers.delete(name);
        else headers.set(name, value);
      }
      const body = method === 'POST' ? options.body ?? (typeof input === 'string' ? input : JSON.stringify(input)) : undefined;
      return http.fetch(new Request('http://localhost' + SECRETS_PATH + (options.query ?? ''), { method, headers, body }),
        undefined, options.transport ?? 'unix');
    },
  };
}

/** Checks a fixed uncached JSON error without relying on producer messages. */
async function refused(response: Response, status: number, error: string) {
  assert.equal(response.status, status);
  assert.equal(response.headers.get('cache-control'), 'no-store');
  assert.deepEqual(await response.json(), { ok: false, error });
}

test('the optional configuration and exact POST route fail closed', async () => {
  const config = {
    AGENT_HUB_SECRETS_SOCKET: '/run/agent-secrets/secrets.sock',
    AGENT_HUB_SECRETS_SERVER_UID: '1234',
    AGENT_HUB_SECRETS_TOKEN_FILE: '/run/agent-hub/token',
  };
  assert.equal(secretsConfig({}), undefined);
  assert.equal(secretsConfig({ ...config, AGENT_HUB_SECRETS_SERVER_UID: '4294967296' }), undefined);
  assert.equal(secretsConfig({ ...config, AGENT_HUB_SECRETS_TOKEN_FILE: 'relative' }), undefined);
  assert.deepEqual(secretsConfig({ ...config, AGENT_HUB_SECRETS_TOKEN_FILE: undefined }),
    { socket: config.AGENT_HUB_SECRETS_SOCKET, uid: 1234, tokenFile: undefined });
  assert.deepEqual(secretsConfig(config), { socket: config.AGENT_HUB_SECRETS_SOCKET, uid: 1234, tokenFile: config.AGENT_HUB_SECRETS_TOKEN_FILE });
  assert.equal(parseApiRequest(new URL('http://localhost' + SECRETS_PATH)), null);
  const api = handler();
  try {
    await refused(await api.send(), 503, 'unavailable');
    const get = await api.send(undefined, { method: 'GET' });
    assert.equal(get.headers.get('allow'), 'POST');
    await refused(get, 405, 'invalid_request');
  } finally { await api.http.close(); }
});

test('the guard refuses bad origin, proof, fields, contents and framing before any producer connection', async () => {
  const resident = await fixture();
  const api = handler(resident.config);
  try {
    const badOrigins: Record<string, string | null>[] = [{ origin: null }, { origin: 'https://elsewhere.test' }, { 'sec-fetch-site': 'same-site' }];
    for (const headers of badOrigins) {
      for (const body of [LIST, STATUS, UNLOCK, ACTIVATE, KEYS, PAIR, SETUP]) {
        await refused(await api.send(body, { headers }), 403, 'forbidden');
      }
    }
    await refused(await api.send(LIST, { transport: 'loopback' }), 403, 'forbidden');
    await refused(await api.send(UNLOCK, { transport: 'loopback' }), 403, 'forbidden');
    for (const token of [null, 'bad', TOKEN.toUpperCase(), TOKEN + ', ' + TOKEN]) {
      for (const body of [LIST, ACTIVATE, KEYS]) {
        await refused(await api.send(body, { headers: { [SECRETS_TOKEN_HEADER]: token } }), 401, 'unauthorized');
      }
    }
    await refused(await api.send(ACTIVATE, { headers: { [SECRETS_TOKEN_HEADER]: SESSION } }), 401, 'unauthorized');
    await refused(await api.send({ ...ACTIVATE, key: SESSION }, { headers: { [SECRETS_TOKEN_HEADER]: SESSION } }), 401, 'unauthorized');
    await refused(await api.send(LIST, { headers: { 'content-type': 'text/plain' } }), 400, 'invalid_request');
    await refused(await api.send(LIST, { query: '?name=TEST_KEY' }), 400, 'invalid_request');
    const put = { op: 'put', ...METADATA, value: SECRET };
    for (const body of [
      '{', null, [], { ...LIST, unexpected: true }, { op: 'env', name: METADATA.name },
      { op: 'hub', session: null, request: LIST }, { ...LIST, session: null }, { ...STATUS, session: SESSION },
      { ...UNLOCK, id: ACTIVATE.id }, { ...UNLOCK, key: 'x'.repeat(64) }, { ...UNLOCK, key: ACTIVATE.key + '\n' },
      { ...ACTIVATE, recovery: ACTIVATE.key }, { ...ACTIVATE, id: ACTIVATE.key }, { ...ACTIVATE, id: ACTIVATE.recovery },
      { ...ACTIVATE, id: TOKEN }, { ...ACTIVATE, key: TOKEN }, { ...ACTIVATE, recovery: TOKEN },
      { ...ACTIVATE, key: '0'.repeat(64) }, { ...ACTIVATE, recovery: null }, { ...ACTIVATE, id: ACTIVATE.id.toUpperCase() },
      { ...KEYS, session: SESSION }, { op: 'vault_add', id: ACTIVATE.id, key: ACTIVATE.id },
      { op: 'vault_remove', id: ACTIVATE.id.slice(1) }, { op: 'vault_recovery', recovery: '0'.repeat(64) },
      { op: 'vault_logout', session: SESSION }, { op: 'vault_lock', force: true },
      { op: 'request', name: METADATA.name, body: null }, { ...put, revision: 0 },
      { ...put, url: 'https://api.example.test/' }, { ...put, url: null }, { ...put, method: null },
      { ...put, mode: 'trusted', method: 'POST' }, { ...put, mode: 'protected' }, { ...put, mode: null },
      { ...put, project: 'a/b' },
      { ...put, description: '界'.repeat(171) }, { ...put, value: '\u0085' }, { ...put, value: '\ud800' },
      { ...put, value: '界'.repeat(2731) }, { ...put, uids: Array.from({ length: 65 }, (_, uid) => uid) },
      { op: 'rotate', name: METADATA.name, revision: Number.MAX_SAFE_INTEGER + 1, value: SECRET },
      { op: 'grant', name: METADATA.name, revision: 1, uids: [1], value: SECRET },
    ]) await refused(await api.send(body), 400, 'invalid_request');
    await refused(await api.send(LIST, { body: new Uint8Array([0xff]) }), 400, 'invalid_request');
    await refused(await api.send(LIST, { body: ' '.repeat(SECRETS_FRAME_LIMIT) }), 400, 'invalid_request');
    assert.equal(resident.connections(), 0);
  } finally { await api.http.close(); await resident.close(); }
});

test('onboarding without a token file sends exact frames and returns uncached proof envelopes', async () => {
  const resident = await fixture();
  await rm(resident.config.tokenFile);
  const api = handler({ socket: resident.config.socket, uid: resident.config.uid });
  const log = console.error;
  const lines: string[] = [];
  console.error = (line: string) => { lines.push(line); };
  try {
    for (const [body, proof, data] of [
      [STATUS, null, { mode: 'uninitialized', locked: true }],
      [PAIR, null, { ticket: TICKET, expires_in: 900 }],
      [SETUP, TICKET, { session: SESSION }],
    ] as const) {
      const expected = { ok: true, data };
      resident.respondWith(() => JSON.stringify(expected) + '\n');
      const response = await api.send(body, { headers: { [SECRETS_TOKEN_HEADER]: proof } });
      assert.equal(response.status, 200);
      assert.equal(response.headers.get('cache-control'), 'no-store');
      assert.deepEqual(API_RESPONSES.secrets(await response.json()), expected);
    }
    resident.respondWith(() => '{"ok":false,"error":"forbidden"}\n');
    await refused(await api.send(LIST, { headers: { [SECRETS_TOKEN_HEADER]: TICKET } }), 403, 'forbidden');
    await refused(await api.send(PAIR, { headers: { [SECRETS_TOKEN_HEADER]: null } }), 403, 'forbidden');
    await refused(await api.send(SETUP, { headers: { [SECRETS_TOKEN_HEADER]: TICKET } }), 403, 'forbidden');
    assert.deepEqual(resident.requests, [
      STATUS, PAIR, { ...SETUP, ticket: TICKET }, { op: 'hub', session: TICKET, request: LIST }, PAIR, { ...SETUP, ticket: TICKET },
    ]);
    assert.equal(resident.connections(), resident.requests.length);
    assert.deepEqual(lines.map(line => JSON.parse(line)), [
      { event: 'secrets_management', op: PAIR.op, outcome: 'ok' },
      { event: 'secrets_management', op: SETUP.op, outcome: 'ok' },
      { event: 'secrets_management', op: PAIR.op, outcome: 'forbidden' },
      { event: 'secrets_management', op: SETUP.op, outcome: 'forbidden' },
    ]);
  } finally { console.error = log; await api.http.close(); await resident.close(); }
});

test('onboarding rejects issuance, forged bodies, and proof aliases before connecting', async () => {
  const resident = await fixture();
  const api = handler(resident.config);
  try {
    await refused(await api.send({ op: 'vault_init' }, { method: 'GET' }), 405, 'invalid_request');
    await refused(await api.send(PAIR), 400, 'invalid_request');
    await refused(await api.send(SETUP, { headers: { [SECRETS_TOKEN_HEADER]: null } }), 403, 'forbidden');
    for (const proof of [TICKET.toUpperCase(), TICKET + ', ' + TICKET]) {
      await refused(await api.send(SETUP, { headers: { [SECRETS_TOKEN_HEADER]: proof } }), 400, 'invalid_request');
    }
    for (const body of [
      { op: 'vault_init' }, { op: 'hub', request: { op: 'vault_init' }, session: null },
      { op: 'hub', request: PAIR, session: null }, { op: 'hub', request: SETUP, session: TICKET },
      { ...PAIR, code: PAIR.code.toUpperCase() }, { ...PAIR, code: PAIR.code + '\n' },
      { ...PAIR, code: TICKET }, { ...PAIR, session: TICKET },
      { ...SETUP, code: PAIR.code }, { ...SETUP, ticket: TICKET }, { ...SETUP, session: TICKET },
      { ...SETUP, id: TICKET }, { ...SETUP, key: TICKET }, { ...SETUP, recovery: TICKET },
      { ...SETUP, recovery: SETUP.key },
    ]) await refused(await api.send(body, { headers: { [SECRETS_TOKEN_HEADER]: body.op === PAIR.op ? null : TICKET } }), 400, 'invalid_request');
    assert.equal(resident.connections(), 0);
  } finally { await api.http.close(); await resident.close(); }
});

test('onboarding rejects forged producer replies and echoed proofs', async () => {
  const resident = await fixture();
  const api = handler(resident.config);
  try {
    const cases = [
      [PAIR, null, { session: SESSION }], [PAIR, null, { ticket: TICKET, expires_in: 901 }],
      [PAIR, null, { ticket: TICKET.toUpperCase(), expires_in: 900 }],
      [PAIR, null, { ticket: TICKET, expires_in: 900, code: PAIR.code }],
      [SETUP, TICKET, { ticket: TICKET, expires_in: 900 }],
      [SETUP, TICKET, { session: SESSION, ticket: TICKET }],
      ...[SETUP.id, SETUP.key, SETUP.recovery, TICKET].map(session => [SETUP, TICKET, { session }] as const),
    ] as const;
    for (const [body, proof, data] of cases) {
      resident.respondWith(() => JSON.stringify({ ok: true, data }) + '\n');
      await refused(await api.send(body, { headers: { [SECRETS_TOKEN_HEADER]: proof } }), 503, 'unavailable');
    }
    assert.equal(resident.connections(), cases.length);
  } finally { await api.http.close(); await resident.close(); }
});

test('the listener wraps all owner operations for legacy and session access and only returns redacted metadata', async () => {
  const resident = await fixture();
  const api = handler(resident.config);
  const socket = join(resident.directory, 'h');
  const listener = await listen(api.http, { unix: socket });
  const audit = [
    { at: 1_800_000_001, uid: 1234, op: 'grant', name: METADATA.name, ok: true },
    { at: 1_800_000_000, uid: 1234, op: 'request', name: LEGACY_METADATA.name, ok: true },
  ];
  const rows = [
    LEGACY_METADATA,
    { ...LEGACY_METADATA, name: 'DISABLED_KEY', url: null, method: null },
    { ...METADATA, name: 'TRUSTED_KEY', mode: 'trusted', revision: 2 },
  ];
  const ops = [
    LIST, { op: 'audit' },
    { op: 'put', ...METADATA, name: 'NEW_KEY', value: SECRET },
    { op: 'put', ...METADATA, name: 'TRUSTED_KEY', mode: 'trusted', value: '界'.repeat(2730) },
    { op: 'rotate', name: METADATA.name, revision: 1, value: SECRET },
    { op: 'grant', name: METADATA.name, revision: 2, uids: [] },
    { op: 'revoke', name: METADATA.name, revision: 3 },
  ];
  /** Returns the operation-specific success data for the synthetic daemon. */
  function success({ op, name }: { op: string; name?: string }) {
    return { ok: true, data: op === 'list' ? rows : op === 'audit' ? audit : { name } };
  }
  resident.respondWith(({ request }) => JSON.stringify(success(request as typeof ops[number])) + '\n');
  const log = console.error;
  const lines: string[] = [];
  console.error = (line: string) => { lines.push(line); };
  try {
    for (const proof of [TOKEN, SESSION]) for (const request of ops) {
      const init = { unix: socket, method: 'POST', headers: { origin: ORIGIN, 'sec-fetch-site': 'same-origin',
        'content-type': 'application/json', [SECRETS_TOKEN_HEADER]: proof }, body: JSON.stringify(request) };
      const response = await fetch('http://localhost' + SECRETS_PATH, init);
      assert.equal(response.status, 200);
      assert.equal(response.headers.get('cache-control'), 'no-store');
      const result = await response.json();
      assert.deepEqual(API_RESPONSES.secrets(result), result);
      assert.deepEqual(result, request.op === 'list'
        ? { ok: true, data: rows.map(row => ({ ...row, url: null, method: null })) }
        : success(request));
    }
    assert.deepEqual(resident.requests, [null, SESSION].flatMap(session => ops.map(request => ({
      op: 'hub', session, request: request.op === 'put' ? { ...request, mode: 'trusted' } : request,
    }))));
    assert.equal(resident.connections(), 2 * ops.length);
    const mutations = ops.slice(2).map(({ op }) => ({ event: 'secrets_management', op, outcome: 'ok' }));
    assert.deepEqual(lines.map(line => JSON.parse(line)), [...mutations, ...mutations]);
  } finally { console.error = log; await listener.stop(); await resident.close(); }
});

test('vault operations send exact private frames and expose only checked data and fixed log fields', async () => {
  const resident = await fixture();
  const api = handler(resident.config);
  const log = console.error;
  const lines: string[] = [];
  console.error = (line: string) => { lines.push(line); };
  try {
    const calls = [
      [ACTIVATE, TOKEN, { session: SESSION }],
      [STATUS, null, { mode: 'passkey', locked: true }],
      [UNLOCK, null, { session: SESSION }],
      [{ op: 'vault_unlock', key: ACTIVATE.recovery }, TOKEN, { session: SESSION }],
      [KEYS, SESSION, { ids: [ACTIVATE.id] }],
      [{ op: 'vault_add', id: ACTIVATE.id, key: ACTIVATE.key }, SESSION, { done: true }],
      [{ op: 'vault_remove', id: ACTIVATE.id }, SESSION, { done: true }],
      [{ op: 'vault_recovery', recovery: ACTIVATE.recovery }, SESSION, { done: true }],
      [{ op: 'vault_logout' }, SESSION, { done: true }],
      [{ op: 'vault_lock' }, SESSION, { done: true }],
      [LIST, SESSION, []],
    ] as const;
    for (const [body, proof, data] of calls) {
      const expected = { ok: true, data };
      resident.respondWith(() => JSON.stringify(expected) + '\n');
      const response = await api.send(body, { headers: { [SECRETS_TOKEN_HEADER]: proof } });
      assert.equal(response.status, 200);
      assert.equal(response.headers.get('cache-control'), 'no-store');
      const result = await response.json();
      assert.deepEqual(result, expected);
      assert.deepEqual(API_RESPONSES.secrets(result), expected);
      if (body === ACTIVATE) await rm(resident.config.tokenFile);
    }
    assert.deepEqual(resident.requests, calls.map(([body, proof]) => body === LIST
      ? { op: 'hub', session: SESSION, request: LIST } : proof === SESSION ? { ...body, session: proof } : body));
    assert.equal(resident.connections(), calls.length);
    assert.deepEqual(lines.map(line => JSON.parse(line)), calls.filter(([body]) => body !== STATUS && body !== KEYS && body !== LIST)
      .map(([body]) => ({ event: 'secrets_management', op: body.op, outcome: 'ok' })));
  } finally { console.error = log; await api.http.close(); await resident.close(); }
});

test('only the daemon authorizes sessions and legacy wrappers, with no fallback on denial', async () => {
  const resident = await fixture();
  const api = handler(resident.config);
  try {
    await refused(await api.send(LIST), 403, 'forbidden');
    await refused(await api.send(LIST, { headers: { [SECRETS_TOKEN_HEADER]: SESSION } }), 403, 'forbidden');
    await refused(await api.send(KEYS), 403, 'forbidden');
    await refused(await api.send(UNLOCK, { headers: { [SECRETS_TOKEN_HEADER]: null } }), 403, 'forbidden');
    await chmod(resident.config.tokenFile, 0o640);
    await refused(await api.send(LIST), 403, 'forbidden');
    assert.deepEqual(resident.requests, [
      { op: 'hub', session: null, request: LIST }, { op: 'hub', session: SESSION, request: LIST },
      { ...KEYS, session: TOKEN }, UNLOCK, { op: 'hub', session: TOKEN, request: LIST },
    ]);
    assert.equal(resident.connections(), resident.requests.length);
  } finally { await api.http.close(); await resident.close(); }
});

test('vault replies cannot add fields, expose key material in diagnostics or substitute another operation', async () => {
  const resident = await fixture();
  const api = handler({ socket: resident.config.socket, uid: resident.config.uid });
  try {
    await refused(await api.send(ACTIVATE), 503, 'unavailable');
    const cases = [
      [STATUS, { mode: 'legacy', locked: false, ids: [ACTIVATE.id] }], [STATUS, { mode: 'passkey', locked: 1 }],
      [UNLOCK, { session: SESSION, key: ACTIVATE.key }], [UNLOCK, { session: SESSION.toUpperCase() }],
      [UNLOCK, { session: ACTIVATE.key }],
      [KEYS, { session: SESSION }], [KEYS, { ids: [ACTIVATE.id, ACTIVATE.id] }], [KEYS, { ids: [] }],
      [KEYS, { ids: Array.from({ length: 9 }, (_, i) => String(i + 1).repeat(64)) }],
      [{ op: 'vault_lock' }, { done: false }], [{ op: 'vault_logout' }, { name: METADATA.name }],
    ];
    for (const [body, data] of cases) {
      resident.respondWith(() => JSON.stringify({ ok: true, data }) + '\n');
      await refused(await api.send(body), 503, 'unavailable');
    }
    resident.respondWith(() => JSON.stringify({ ok: false, error: 'forbidden', message: ACTIVATE.key }) + '\n');
    await refused(await api.send(UNLOCK), 503, 'unavailable');
    assert.equal(resident.connections(), cases.length + 1);
  } finally { await api.http.close(); await resident.close(); }
});

test('activation requires a private token file and all operations require a protected socket', async () => {
  const resident = await fixture();
  const config = { ...resident.config };
  const api = handler(config);
  try {
    await chmod(config.tokenFile, 0o640);
    await refused(await api.send(ACTIVATE), 503, 'unavailable');
    await chmod(config.tokenFile, 0o600);
    await writeFile(config.tokenFile, TOKEN + '\n\n');
    await refused(await api.send(ACTIVATE), 503, 'unavailable');
    await writeFile(config.tokenFile, TOKEN + '\n');
    const symlinkPath = join(resident.directory, 'link');
    await symlink(config.tokenFile, symlinkPath);
    config.tokenFile = symlinkPath;
    await refused(await api.send(ACTIVATE), 503, 'unavailable');
    config.tokenFile = resident.config.tokenFile;
    const wrongUid = config.uid + 1;
    config.uid = wrongUid;
    await refused(await api.send(UNLOCK), 503, 'unavailable');
    config.uid = resident.config.uid;
    await chmod(config.socket, 0o666);
    await refused(await api.send(STATUS), 503, 'unavailable');
    await refused(await api.send(), 503, 'unavailable');
    assert.equal(resident.connections(), 0);
  } finally { await api.http.close(); await resident.close(); }
});

test('malformed, overlong and unknown producer frames cannot disclose data or trigger a retry', async () => {
  const resident = await fixture();
  const api = handler(resident.config);
  try {
    const badReplies = [
      { ok: true, data: [{ ...LEGACY_METADATA, value: SECRET }] },
      { ok: true, data: [{ ...LEGACY_METADATA, mode: 'trusted' }] },
      { ok: true, data: [{ at: 1, uid: 2, op: 'list', name: null, ok: true }] },
      { ok: false, error: SECRET }, { ok: false, error: 'unauthorized' },
      { ok: false, error: 'conflict', diagnostic: SECRET },
    ].map(reply => JSON.stringify(reply) + '\n');
    for (const reply of [
      ...badReplies, '{"ok":true,"data":[]}', '{"ok":true,"data":[]}\n{}\n',
      Buffer.from([0xff, 10]), ' '.repeat(SECRETS_FRAME_LIMIT) + '\n',
    ]) {
      resident.respondWith(() => reply);
      await refused(await api.send(), 503, 'unavailable');
    }
    resident.respondWith(() => '{"ok":false,"error":"conflict"}\n');
    await refused(await api.send({ op: 'revoke', name: METADATA.name, revision: 1 }), 409, 'conflict');
    resident.respondWith(() => '{"ok":true,"data":{"name":"DIFFERENT"}}\n');
    await refused(await api.send({ op: 'rotate', name: METADATA.name, revision: 1, value: SECRET }), 503, 'unavailable');
    assert.equal(resident.requests.length, badReplies.length + 6);
    assert.equal(resident.connections(), resident.requests.length);
  } finally { await api.http.close(); await resident.close(); }
});

test('a producer with allowed domains keeps the new fields and receives the domain operation once', async () => {
  const resident = await fixture();
  const api = handler(resident.config);
  const row = { ...METADATA, mode: 'trusted', revision: 4, url: null, method: null, domains: ['api.example.test', '*.example.test'], body: true };
  const audit = [
    { at: 3, uid: 7, op: 'use', name: METADATA.name, ok: false, domain: 'other.example.test', reason: 'domain_not_allowed', count: 12 },
    { at: 2, uid: 7, op: 'domains', name: METADATA.name, ok: true },
    { at: 1, uid: 7, op: 'env', name: null, ok: false },
    { at: 0, uid: 7, op: 'run', name: null, ok: false, reason: 'not_found', count: 1 },
    { at: 0, uid: 7, op: 'later_operation', name: null, ok: true },
  ];
  const domains = { op: 'domains', name: METADATA.name, revision: 4, domains: ['api.example.test', '*.example.test'], body: false };
  const put = { op: 'put', ...METADATA, value: SECRET };
  const ops = [LIST, { op: 'audit' }, domains, put, { ...put, domains: ['api.example.test'] }, { ...put, body: true }];
  resident.respondWith(({ request }) => {
    const { op, name } = request as { op: string; name?: string };
    return JSON.stringify({ ok: true, data: op === 'list' ? [row] : op === 'audit' ? audit : { name } }) + '\n';
  });
  const log = console.error;
  console.error = () => {};
  try {
    for (const request of ops) {
      const response = await api.send(request);
      assert.equal(response.status, 200);
      const result = await response.json();
      assert.deepEqual(API_RESPONSES.secrets(result), result);
      if (request === LIST) assert.deepEqual(result.data, [row]);
      else if (request.op === 'audit') assert.deepEqual(result.data, audit);
    }
    // Create forwards destination fields only when the request carries them.
    assert.deepEqual(resident.requests, ops.map(request => ({
      op: 'hub', session: null, request: request.op === 'put' ? { ...request, mode: 'trusted' } : request,
    })));
    resident.respondWith(() => '{"ok":true,"data":{"name":"DIFFERENT"}}\n');
    await refused(await api.send(domains), 503, 'unavailable');
    assert.equal(resident.connections(), ops.length + 1);
  } finally { console.error = log; await api.http.close(); await resident.close(); }
});

test('domain requests and replies outside the contract are refused', async () => {
  const resident = await fixture();
  const api = handler(resident.config);
  const domains = { op: 'domains', name: METADATA.name, revision: 1, domains: ['a.example'], body: false };
  try {
    for (const body of [
      { ...domains, uids: [] }, { ...domains, body: undefined }, { ...domains, domains: undefined },
      { ...domains, body: null }, { ...domains, domains: ['A.example'] }, { ...domains, domains: ['*.com'] }, { ...domains, domains: ['a.*.example.com'] },
      { ...domains, domains: ['https://a.example'] }, { ...domains, domains: ['127.0.0.1'] },
      { ...domains, domains: ['a.example', 'a.example'] },
      { ...domains, domains: Array.from({ length: 33 }, (_, i) => `h${i}.example`) },
      { op: 'put', ...METADATA, value: SECRET, domains: ['localhost'] },
      { op: 'grant', name: METADATA.name, revision: 1, uids: [], domains: [] },
    ]) await refused(await api.send(body), 400, 'invalid_request');
    assert.equal(resident.connections(), 0);
    const row = { ...METADATA, mode: 'trusted', revision: 1 };
    const record = { at: 1, uid: 2, op: 'use', name: null, ok: true };
    const replies: [object, unknown][] = [
      [LIST, [{ ...row, domains: [] }]], [LIST, [{ ...row, body: false }]],
      [LIST, [{ ...row, domains: ['A.example'], body: false }]], [LIST, [{ ...row, domains: [], body: false, value: SECRET }]],
      [{ op: 'audit' }, [{ ...record, value: SECRET }]], [{ op: 'audit' }, [{ ...record, reason: 'free text ' + SECRET }]],
      [{ op: 'audit' }, [{ ...record, domain: 'a.example/path' }]], [{ op: 'audit' }, [{ ...record, domain: '*.example.com' }]], [{ op: 'audit' }, [{ ...record, count: -1 }]],
    ];
    for (const [body, data] of replies) {
      resident.respondWith(() => JSON.stringify({ ok: true, data }) + '\n');
      await refused(await api.send(body), 503, 'unavailable');
    }
    assert.equal(resident.connections(), replies.length);
  } finally { await api.http.close(); await resident.close(); }
});
