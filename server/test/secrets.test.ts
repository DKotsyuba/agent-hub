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
import { secretsConfig } from '../src/secrets.ts';

const TOKEN = 'a'.repeat(64);
const ORIGIN = 'https://hub.example.test';
const METADATA = {
  name: 'TEST_KEY', description: 'Fixture metadata', project: 'demo-1',
  mode: 'protected', method: 'POST', url: 'https://service.example.test/path?a=1',
  uids: [1234], expires_at: null,
};
const SECRET = 'synthetic secret value';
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
  let respond = (request: Record<string, unknown>): string | Buffer => JSON.stringify({
    ok: true, data: request.op === 'list' ? [{ ...METADATA, revision: 1 }] : { name: METADATA.name },
  }) + '\n';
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
function handler(secrets?: Awaited<ReturnType<typeof fixture>>['config']) {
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

/** Checks a fixed uncached JSON error without relying on upstream messages. */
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
      await refused(await api.send(LIST, { headers }), 403, 'forbidden');
    }
    await refused(await api.send(LIST, { transport: 'loopback' }), 403, 'forbidden');
    for (const token of [null, 'bad', TOKEN.toUpperCase(), 'b'.repeat(64), TOKEN + ', ' + TOKEN]) {
      await refused(await api.send(LIST, { headers: { [SECRETS_TOKEN_HEADER]: token } }), 401, 'unauthorized');
    }
    await refused(await api.send(LIST, { headers: { 'content-type': 'text/plain' } }), 400, 'invalid_request');
    await refused(await api.send(LIST, { query: '?name=TEST_KEY' }), 400, 'invalid_request');
    const put = { op: 'put', ...METADATA, value: SECRET };
    for (const body of [
      '{', null, [], { ...LIST, unexpected: true }, { op: 'env', name: METADATA.name },
      { op: 'request', name: METADATA.name, body: null }, { ...put, revision: 0 },
      { ...put, url: 'https://user:test@service.example.test/' }, { ...put, url: 'http://service.example.test/' },
      { ...put, mode: 'trusted' }, { ...put, project: 'a/b' },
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

test('the live listener accepts bounded owner operations, including values larger than the other Hub routes allow', async () => {
  const resident = await fixture();
  const api = handler(resident.config);
  const socket = join(resident.directory, 'h');
  const listener = await listen(api.http, { unix: socket });
  const audit = [{ at: 1_800_000_000, uid: 1234, op: 'grant', name: METADATA.name, ok: true }];
  const ops = [
    LIST, { op: 'audit' },
    { op: 'put', ...METADATA, value: '界'.repeat(2730) },
    { op: 'rotate', name: METADATA.name, revision: 1, value: SECRET },
    { op: 'grant', name: METADATA.name, revision: 2, uids: [] },
    { op: 'revoke', name: METADATA.name, revision: 3 },
  ];
  resident.respondWith(request => JSON.stringify({ ok: true,
    data: request.op === 'list' ? [{ ...METADATA, revision: 1 }] : request.op === 'audit' ? audit : { name: METADATA.name },
  }) + '\n');
  const log = console.error;
  const lines: string[] = [];
  console.error = (line: string) => { lines.push(line); };
  try {
    for (const request of ops) {
      const init = { unix: socket, method: 'POST', headers: { origin: ORIGIN, 'sec-fetch-site': 'same-origin',
        'content-type': 'application/json', [SECRETS_TOKEN_HEADER]: TOKEN }, body: JSON.stringify(request) };
      const response = await fetch('http://localhost' + SECRETS_PATH, init);
      assert.equal(response.status, 200);
      assert.equal(response.headers.get('cache-control'), 'no-store');
      const result = await response.json();
      assert.deepEqual(API_RESPONSES.secrets(result), result);
      assert.deepEqual(result, { ok: true,
        data: request.op === 'list' ? [{ ...METADATA, revision: 1 }] : request.op === 'audit' ? audit : { name: METADATA.name },
      });
    }
    assert.deepEqual(resident.requests, ops);
    assert.equal(resident.connections(), ops.length);
    assert.deepEqual(lines.map(line => JSON.parse(line)), ops.slice(2).map(({ op }) => ({ event: 'secrets_management', op, outcome: 'ok' })));
  } finally { console.error = log; await listener.stop(); await resident.close(); }
});

test('private token file and socket checks fail before any producer connection', async () => {
  const resident = await fixture();
  const config = { ...resident.config };
  const api = handler(config);
  try {
    await chmod(config.tokenFile, 0o640);
    await refused(await api.send(), 503, 'unavailable');
    await chmod(config.tokenFile, 0o600);
    await writeFile(config.tokenFile, TOKEN + '\n\n');
    await refused(await api.send(), 503, 'unavailable');
    await writeFile(config.tokenFile, TOKEN + '\n');
    const symlinkPath = join(resident.directory, 'link');
    await symlink(config.tokenFile, symlinkPath);
    config.tokenFile = symlinkPath;
    await refused(await api.send(), 503, 'unavailable');
    config.tokenFile = resident.config.tokenFile;
    const wrongUid = config.uid + 1;
    config.uid = wrongUid;
    await refused(await api.send(), 503, 'unavailable');
    config.uid = resident.config.uid;
    await chmod(config.socket, 0o666);
    await refused(await api.send(), 503, 'unavailable');
    assert.equal(resident.connections(), 0);
  } finally { await api.http.close(); await resident.close(); }
});

test('malformed, overlong and unknown producer frames cannot disclose data or trigger a retry', async () => {
  const resident = await fixture();
  const api = handler(resident.config);
  try {
    const badReplies = [
      { ok: true, data: [{ ...METADATA, revision: 1, value: SECRET }] },
      { ok: true, data: [{ ...METADATA, revision: 1, mode: 'trusted' }] },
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
