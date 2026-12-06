/** Exercises the full HTTP-to-Docker mutation boundary with an isolated fake Unix socket. */
import assert from 'node:assert/strict';
import { mkdtemp, rm } from 'node:fs/promises';
import { createServer, type ServerResponse } from 'node:http';
import { join } from 'node:path';
import test from 'node:test';
import { createHttp } from '../src/http.ts';

const id = 'a'.repeat(64);
const sibling = 'b'.repeat(64);
const image = 'c'.repeat(64);
const imageId = 'sha256:' + image;
const labels = { 'com.docker.compose.project': 'demo' };
const origin = 'http://127.0.0.1:8080';
const route = '/api/v1/system/docker';
const activeHeaders = { origin, 'x-agent-hub-docker': '1', 'content-type': 'application/json', 'sec-fetch-site': 'same-origin' };

/** Creates a live fake row with customizable state and dependencies. */
function container(Id: string, State: string, dependent = false) {
  return { Id, Names: [Id === id ? '/web' : '/worker'], State, Labels: labels,
    ImageID: dependent ? imageId : '', Mounts: dependent ? [{ Type: 'volume', Name: 'data' }] : [] };
}

/** Runs a scenario with mutable engine fixtures and deterministic write interception. */
async function withDocker(run: (fixture: ReturnType<typeof setup>) => Promise<void>) {
  const directory = await mkdtemp(join(process.env.TMPDIR!, 'act-'));
  const socket = join(directory, 's');
  const fixture = setup(socket);
  try {
    await new Promise<void>((resolve, reject) => fixture.server.once('error', reject).listen(socket, resolve));
    await run(fixture);
  } finally {
    await fixture.http.close();
    await new Promise<void>(resolve => fixture.server.close(() => resolve()));
    await rm(directory, { recursive: true, force: true });
  }
}

/** Maps fixed inventory reads and records each outgoing write verbatim. */
function setup(socket: string) {
  const calls: string[] = [];
  const writes: string[] = [];
  const engine = { containers: [container(id, 'exited')], tags: ['repo/web:latest'], status: 204,
    onWrite: (_response: ServerResponse): boolean => false,
    onRead: (_path: string, _response: ServerResponse): boolean => false };
  const server = createServer((request, response) => {
    const call = request.method + ' ' + request.url;
    calls.push(call);
    if (request.method !== 'GET') {
      writes.push(call);
      if (engine.onWrite(response)) return;
      response.statusCode = request.url === '/build/prune' && engine.status === 204 ? 200 : engine.status;
      response.end(response.statusCode === 200 ? JSON.stringify({ SpaceReclaimed: 15 }) : undefined);
      return;
    }
    if (engine.onRead(request.url ?? '', response)) return;
    const fixtures = new Map<string, unknown>([
      ['/containers/json?all=1', engine.containers],
      ['/images/json', [{ Id: imageId, RepoTags: engine.tags }]],
      ['/volumes/data', { Name: 'data' }],
      ['/volumes', { Volumes: [{ Name: 'data' }] }],
      ['/system/df?verbose=true', { LayersSize: 12 }],
    ]);
    response.statusCode = fixtures.has(request.url ?? '') ? 200 : 404;
    response.end(JSON.stringify(fixtures.get(request.url ?? '') ?? {}));
  });
  const http = createHttp({
    async read() { throw new Error('Unexpected observer read'); },
    async close() {},
  }, { localHost: '127.0.0.1:8080', release: 'test', webRoot: '.', dockerSocket: socket });

  /** Sends an action with overridable Fetch Metadata and authority proof. */
  function act(body: unknown, headers: HeadersInit = activeHeaders) {
    const outgoing = new Headers(headers);
    outgoing.set('host', '127.0.0.1:8080');
    return http.fetch(new Request(origin + route + '/action', { headers: outgoing, method: 'POST', body: JSON.stringify(body) }));
  }

  /** Fetches the inventory through the same HTTP handler and cache owner. */
  function inventory() {
    return http.fetch(new Request(origin + route, { headers: { host: '127.0.0.1:8080' } }));
  }

  return { server, http, engine, calls, writes, act, inventory };
}

/** Checks a complete successful result. */
async function done(response: Response, target: string, reclaimed_bytes?: number) {
  assert.equal(response.status, 200);
  assert.deepEqual(await response.json(), { ok: true, results: [{ target, outcome: 'done' }],
    ...(reclaimed_bytes === undefined ? {} : { reclaimed_bytes }) });
}

/** Checks that conflicts use the public shape without raw Docker diagnostics. */
async function refused(response: Response, error: string, detail = {}) {
  assert.equal(response.status, 409);
  assert.deepEqual(await response.json(), { ok: false, error, detail });
}

test('Docker sends only allowed mutations with exact flags and verified identities', () => withDocker(async ({ act, engine, writes }) => {
  await done(await act({ kind: 'container', op: 'start', id }), id);
  engine.containers = [container(id, 'paused')];
  await done(await act({ kind: 'container', op: 'stop', id }), id);
  await done(await act({ kind: 'container', op: 'restart', id }), id);
  engine.containers = [container(id, 'exited')];
  await done(await act({ kind: 'container', op: 'remove', id }), id);
  await done(await act({ kind: 'image', op: 'remove', id: image }), image);
  engine.tags.push('repo/web:other');
  await done(await act({ kind: 'image', op: 'remove', id: image, tag: 'repo/web:other' }), image);
  await done(await act({ kind: 'volume', op: 'remove', id: 'data' }), 'data');
  await done(await act({ kind: 'build_cache', op: 'prune', id: '*' }), '*', 15);
  assert.deepEqual(writes, [
    'POST /containers/' + id + '/start',
    'POST /containers/' + id + '/stop?t=10',
    'POST /containers/' + id + '/restart?t=10',
    'DELETE /containers/' + id + '?v=false&force=false',
    'DELETE /images/' + encodeURIComponent(imageId) + '?force=false&noprune=false',
    'DELETE /images/' + encodeURIComponent('repo/web:other') + '?force=false&noprune=false',
    'DELETE /volumes/data?force=false',
    'POST /build/prune',
  ]);
}));

test('Docker project operations are sequential and return per-container outcomes', () => withDocker(async ({ act, engine, writes }) => {
  for (const [op, state] of [['start', 'exited'], ['stop', 'running'], ['restart', 'created']]) {
    engine.containers = [container(id, state), container(sibling, state)];
    const response = await act({ kind: 'project', op, id: 'demo' });
    assert.equal(response.status, 200);
    assert.deepEqual(await response.json(), { ok: true, results: [id, sibling].map(target => ({ target, outcome: 'done' })) });
    assert.deepEqual(writes.splice(0), [id, sibling].map(target =>
      'POST /containers/' + target + '/' + op + (op === 'start' ? '' : '?t=10')));
  }
  engine.containers = [container(id, 'exited'), container(sibling, 'running')];
  assert.deepEqual(await (await act({ kind: 'project', op: 'stop', id: 'demo' })).json(), {
    ok: true, results: [{ target: id, outcome: 'state_changed' }, { target: sibling, outcome: 'done' }],
  });
  assert.equal(writes.length, 1);
}));

test('Docker rejects changed live state, stopped dependents, ambiguous tags and engine refusals', () => withDocker(async ({ act, engine, writes }) => {
  engine.containers = [container(id, 'exited', true)];
  await refused(await act({ kind: 'image', op: 'remove', id: image }), 'in_use', { containers: ['web'] });
  await refused(await act({ kind: 'volume', op: 'remove', id: 'data' }), 'in_use', { containers: ['web'] });
  await refused(await act({ kind: 'container', op: 'stop', id }), 'state_changed');
  await refused(await act({ kind: 'container', op: 'remove', id: id.slice(0, 12) }), 'not_found');
  await refused(await act({ kind: 'project', op: 'stop', id: 'other' }), 'not_found');
  engine.containers = [container(id, 'running')];
  await refused(await act({ kind: 'container', op: 'remove', id }), 'state_changed');
  engine.tags.push('registry:5000/repo/web:other');
  await refused(await act({ kind: 'image', op: 'remove', id: image }), 'multiple_tags', { tags: engine.tags });
  await refused(await act({ kind: 'image', op: 'remove', id: image, tag: 'unknown:latest' }), 'state_changed', { tags: engine.tags });
  assert.deepEqual(writes, []);
  engine.status = 409;
  await refused(await act({ kind: 'container', op: 'stop', id }), 'engine_conflict');
  engine.status = 404;
  await refused(await act({ kind: 'container', op: 'stop', id }), 'not_found');
  assert.deepEqual(writes, Array(2).fill('POST /containers/' + id + '/stop?t=10'));
}));

test('Docker mutation guard and validation block socket access', () => withDocker(async ({ act, calls }) => {
  const valid = { kind: 'container', op: 'start', id };
  for (const omitted of ['x-agent-hub-docker', 'origin']) {
    const headers = new Headers(activeHeaders);
    headers.delete(omitted);
    const response = await act(valid, headers);
    assert.equal(response.status, 403);
    assert.equal((await response.json()).error.code, 'forbidden');
  }
  for (const wrongHeaders of [{ origin: 'https://other.invalid' }, { 'sec-fetch-site': 'cross-site' }, { 'x-agent-hub-docker': '2' }]) {
    const response = await act(valid, { ...activeHeaders, ...wrongHeaders } as HeadersInit);
    assert.equal(response.status, 403);
  }
  for (const body of [null, { ...valid, force: true }, { ...valid, id: '../web' }, { ...valid, op: 'kill' },
    { kind: 'project', op: 'restart', id: '' }, { kind: 'volume', op: 'remove', id: 'a/b' },
    { kind: 'build_cache', op: 'prune', id: 'all' }, { kind: 'image', op: 'remove', id: imageId }]) {
    const response = await act(body);
    assert.equal(response.status, 400);
    assert.equal((await response.json()).error.code, 'invalid_request');
  }
  for (const headers of [{ ...activeHeaders, 'content-type': 'text/plain' }, { ...activeHeaders, 'content-length': '1025' }]) {
    const response = await act(valid, headers);
    assert.equal(response.status, 400);
    assert.equal((await response.json()).error.code, 'invalid_request');
  }
  assert.deepEqual(calls, []);
}));

test('Docker locks concurrent targets and invalidates inventory after a completed action', () => withDocker(async ({ act, engine, inventory, writes }) => {
  assert.equal((await (await inventory()).json()).totals.containers_stopped, 1);
  let entered!: (value: ServerResponse) => void;
  const waiting = new Promise<ServerResponse>(resolve => { entered = resolve; });
  engine.onWrite = response => { entered(response); return true; };
  const action = { kind: 'container', op: 'start', id };
  const first = act(action);
  const response = await waiting;
  try {
    await refused(await act(action), 'busy');
    const project = await act({ kind: 'project', op: 'start', id: 'demo' });
    assert.deepEqual(await project.json(), { ok: true, results: [{ target: id, outcome: 'busy' }] });
    engine.containers = [container(id, 'running')];
  } finally {
    response.writeHead(204).end();
    await done(await first, id);
  }
  assert.deepEqual(writes, ['POST /containers/' + id + '/start']);
  assert.equal((await (await inventory()).json()).totals.containers_running, 1);
}));

test('Docker cannot recache an inventory refresh that started before the action', () => withDocker(async ({ act, engine, inventory, calls }) => {
  let entered!: (value: ServerResponse) => void;
  const waiting = new Promise<ServerResponse>(resolve => { entered = resolve; });
  engine.onRead = (path, response) => {
    if (path !== '/system/df?verbose=true') return false;
    entered(response);
    return true;
  };
  const stale = inventory();
  const response = await waiting;
  engine.onRead = () => false;
  try {
    await done(await act({ kind: 'container', op: 'start', id }), id);
    engine.containers = [container(id, 'running')];
    assert.equal((await (await inventory()).json()).totals.containers_running, 1);
  } finally {
    response.end(JSON.stringify({ LayersSize: 12 }));
    await stale;
  }
  const reads = calls.filter(value => value === 'GET /system/df?verbose=true').length;
  assert.equal(reads, 2);
  assert.equal((await (await inventory()).json()).totals.containers_running, 1);
  assert.equal(calls.filter(value => value === 'GET /system/df?verbose=true').length, reads);
}));
