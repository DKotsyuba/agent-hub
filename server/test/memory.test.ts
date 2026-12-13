/** Agent Memory reads: status and search projection, older residents, refusals and the HTTP routes, against a fake resident socket. */
import assert from 'node:assert/strict';
import test from 'node:test';
import { createServer, type Server } from 'node:net';
import { chmod, mkdtemp, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { API_RESPONSES, parseApiRequest } from '@agent-hub/domain';
import { createHttp } from '../src/http.ts';
import { createMemoryService, parseMemorySearch, parseMemoryStatus, parseMemoryVacuum, resolveMemoryConfig } from '../src/memory.ts';
import type { NativeResponse, ObservationClient } from '../src/observer.ts';

/** A read-only observer that memory routes must never touch. */
const observer: ObservationClient = {
  async read(resource): Promise<NativeResponse> { throw new Error('observer must not be used: ' + resource); },
  async close() {},
};

const report = {
  built_at_unix: 1_796_856_680, mode: 'incremental', seconds: 18.5, chunks: 1200, files: 90, history_commits_read: 12, archived_reports: 3,
  database_bytes: 5_000_000, sources: { code: 1000, doc: 100, report: 60, commit: 40 },
  embedding_provider: { model: 'canary-embed', host: 'embed.canary.test', dimensions: 1536, base_url: 'https://embed.canary.test/v1' },
  embedded_chunks: 1200, reused_vectors: 1100, embedding_tokens: 5000, estimated_embedding_usd: 0.0001,
  revisions: { 'canary-api': ['a'.repeat(40), 'b'.repeat(40)], 'canary-web': ['c'.repeat(40)] },
  bases: { 'canary-api': 'origin/main' },
  warnings: ['canary-web: skipped worktree /w/old'],
  pool_health: { reachable: true, pools_seen: 5, pools_in_scope: 2, pools_linked: 1, run_attestations: 4 },
};

/** A 0.7.5 status page: header lines, the Progress line, the fetch board and the pretty report. */
function page(service: string, progress: object | null, fetch: string[] = [], body: object | null = report, name = 'canary-main'): string {
  return [`Workspace ${name}`, `Service ${service}`, ...(progress ? ['Progress ' + JSON.stringify(progress)] : []), ...fetch,
    ...(body ? JSON.stringify(body, null, 2).split('\n') : ['No completed build yet.'])].join('\n') + '\n';
}

const fetchBoard = ['Fetch every 300s', '  canary-api origin/main: updated 2m ago', '  canary-web origin/main: failed 4m ago: fetch origin/main: exit status: 128: https://user:secret@git.canary.test/x denied'];

test('a ready page projects state, build, members, fetch, pool health, embeddings and warnings', () => {
  const ws = parseMemoryStatus(page('full refresh, 1200 chunks', { v: 1, running: false, phase: 'idle', percent: 0, settled: 2, failed: false, last: 'full refresh, 1200 chunks' }, fetchBoard));
  assert.equal(ws.name, 'canary-main');
  assert.equal(ws.state, 'ready');
  assert.equal(ws.structured, true);
  assert.equal(ws.lastResult, 'full refresh, 1200 chunks');
  assert.equal(ws.build?.builtAtMs, 1_796_856_680_000);
  assert.deepEqual(ws.build?.sources[0], { kind: 'code', count: 1000 });
  assert.equal(ws.build?.indexBytes, 5_000_000);
  assert.deepEqual(ws.members.map(member => [member.name, member.base, member.revisions.length, member.fetch?.outcome]),
    [['canary-api', 'origin/main', 2, 'updated'], ['canary-web', 'origin/main', 1, 'failed']]);
  assert.equal(ws.members[1].fetch?.ageSeconds, 240);
  assert.equal(ws.members[0].fetch?.ageSeconds, 120);
  assert.doesNotMatch(ws.members[1].fetch?.error ?? '', /secret|user:/);
  assert.deepEqual(ws.fetch, { seconds: 300, disabled: false });
  assert.deepEqual(ws.pool, { reachable: true, poolsSeen: 5, poolsInScope: 2, poolsLinked: 1, runAttestations: 4 });
  assert.equal(ws.embedding?.model, 'canary-embed');
  assert.equal(ws.embedding?.estimatedUsd, 0.0001);
  assert.deepEqual(ws.warnings, ['canary-web: skipped worktree /w/old']);
});

test('a running build reports phase, percent and counters from the Progress line', () => {
  const ws = parseMemoryStatus(page('building: indexing, 74 s elapsed; last result: awaiting source check', {
    v: 1, running: true, phase: 'embed', percent: 63, elapsed_ms: 130_000, files_done: 10, files_total: 20, chunks: 500,
    inputs_done: 4, inputs_total: 9, eta_ms: 75_000, last: 'awaiting source check', future_field: [1] }));
  assert.equal(ws.state, 'building');
  assert.deepEqual(ws.progress, { phase: 'embed', percent: 63, elapsedMs: 130_000, filesDone: 10, filesTotal: 20, chunks: 500, inputsDone: 4, inputsTotal: 9, etaMs: 75_000 });
  assert.equal(ws.lastResult, 'awaiting source check');
});

test('an older resident without the Progress line still projects its legacy status', () => {
  const real = page('building: indexing, 23 s elapsed, 97970 chunks; last result: incremental refresh, 97970 chunks', null, [],
    { ...report, bases: undefined, pool_health: undefined, files: undefined });
  const ws = parseMemoryStatus(real);
  assert.equal(ws.state, 'building');
  assert.equal(ws.structured, false);
  assert.deepEqual(ws.progress, { phase: 'indexing', percent: null, elapsedMs: 23_000, filesDone: null, filesTotal: null, chunks: 97_970, inputsDone: null, inputsTotal: null, etaMs: null });
  assert.equal(ws.lastResult, 'incremental refresh, 97970 chunks');
  assert.equal(ws.build?.files, null);
  assert.equal(ws.pool, null);
  assert.deepEqual(ws.members.map(member => member.base), [null, null]);
  assert.equal(ws.fetch, null);
});

test('failed and unbuilt states', () => {
  const failed = parseMemoryStatus(page('refresh failed, previous committed index retained: boom', null));
  assert.equal(failed.state, 'failed');
  assert.equal(failed.failure, 'refresh failed, previous committed index retained: boom');
  assert.ok(failed.build);
  const structuredFailure = parseMemoryStatus(page('x', { running: false, failed: true, last: 'first build failed, retrying at the next source check: nope' }, [], null));
  assert.equal(structuredFailure.state, 'failed');
  assert.equal(structuredFailure.build, null);
  const unbuilt = parseMemoryStatus(page('awaiting source check', { running: false, failed: false, last: 'awaiting source check' }, [], null));
  assert.equal(unbuilt.state, 'unbuilt');
  assert.deepEqual([unbuilt.build, unbuilt.members, unbuilt.embedding], [null, [], null]);
  assert.throws(() => parseMemoryStatus('hello'), TypeError);
});

test('a disabled fetch and a lexical-only index', () => {
  const ws = parseMemoryStatus(page('full refresh', null, ['Fetch disabled (fetch_seconds = 0)'], { ...report, embedding_provider: undefined, embedded_chunks: 0 }));
  assert.deepEqual(ws.fetch, { seconds: null, disabled: true });
  assert.equal(ws.embedding?.model, null);
  assert.equal(ws.embedding?.embeddedChunks, 0);
});

test('search results keep rank, role, pinned reference and the first lines', () => {
  const text = [
    '1. [production] canary-api/src/ledger.rs:120-148@origin/main (current)',
    '   120  pub fn settle(entry: &Entry) -> Result<Receipt> {',
    '   121      ensure!(entry.balance >= 0);',
    '      …',
    '   130  }',
    '   131  // fifth',
    '   132  // sixth',
    '2. [doc] canary-docs/docs/ledger.md@origin/release [facet 1]',
    '     # Ledger',
    'chain: ⟨a⟩ → ⟨b⟩',
    'Already shown: 1.',
  ].join('\n');
  const found = parseMemorySearch('canary-main', 'ledger', text, true);
  assert.equal(found.hits.length, 2);
  assert.deepEqual(found.hits[0], { rank: 1, role: 'production', reference: 'canary-api/src/ledger.rs:120-148@origin/main', current: true, lines: [
    { line: 120, text: 'pub fn settle(entry: &Entry) -> Result<Receipt> {' }, { line: 121, text: '    ensure!(entry.balance >= 0);' }, { line: 130, text: '}' }, { line: 131, text: '// fifth' }] });
  assert.deepEqual(found.hits[1].lines, [{ line: null, text: '# Ledger' }]);
  assert.equal(found.more, true);
  assert.deepEqual(parseMemorySearch('w', 'q', 'No results.\n', false).hits, []);
});

/** A fake resident socket owned by the current user; `behavior` answers each request object or returns `close`. */
async function fakeResident(behavior: (request: Record<string, any>) => unknown) {
  const directory = await mkdtemp(join(tmpdir(), 'hub-memory-'));
  await chmod(directory, 0o750);
  const path = join(directory, 'memory.sock');
  const requests: Record<string, any>[] = [];
  const server: Server = createServer(socket => {
    let buffer = '';
    socket.on('error', () => {});
    socket.on('data', chunk => {
      buffer += chunk.toString();
      const end = buffer.indexOf('\n');
      if (end < 0) return;
      const request = JSON.parse(buffer.slice(0, end));
      requests.push(request);
      const reply = behavior(request);
      if (reply === 'close') socket.destroy(); else socket.end(JSON.stringify(reply) + '\n');
    });
  });
  await new Promise<void>(resolve => server.listen(path, resolve));
  await chmod(path, 0o660);
  return { path, directory, requests, async close() { server.close(); await rm(directory, { recursive: true, force: true }); } };
}

/** A resident serving two workspaces: one ready with a continuation page, one still building, and refusing unknown names. */
const resident = (request: Record<string, any>) => {
  const name = request.selection?.workspace;
  if (request.method === 'search') return { version: 1, result: { text: '1. [production] canary-api/src/a.rs:1-3@origin/main\n   1  fn a() {}\n', cursor: null } };
  if (request.method !== 'status') return { version: 1, error: 'request_unavailable' };
  if (name === 'canary-main') {
    const text = page('full refresh', { v: 1, running: false, last: 'full refresh' }, fetchBoard, report, name);
    const cut = text.indexOf('"embedded_chunks"');
    return request.cursor ? { version: 1, result: { text: text.slice(cut), cursor: null } } : { version: 1, result: { text: text.slice(0, cut), cursor: 'next' } };
  }
  if (name === 'canary-lab') return { version: 1, result: { text: page('building: scan, 3 s elapsed', { running: true, phase: 'scan', percent: 4, elapsed_ms: 3000 }, [], null, name), cursor: null } };
  return { version: 1, error: 'invalid_workspace' };
};

test('document HTTP reads preserve the full original UTF-8 Markdown and reject incomplete or mismatched detail frames', async () => {
  const markdown = '<!-- исходник 🌍 -->\r\n' + '\n'.repeat(60 * 1024) + '\n**tail**  \n';
  let cursor: string | null = null;
  let archiveRevision = 1;
  const warning = { issue: 12, possible: false, target: 'dataset:v7', reason: 'Missing rows',
    trace: [{ source: 'note-201@2', kind: 'source', target: 'dataset:v7' }] };
  const archivedWarning = { ...warning, possible: true, trace: [{ ...warning.trace[0], source: 'note-201@1' }] };
  const item = { id: 'note-201', title: 'Release checklist', kind: 'plan', status: 'current',
    summary: 'Service checks', labels: ['release'], revision: 2, updated_at: 1000, dependency_warnings: [warning] };
  const fake = await fakeResident(request => {
    const data = request.method === 'document_list' ? { items: [item], total: 2, cursor: 'o2' }
      : request.method === 'document_get' ? { ...item, markdown, outline: [], backlinks: [], revisions: [] }
      : { id: item.id, revision: archiveRevision, title: item.title, markdown, dependency_warnings: [archivedWarning] };
    return { version: 1, result: { text: 'Documents', cursor, data } };
  });
  try {
    const memory = createMemoryService(async () => ({ socket: fake.path, uid: null, workspaces: [] }));
    const get = async (path: string) => {
      const { status, body } = await route(memory, '/api/v1/memory/documents' + path);
      assert.equal(status, 200);
      return body;
    };
    const list = API_RESPONSES.memoryDocuments(await get('?workspace=canary-main&label=release&kind=plan&status=current&after=o1'));
    assert.equal(list.data?.cursor, 'o2');
    assert.deepEqual(list.data?.items[0].dependency_warnings, [warning]);
    const current = API_RESPONSES.memoryDocument(await get('/note-201?workspace=canary-main'));
    assert.equal(current.data?.markdown, markdown);
    assert.deepEqual(current.data?.dependency_warnings, [warning]);
    const archive = API_RESPONSES.memoryDocumentRevision(await get('/note-201/revisions/1?workspace=canary-main'));
    assert.equal(archive.data?.markdown, markdown);
    assert.deepEqual(archive.data?.dependency_warnings, [archivedWarning]);
    assert.deepEqual(fake.requests.map(request => [request.method, request.arguments, request.cursor]), [
      ['document_list', { limit: 20, kind: 'plan', status: 'current', label: 'release' }, 'o1'],
      ['document_get', { id: 'note-201' }, undefined],
      ['document_revision', { id: 'note-201', revision: 1 }, undefined],
    ]);
    const currentPath = '/note-201?workspace=canary-main';
    const archivePath = '/note-201/revisions/1?workspace=canary-main';
    cursor = 'unexpected-continuation';
    const partial = API_RESPONSES.memoryDocument(await get(currentPath));
    const partialArchive = API_RESPONSES.memoryDocumentRevision(await get(archivePath));
    for (const result of [partial, partialArchive]) {
      assert.equal(result.data, null);
      assert.equal(result.observations[0].outcome, 'invalid');
    }
    cursor = null;
    archiveRevision = 2;
    const mismatched = API_RESPONSES.memoryDocumentRevision(await get(archivePath));
    assert.equal(mismatched.data, null);
    assert.equal(mismatched.observations[0].outcome, 'invalid');
  } finally { await fake.close(); }
});

test('the service reads each configured workspace, follows cursors and sends only status and search', async () => {
  const fake = await fakeResident(resident);
  try {
    const service = createMemoryService(async () => ({ socket: fake.path, uid: null, workspaces: ['canary-main', 'canary-lab', 'canary-missing'] }));
    const overview = await service.overview();
    assert.equal(overview.configured, true);
    assert.deepEqual(overview.workspaces.map(entry => [entry.name, entry.workspace?.state ?? null, entry.code]),
      [['canary-main', 'ready', null], ['canary-lab', 'building', null], ['canary-missing', null, 'invalid_workspace']]);
    assert.equal(overview.workspaces[0].workspace?.embedding?.model, 'canary-embed');
    const found = await service.search('canary-main', 'settle', 8);
    assert.equal(found.hits[0].reference, 'canary-api/src/a.rs:1-3@origin/main');
    assert.deepEqual(new Set(fake.requests.map(request => request.method)), new Set(['status', 'search']));
    assert.ok(fake.requests.every(request => request.version === 1));
    const search = fake.requests.find(request => request.method === 'search')!;
    assert.deepEqual(search.arguments, { query: 'settle', k: 8, graph: false });
  } finally { await fake.close(); }
});

test('a single-workspace resident needs no configured list', async () => {
  const fake = await fakeResident(() => ({ version: 1, result: { text: page('full refresh', null), cursor: null } }));
  try {
    const overview = await createMemoryService(async () => ({ socket: fake.path, uid: null, workspaces: [] })).overview();
    assert.equal(overview.configured, false);
    assert.deepEqual(overview.workspaces.map(entry => entry.name), ['canary-main']);
    assert.deepEqual(fake.requests[0].selection, {});
  } finally { await fake.close(); }
});

test('a several-project resident without a configured list reads as not configured, not as a failure', async () => {
  const fake = await fakeResident(() => ({ version: 1, error: 'missing_selection' }));
  try {
    const service = createMemoryService(async () => ({ socket: fake.path, uid: null, workspaces: [] }));
    assert.deepEqual(await service.overview(), { configured: false, workspaces: [] });
    const { body } = await route(service, '/api/v1/memory');
    assert.deepEqual([body.data.workspaces.length, body.observations[0].outcome], [0, 'missing']);
  } finally { await fake.close(); }
});

/** Calls a memory route through the real HTTP handler. */
async function route(service: ReturnType<typeof createMemoryService> | undefined, path: string) {
  const http = createHttp(observer, { localHost: '127.0.0.1:4173', release: '0.0.0', webRoot: '/nonexistent', memory: service });
  const response = await http.fetch(new Request('http://127.0.0.1:4173' + path, { headers: { host: '127.0.0.1:4173' } }));
  await http.close();
  return { status: response.status, body: await response.json() as any };
}

test('HTTP routes validate their projection and report an absent socket as an unavailable source, not an error', async () => {
  const fake = await fakeResident(resident);
  try {
    const service = createMemoryService(async () => ({ socket: fake.path, uid: null, workspaces: ['canary-main', 'canary-lab'] }));
    const ok = await route(service, '/api/v1/memory');
    assert.equal(ok.status, 200);
    assert.equal(API_RESPONSES.memory(ok.body).observations[0].outcome, 'ok');
    const search = await route(service, '/api/v1/memory/search?workspace=canary-main&q=settle%20entry');
    assert.equal(search.status, 200);
    assert.equal(API_RESPONSES.memorySearch(search.body).data?.hits.length, 1);
    for (const bad of ['/api/v1/memory/search', '/api/v1/memory/search?workspace=canary-main', '/api/v1/memory/search?workspace=../x&q=a', '/api/v1/memory/search?workspace=w&q=a&k=99', '/api/v1/memory?workspace=a']) {
      assert.equal((await route(service, bad)).status, 400, bad);
    }
  } finally { await fake.close(); }
  const missing = await route(createMemoryService(async () => ({ socket: '/nonexistent/memory.sock', uid: null, workspaces: [] })), '/api/v1/memory');
  assert.equal(missing.status, 200);
  assert.equal(missing.body.data, null);
  assert.equal(missing.body.observations[0].source, 'memory');
  assert.equal(missing.body.observations[0].outcome, 'unavailable');
  assert.equal((await route(undefined, '/api/v1/memory')).body.observations[0].outcome, 'unavailable');
});

test('an unknown protocol version is incompatible and an unreadable reply is invalid', async () => {
  for (const [reply, outcome] of [[{ version: 2, result: { text: '', cursor: null } }, 'incompatible'], [{ version: 1, result: { text: 'nonsense', cursor: null } }, 'invalid'], [{ version: 1, result: {} }, 'invalid']] as const) {
    const fake = await fakeResident(() => reply);
    try {
      const { body } = await route(createMemoryService(async () => ({ socket: fake.path, uid: null, workspaces: ['canary-main'] })), '/api/v1/memory');
      assert.equal(body.data, null);
      assert.equal(body.observations[0].outcome, outcome);
    } finally { await fake.close(); }
  }
});

test('a resident search refusal keeps its safe code', async () => {
  const fake = await fakeResident(() => ({ version: 1, error: 'index_building' }));
  try {
    const { body } = await route(createMemoryService(async () => ({ socket: fake.path, uid: null, workspaces: [] })), '/api/v1/memory/search?workspace=w&q=a');
    assert.equal(body.data, null);
    assert.deepEqual([body.observations[0].outcome, body.observations[0].issue.code], ['unavailable', 'index_building']);
  } finally { await fake.close(); }
});

test('configuration comes from the optional memory block of the connection file', async () => {
  const directory = await mkdtemp(join(tmpdir(), 'hub-memory-config-'));
  try {
    const write = async (value: unknown) => { const path = join(directory, 'connections.json'); await writeFile(path, JSON.stringify(value)); return { AGENT_HUB_CONFIG: path }; };
    assert.deepEqual(await resolveMemoryConfig(await write({}), 'linux'), { socket: '/run/agent-memory/memory.sock', uid: null, workspaces: [] });
    assert.equal(await resolveMemoryConfig(await write({}), 'darwin'), null);
    assert.deepEqual(await resolveMemoryConfig(await write({ memory: { socket: '/x/m.sock', server_uid: 1003, workspaces: ['a', 'b', 'a'] } }), 'linux'),
      { socket: '/x/m.sock', uid: 1003, workspaces: ['a', 'b'] });
    for (const memory of [{ socket: 'relative' }, { workspaces: ['../x'] }, { workspaces: 'a' }, { server_uid: -1 }, 7, null]) {
      assert.equal(await resolveMemoryConfig(await write({ memory }), 'linux'), null, JSON.stringify(memory));
    }
    assert.equal(await resolveMemoryConfig({ AGENT_HUB_CONFIG: 'relative.json' }, 'linux'), null);
  } finally { await rm(directory, { recursive: true, force: true }); }
});

/** The agreed wire block with every field filled, plus fields the Hub must never forward. */
const vacuumWire = {
  enabled: true, models: ['canary-model-a', 'canary-model-b'], window: '02:00-05:00', next_at_ms: 1_796_900_000_000,
  last_run: { state: 'refused', model: null, started_at_ms: 1_796_856_000_000, finished_at_ms: null, actions: null, max_actions: null, by_action: null, agent_id: 'agent-secret', error: 'token=secret /home/x' },
  last_completed: {
    state: 'finished', model: 'canary-model-b', started_at_ms: 1_796_700_000_000, finished_at_ms: 1_796_700_190_000, actions: 14, max_actions: 60,
    by_action: { merged: 3, updated: 7, flagged: 4, 'bad\nname': 1, fractional: 1.5 },
  },
  prompt: 'secret prompt', path: '/home/x/.agent-memory',
};

test('the cleanup block projects only the agreed fields with null for unknown values', () => {
  const vacuum = parseMemoryVacuum({ vacuum: vacuumWire });
  assert.deepEqual(vacuum, {
    enabled: true, models: ['canary-model-a', 'canary-model-b'], window: '02:00-05:00', nextAtMs: 1_796_900_000_000,
    lastRun: { state: 'refused', model: null, startedAtMs: 1_796_856_000_000, finishedAtMs: null, actions: null, maxActions: null, byAction: null },
    lastCompleted: {
      state: 'finished', model: 'canary-model-b', startedAtMs: 1_796_700_000_000, finishedAtMs: 1_796_700_190_000, actions: 14, maxActions: 60,
      byAction: [{ action: 'updated', count: 7 }, { action: 'flagged', count: 4 }, { action: 'merged', count: 3 }],
    },
  });
  assert.doesNotMatch(JSON.stringify(vacuum), /secret|agent_id|prompt|\/home/);
  assert.deepEqual(parseMemoryVacuum({ vacuum: { enabled: false, models: 'x', window: 5, next_at_ms: -1, last_run: [], last_completed: { state: 'Bad State!' } } }),
    { enabled: false, models: [], window: null, nextAtMs: null, lastRun: null, lastCompleted: null });
  assert.equal(parseMemoryVacuum({}), undefined);
  assert.equal(parseMemoryVacuum({ vacuum: null }), undefined);
  assert.equal(parseMemoryVacuum({ vacuum: { models: [] } }), undefined);
});

test('the cleanup block comes from the first status page only and is omitted for an older resident', async () => {
  const fake = await fakeResident(request => {
    const name = request.selection?.workspace;
    if (name === 'canary-old') return { version: 1, result: { text: page('full refresh', null, [], report, name), cursor: null } };
    const text = page('full refresh', null, [], report, name);
    const cut = text.indexOf('"embedded_chunks"');
    return request.cursor
      ? { version: 1, result: { text: text.slice(cut), cursor: null, data: { vacuum: { ...vacuumWire, enabled: false } } } }
      : { version: 1, result: { text: text.slice(0, cut), cursor: 'next', data: { vacuum: vacuumWire } } };
  });
  try {
    const service = createMemoryService(async () => ({ socket: fake.path, uid: null, workspaces: ['canary-main', 'canary-old'] }));
    const overview = await service.overview();
    const [main, old] = overview.workspaces.map(entry => entry.workspace!);
    assert.equal(main.vacuum?.enabled, true);
    assert.equal(main.vacuum?.lastCompleted?.actions, 14);
    assert.equal(main.embedding?.model, 'canary-embed');
    assert.equal('vacuum' in old, false);
    const { body } = await route(service, '/api/v1/memory');
    assert.equal(API_RESPONSES.memory(body).data?.workspaces[0].workspace?.vacuum?.lastRun?.state, 'refused');
    assert.deepEqual(new Set(fake.requests.map(request => request.method)), new Set(['status']));
  } finally { await fake.close(); }
});
