import assert from 'node:assert/strict';
import test from 'node:test';
import { chmod, mkdtemp, rm, writeFile } from 'node:fs/promises';
import { createServer, type Server } from 'node:net';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

/** Root temporary directory honoring the worker sandbox TMPDIR (never hardcoded to `/tmp`). */
function testTmpRoot(): string {
  return process.env.AGENT_RUN_TEST_SOCKET_TMP || process.env.TMPDIR || tmpdir();
}


/** Exercise the release implementation with a synthetic Unix socket. */
async function loadMemory() {
  return { memory: await import('../src/memory.ts') };
}

/** Synthetic resident status page for one workspace. */
function statusPage(name: string, service = 'full refresh, 100 chunks'): string {
  return [
    `Workspace ${name}`,
    `Service ${service}`,
    'Progress ' + JSON.stringify({ v: 1, running: false, phase: 'idle', percent: 0, failed: false, last: service }),
    JSON.stringify({ mode: 'incremental', chunks: 100, files: 10, revisions: { [name]: ['a'.repeat(40)] } }, null, 2),
  ].join('\n') + '\n';
}

/** Synthetic `{exact, renamed, near}` duplicate counts in the resident's wire shape. */
const duplicateCounts = (exact: number, renamed: number, near: number) => ({ exact, renamed, near });

/** Synthetic duplicate candidate side in the resident's wire shape. */
const duplicateSide = (name: string, repo: string) => ({
  reference: `${repo}@origin/main:src/${name}.ts:1-20`,
  repo,
  path: `src/${name}.ts`,
  name,
  lines: 20,
});

/** Synthetic semantic check object matching `parseDuplicateCheck` and `parseDuplicateStart`. */
const wireCheck = (status: 'starting' | 'running' | 'done' | 'failed', corpus: 'code' | 'docs' = 'code') => ({
  id: 7,
  corpus,
  status,
  started_at: 1_799_100_000,
  finished_at: status === 'done' || status === 'failed' ? 1_799_100_600 : null,
  models: ['synthetic/model-a'],
  pairs: 12,
  batches: 1,
  labelled: status === 'done' ? 12 : 0,
  counts: status === 'done' ? { near_copy: 4, same_topic_only: 8 } : {},
  precision: status === 'done' ? 0.333 : null,
  agents: [{ agent_id: 'ag-synthetic', batch: 1, pairs: 12, model: 'synthetic/model-a', status, error: null }],
  refusals: [],
  error: null,
});

/** Synthetic document metadata row matching `@agent-hub/domain` `memoryDocuments` and `memoryDocument`. */
const DOCUMENT_ITEM = {
  id: 'note-201',
  title: 'Synthetic checklist',
  kind: 'plan',
  status: 'current',
  summary: 'Synthetic checks',
  labels: ['release'],
  revision: 2,
  updated_at: 1000,
} as const;

/** Fake Unix-socket resident owned by the current user; `behavior` answers each NDJSON request or returns `'close'`. */
async function fakeResident(behavior: (request: Record<string, any>) => unknown) {
  const directory = await mkdtemp(join(testTmpRoot(), 'md-'));
  await chmod(directory, 0o750);
  const path = join(directory, 'm.sock');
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
      if (reply === 'close') socket.destroy();
      else socket.end(JSON.stringify(reply) + '\n');
    });
  });
  await new Promise<void>(resolve => server.listen(path, resolve));
  await chmod(path, 0o660);
  return {
    path,
    requests,
    async close() {
      await new Promise<void>(resolve => server.close(() => resolve()));
      await rm(directory, { recursive: true, force: true });
    },
  };
}

/** Resident handler serving a mutable set of synthetic workspaces across status, search, notes, documents and duplicates. */
function dynamicResident(options: {
  workspaces: () => string[];
  listReply?: () => unknown;
  singleStatusName?: string;
}) {
  return (request: Record<string, any>) => {
    if (request.method === 'workspace_list') {
      if (options.listReply) return options.listReply();
      return { version: 1, result: { text: options.workspaces().join('\n'), cursor: null, data: { workspaces: options.workspaces() } } };
    }
    const workspace = request.selection?.workspace;
    if (request.method === 'status') {
      if (workspace === undefined) {
        if (options.singleStatusName) return { version: 1, result: { text: statusPage(options.singleStatusName), cursor: null } };
        return { version: 1, error: 'missing_selection' };
      }
      if (options.workspaces().includes(workspace)) {
        return { version: 1, result: { text: statusPage(workspace), cursor: null } };
      }
      return { version: 1, error: 'unknown_workspace' };
    }
    if (!workspace || !options.workspaces().includes(workspace)) {
      return { version: 1, error: 'unknown_workspace' };
    }
    switch (request.method) {
      case 'search':
        return { version: 1, result: { text: `1. [production] ${workspace}/src/a.ts:1-2@main\n   1  export const ok = true;\n`, cursor: null } };
      case 'note_list':
        if (request.arguments?.category === 'document') return { version: 1, result: { text: 'Notes · document · 0\n', cursor: null, data: { total: 0, items: [] } } };
        if (request.arguments?.state === 'unverified') {
          return {
            version: 1,
            result: {
              text: 'Notes · unverified · 1\n',
              cursor: null,
              data: {
                total: 1,
                items: [{ id: 'note-1', category: 'fact', state: 'unverified', title: 'Pending note', updated: '2026-12-11', author: 'cli', labels: [], status: null, stale: null }],
              },
            },
          };
        }
        return {
          version: 1,
          result: {
            text: 'Notes · active · 1\n',
            cursor: null,
            data: {
              total: 1,
              items: [{ id: 'note-1', category: 'fact', state: 'active', title: 'Synthetic note', updated: '2026-12-11', author: 'cli', labels: [], status: null, stale: null }],
            },
          },
        };
      case 'show':
        return {
          version: 1,
          result: {
            text: [
              `note-1 · fact · active · rev 1 · ${workspace}`,
              'title: Synthetic note',
              'by cli (cli, verified) · created 2026-12-11 · updated 2026-12-11',
              '',
              'Synthetic body.',
              '',
            ].join('\n'),
            cursor: null,
          },
        };
      case 'review_digest':
        return {
          version: 1,
          result: {
            text: 'Review digest\n',
            cursor: null,
            data: {
              unverified: 1,
              oldest_at: '2026-12-11T00:00:00Z',
              batch: 'b-1',
              sample: [{ id: 'note-1', category: 'fact', title: 'Pending note', reason: 'new note' }],
              notify: false,
              why: null,
            },
          },
        };
      case 'document_list':
        return {
          version: 1,
          result: { text: 'Documents\n', cursor: null, data: { items: [DOCUMENT_ITEM], total: 1 } },
        };
      case 'document_get':
        return {
          version: 1,
          result: {
            text: 'Documents\n',
            cursor: null,
            data: { ...DOCUMENT_ITEM, markdown: '# Synthetic checklist\n', outline: [], backlinks: [], revisions: [] },
          },
        };
      case 'document_revision':
        return {
          version: 1,
          result: {
            text: 'Documents\n',
            cursor: null,
            data: { id: DOCUMENT_ITEM.id, revision: 1, title: DOCUMENT_ITEM.title, markdown: '# Synthetic v1\n' },
          },
        };
      case 'duplicate_summary':
        return {
          version: 1,
          result: {
            text: `Duplicates of workspace ${workspace}\n`,
            cursor: null,
            data: {
              workspace,
              summary: {
                total: duplicateCounts(4, 12, 8),
                cross_repo: duplicateCounts(1, 2, 1),
                repos: { [workspace]: duplicateCounts(4, 12, 8) },
                files: 42,
                min_lines: 6,
                near_min_lines: 8,
                similarity: 85,
                computed_at: 1_800_000_000,
                checked_at: 1_800_000_420,
                seconds: 0.5,
              },
              history: [{ computed_at: 1_800_000_000, ...duplicateCounts(4, 12, 8), cross_repo: duplicateCounts(1, 2, 1) }],
            },
          },
        };
      case 'duplicates':
        return {
          version: 1,
          result: {
            text: 'groups\n',
            cursor: null,
            data: {
              groups: [{
                copies: [
                  { reference: `${workspace}@origin/main:src/a.ts:1-20`, repo: workspace, lines: 20 },
                  { reference: `${workspace}@origin/main:src/b.ts:1-20`, repo: workspace, lines: 20 },
                ],
                total: 40,
                cross_repo: false,
                similarity: 1,
                differing: 0,
              }],
              cross_repo: 0,
              min_lines: 6,
              mode: request.arguments?.mode ?? 'exact',
              cross_only: request.arguments?.cross_repo === true,
              files: 42,
              boilerplate: 0,
              more: false,
            },
          },
        };
      case 'duplicate_candidates':
        return {
          version: 1,
          result: {
            text: 'pairs\n',
            cursor: null,
            data: {
              workspace,
              corpus: request.arguments?.corpus ?? 'code',
              model: 'text-embedding-synthetic-1',
              threshold: 0.85,
              top_k: 5,
              units: 120,
              found: 1,
              total: 1,
              offset: 0,
              more: false,
              pairs: [{ rank: 1, similarity: 0.94, cross_repo: false, a: duplicateSide('alpha', workspace), b: duplicateSide('beta', workspace) }],
            },
          },
        };
      case 'duplicate_check':
        return {
          version: 1,
          result: {
            text: 'check\n',
            cursor: null,
            data: {
              workspace,
              total: 0,
              offset: 0,
              more: false,
              can_start: true,
              check: null,
              last_completed: wireCheck('done'),
              results: [],
            },
          },
        };
      case 'duplicate_check_start':
        return {
          version: 1,
          result: {
            text: 'started\n',
            cursor: null,
            data: { check: wireCheck('starting', request.arguments?.corpus === 'docs' ? 'docs' : 'code') },
          },
        };
      default:
        return { version: 1, error: 'unsupported_method' };
    }
  };
}

test('resolveMemoryConfig preserves explicit opt-in and validates discover_workspaces', async () => {
  const { memory } = await loadMemory();
  const directory = await mkdtemp(join(testTmpRoot(), 'mc-'));
  try {
    const write = async (value: unknown) => {
      const path = join(directory, 'connections.json');
      await writeFile(path, JSON.stringify(value));
      return { AGENT_HUB_CONFIG: path };
    };
    assert.deepEqual(await memory.resolveMemoryConfig(await write({}), 'linux'), {
      socket: '/run/agent-memory/memory.sock', uid: null, workspaces: [],
    });
    assert.deepEqual(await memory.resolveMemoryConfig(await write({
      memory: { socket: '/x/m.sock', server_uid: 1003, workspaces: ['a', 'b', 'a'] },
    }), 'linux'), { socket: '/x/m.sock', uid: 1003, workspaces: ['a', 'b'] });
    assert.deepEqual(await memory.resolveMemoryConfig(await write({
      memory: { socket: '/x/m.sock', workspaces: ['a'], discover_workspaces: false },
    }), 'linux'), { socket: '/x/m.sock', uid: null, workspaces: ['a'] });
    assert.deepEqual(await memory.resolveMemoryConfig(await write({
      memory: { discover_workspaces: true },
    }), 'linux'), { socket: '/run/agent-memory/memory.sock', uid: null, workspaces: [], discoverWorkspaces: true });
    assert.deepEqual(await memory.resolveMemoryConfig(await write({
      memory: { socket: '/x/m.sock', server_uid: 1003, workspaces: ['a'], discover_workspaces: true },
    }), 'darwin'), { socket: '/x/m.sock', uid: 1003, workspaces: ['a'], discoverWorkspaces: true });
    for (const bad of ['true', 1, 0, null, [], {}]) {
      assert.equal(await memory.resolveMemoryConfig(await write({ memory: { discover_workspaces: bad } }), 'linux'), null, JSON.stringify(bad));
    }
  } finally {
    await rm(directory, { recursive: true, force: true });
  }
});

test('parseWorkspaceList and mergeWorkspaces validate, deduplicate, bound and never mutate inputs', async () => {
  const { memory } = await loadMemory();
  assert.equal(memory.parseWorkspaceList({}), null);
  assert.equal(memory.parseWorkspaceList({ workspaces: 'alpha' }), null);
  assert.equal(memory.parseWorkspaceList({ error: { code: 'denied' }, workspaces: ['alpha'] }), null);
  assert.deepEqual(memory.parseWorkspaceList({
    workspaces: ['../escape', '', 'a/b', 42, null, 'alpha', 'alpha', 'beta-1', 'x'.repeat(201)],
  }), ['alpha', 'beta-1']);

  const staticList = Object.freeze(['static-1', 'static-2']);
  const liveList = Object.freeze(['static-2', '../bad', ...Array.from({ length: 20 }, (_, i) => `live-${i + 1}`)]);
  const merged = memory.mergeWorkspaces(staticList, liveList);
  assert.equal(merged.length, 16);
  assert.deepEqual(merged.slice(0, 4), ['static-1', 'static-2', 'live-1', 'live-2']);
  assert.equal(merged[15], 'live-14');
  assert.deepEqual(staticList, ['static-1', 'static-2']);
});

test('discovery stays off unless discover_workspaces === true and never sends workspace_list', async () => {
  const { memory } = await loadMemory();
  const fake = await fakeResident(dynamicResident({ workspaces: () => ['static-a', 'dynamic-b'] }));
  try {
    const service = memory.createMemoryService(async () => ({ socket: fake.path, uid: null, workspaces: ['static-a'] }));
    const overview = await service.overview();
    assert.equal(overview.configured, true);
    assert.deepEqual(overview.workspaces.map(w => w.name), ['static-a']);
    await assert.rejects(() => service.search('dynamic-b', 'ok', 5), (err: any) => err instanceof memory.MemoryError && err.code === 'unknown_workspace');
    await assert.rejects(() => service.duplicates({ route: 'memoryDuplicates', workspace: 'dynamic-b', history: 5 }), (err: any) => err instanceof memory.MemoryError && err.code === 'unknown_workspace');
    await assert.rejects(() => service.startCheck({ workspace: 'dynamic-b', corpus: 'code' }), (err: any) => err?.code === 'not_found');
    assert.equal(fake.requests.some(r => r.method === 'workspace_list'), false);
    assert.equal(fake.requests.some(r => r.selection?.workspace === 'dynamic-b'), false);
  } finally {
    await fake.close();
  }
});

test('overview re-fetches live workspaces on every call, shows init-registered projects, drops removed dynamic ones and never mutates config', async () => {
  const { memory } = await loadMemory();
  let live = ['static-a'];
  const fake = await fakeResident(dynamicResident({ workspaces: () => live }));
  try {
    const staticWorkspaces = Object.freeze(['static-a']) as unknown as string[];
    const frozenConfig = Object.freeze({ socket: fake.path, uid: null, workspaces: staticWorkspaces, discoverWorkspaces: true });
    const service = memory.createMemoryService(async () => frozenConfig);

    const first = await service.overview();
    assert.deepEqual(first.workspaces.map(w => w.name), ['static-a']);

    // Simulate `agent-memory init` registering a project dynamically (plus invalid/duplicate names).
    live = ['static-a', '../evil', 'init-proj', 'init-proj'];
    const second = await service.overview();
    assert.equal(second.configured, true);
    assert.deepEqual(second.workspaces.map(w => w.name), ['static-a', 'init-proj']);

    // Simulate unregistering the dynamic project: it disappears on the next overview.
    live = ['static-a'];
    const third = await service.overview();
    assert.deepEqual(third.workspaces.map(w => w.name), ['static-a']);

    const listCalls = fake.requests.filter(r => r.method === 'workspace_list');
    assert.equal(listCalls.length, 3);
    assert.ok(listCalls.every(r => r.version === 1 && Object.keys(r.selection).length === 0));
    assert.deepEqual(frozenConfig.workspaces, ['static-a']);
  } finally {
    await fake.close();
  }
});

test('dynamic-only config (empty static list) shows registered projects and clears cleanly when all dynamic projects are removed', async () => {
  const { memory } = await loadMemory();
  let live = ['init-only'];
  const fake = await fakeResident(dynamicResident({ workspaces: () => live }));
  try {
    const service = memory.createMemoryService(async () => ({ socket: fake.path, uid: null, workspaces: [], discoverWorkspaces: true }));
    const first = await service.overview();
    assert.equal(first.configured, true);
    assert.deepEqual(first.workspaces.map(w => w.name), ['init-only']);

    live = [];
    const second = await service.overview();
    assert.deepEqual(second, { configured: true, workspaces: [] });
    const read = await memory.readMemory(service, { route: 'memory' });
    assert.deepEqual(read.data, { configured: true, workspaces: [] });
    assert.equal(read.observations[0].outcome, 'missing');
    assert.equal(fake.requests.some(r => r.method === 'status' && Object.keys(r.selection).length === 0), false);
    await assert.rejects(() => service.startCheck({ workspace: 'init-only', corpus: 'code' }), (err: any) => err?.code === 'not_found');
    await assert.rejects(() => service.duplicates({ route: 'memoryDuplicates', workspace: 'init-only', history: 5 }), (err: any) => err instanceof memory.MemoryError && err.code === 'unknown_workspace');
  } finally {
    await fake.close();
  }
});

test('merged live + static list governs permitted access across overview, search, notes, digest, documents and duplicate entry points', async () => {
  const { memory } = await loadMemory();
  let live = ['static-a', 'init-proj'];
  const fake = await fakeResident(dynamicResident({ workspaces: () => live }));
  try {
    const service = memory.createMemoryService(async () => ({ socket: fake.path, uid: null, workspaces: ['static-a'], discoverWorkspaces: true }));

    // Discovered workspace is permitted across every workspace-scoped entry point.
    const found = await service.search('init-proj', 'ok', 5);
    assert.equal(found.workspace, 'init-proj');
    const notes = await service.notes({ route: 'memoryNotes', workspace: 'init-proj', category: null, state: 'active', label: null, status: null, assignee: null, after: null, limit: 10 });
    assert.equal(notes.support, 'ok');
    assert.equal(notes.items.length, 1);
    assert.equal(notes.items[0].id, 'note-1');
    const digest = await service.digest('init-proj');
    assert.equal(digest.unverified, 1);
    const docs = await service.documents({ route: 'memoryDocuments', workspace: 'init-proj', kind: null, status: null, label: null, after: null, limit: 10 });
    assert.ok('items' in docs && docs.items.length === 1 && docs.items[0].id === 'note-201');
    const doc = await service.documents({ route: 'memoryDocument', workspace: 'init-proj', id: 'note-201' });
    assert.ok('markdown' in doc && doc.id === 'note-201');
    const docRevision = await service.documents({ route: 'memoryDocumentRevision', workspace: 'init-proj', id: 'note-201', revision: 1 });
    assert.ok('markdown' in docRevision && docRevision.id === 'note-201' && docRevision.revision === 1);
    const dupSummary = await service.duplicates({ route: 'memoryDuplicates', workspace: 'init-proj', history: 5 });
    assert.equal(dupSummary.workspace, 'init-proj');
    assert.ok('summary' in dupSummary && dupSummary.summary?.files === 42);
    const dupGroups = await service.duplicates({ route: 'memoryDuplicateGroups', workspace: 'init-proj', mode: 'exact', crossOnly: false, after: null });
    assert.equal(dupGroups.workspace, 'init-proj');
    assert.ok('groups' in dupGroups && dupGroups.groups.length === 1);
    const dupCandidates = await service.duplicates({ route: 'memoryDuplicateCandidates', workspace: 'init-proj', corpus: 'code', after: null });
    assert.equal(dupCandidates.workspace, 'init-proj');
    assert.ok('pairs' in dupCandidates && dupCandidates.pairs.length === 1);
    const dupCheck = await service.duplicates({ route: 'memoryDuplicateCheck', workspace: 'init-proj', label: null, after: null });
    assert.equal(dupCheck.workspace, 'init-proj');
    assert.ok('canStart' in dupCheck && dupCheck.canStart === true && dupCheck.lastCompleted?.status === 'done');
    const started = await service.startCheck({ workspace: 'init-proj', corpus: 'code' });
    assert.equal(started.workspace, 'init-proj');
    assert.equal(started.corpus, 'code');
    assert.equal(started.check.status, 'starting');

    // Static workspace passes without extra workspace_list round-trips.
    const listsBeforeStatic = fake.requests.filter(r => r.method === 'workspace_list').length;
    await service.search('static-a', 'ok', 5);
    await service.duplicates({ route: 'memoryDuplicates', workspace: 'static-a', history: 5 });
    await service.startCheck({ workspace: 'static-a', corpus: 'code' });
    assert.equal(fake.requests.filter(r => r.method === 'workspace_list').length, listsBeforeStatic);

    // Unlisted workspace is refused before reaching workspace-scoped resident methods.
    const reqsBeforeUnlisted = fake.requests.length;
    await assert.rejects(() => service.search('unlisted', 'ok', 5), (err: any) => err instanceof memory.MemoryError && err.code === 'unknown_workspace');
    await assert.rejects(() => service.notes({ route: 'memoryNotes', workspace: 'unlisted', category: null, state: 'active', label: null, status: null, assignee: null, after: null, limit: 10 }), (err: any) => err instanceof memory.MemoryError && err.code === 'unknown_workspace');
    await assert.rejects(() => service.digest('unlisted'), (err: any) => err instanceof memory.MemoryError && err.code === 'unknown_workspace');
    await assert.rejects(() => service.documents({ route: 'memoryDocuments', workspace: 'unlisted', kind: null, status: null, label: null, after: null, limit: 10 }), (err: any) => err instanceof memory.MemoryError && err.code === 'unknown_workspace');
    await assert.rejects(() => service.duplicates({ route: 'memoryDuplicates', workspace: 'unlisted', history: 5 }), (err: any) => err instanceof memory.MemoryError && err.code === 'unknown_workspace');
    await assert.rejects(() => service.startCheck({ workspace: 'unlisted', corpus: 'code' }), (err: any) => err?.code === 'not_found');
    const readDup = await memory.readMemory(service, { route: 'memoryDuplicates', workspace: 'unlisted', history: 5 });
    assert.equal(readDup.data, null);
    assert.deepEqual([readDup.observations[0].outcome, readDup.observations[0].issue?.code], ['unavailable', 'unknown_workspace']);
    assert.equal(fake.requests.slice(reqsBeforeUnlisted).some(r => r.selection?.workspace === 'unlisted'), false);

    // Once dynamically removed, `init-proj` is immediately denied everywhere too.
    live = ['static-a'];
    await assert.rejects(() => service.search('init-proj', 'ok', 5), (err: any) => err instanceof memory.MemoryError && err.code === 'unknown_workspace');
    await assert.rejects(() => service.duplicates({ route: 'memoryDuplicates', workspace: 'init-proj', history: 5 }), (err: any) => err instanceof memory.MemoryError && err.code === 'unknown_workspace');
    await assert.rejects(() => service.startCheck({ workspace: 'init-proj', corpus: 'code' }), (err: any) => err?.code === 'not_found');
  } finally {
    await fake.close();
  }
});

test('workspace limit (16) bounds merged overview and permitted workspace access consistently', async () => {
  const { memory } = await loadMemory();
  const live = Array.from({ length: 18 }, (_, i) => `dyn-${i + 1}`);
  const fake = await fakeResident(dynamicResident({ workspaces: () => ['static-1', 'static-2', ...live] }));
  try {
    const service = memory.createMemoryService(async () => ({ socket: fake.path, uid: null, workspaces: ['static-1', 'static-2'], discoverWorkspaces: true }));
    const overview = await service.overview();
    assert.equal(overview.workspaces.length, 16);
    assert.equal(overview.workspaces[15].name, 'dyn-14');
    // 16th merged slot (`dyn-14`) is permitted; 17th (`dyn-15`) is rejected.
    await service.search('dyn-14', 'ok', 5);
    await service.startCheck({ workspace: 'dyn-14', corpus: 'code' });
    await assert.rejects(() => service.search('dyn-15', 'ok', 5), (err: any) => err instanceof memory.MemoryError && err.code === 'unknown_workspace');
    await assert.rejects(() => service.startCheck({ workspace: 'dyn-15', corpus: 'code' }), (err: any) => err?.code === 'not_found');
  } finally {
    await fake.close();
  }
});

test('falls back to static list on legacy residents (close, unsupported_method, missing data) and unavailable sockets', async () => {
  const { memory } = await loadMemory();

  // 1. Legacy resident closes connection on unknown `workspace_list` method while still answering `status` and `startCheck`.
  const legacyClose = await fakeResident(dynamicResident({
    workspaces: () => ['static-a'],
    listReply: () => 'close',
  }));
  try {
    const service = memory.createMemoryService(async () => ({ socket: legacyClose.path, uid: null, workspaces: ['static-a'], discoverWorkspaces: true }));
    const overview = await service.overview();
    assert.equal(overview.configured, true);
    assert.deepEqual(overview.workspaces.map(w => w.name), ['static-a']);
    const started = await service.startCheck({ workspace: 'static-a', corpus: 'code' });
    assert.equal(started.workspace, 'static-a');
    await assert.rejects(() => service.startCheck({ workspace: 'other', corpus: 'code' }), (err: any) => err?.code === 'not_found');
  } finally {
    await legacyClose.close();
  }

  // 2. Legacy resident returns `unsupported_method` on `workspace_list`; empty static list falls back to single-workspace status.
  const legacySingle = await fakeResident(dynamicResident({
    workspaces: () => ['solo-ws'],
    singleStatusName: 'solo-ws',
    listReply: () => ({ version: 1, error: 'unsupported_method' }),
  }));
  try {
    const service = memory.createMemoryService(async () => ({ socket: legacySingle.path, uid: null, workspaces: [], discoverWorkspaces: true }));
    const overview = await service.overview();
    assert.equal(overview.configured, false);
    assert.deepEqual(overview.workspaces.map(w => w.name), ['solo-ws']);
    const found = await service.search('solo-ws', 'ok', 5);
    assert.equal(found.workspace, 'solo-ws');
  } finally {
    await legacySingle.close();
  }

  // 3. Resident answers `workspace_list` with malformed/refused data or missing `data.workspaces` -> falls back to static list.
  const refusedList = await fakeResident(dynamicResident({
    workspaces: () => ['static-a'],
    listReply: () => ({ version: 1, result: { text: 'ok', cursor: null, data: { error: { code: 'denied' } } } }),
  }));
  try {
    const service = memory.createMemoryService(async () => ({ socket: refusedList.path, uid: null, workspaces: ['static-a'], discoverWorkspaces: true }));
    const overview = await service.overview();
    assert.deepEqual(overview.workspaces.map(w => w.name), ['static-a']);
  } finally {
    await refusedList.close();
  }

  const missingDataList = await fakeResident(dynamicResident({
    workspaces: () => ['solo-ws'],
    singleStatusName: 'solo-ws',
    listReply: () => ({ version: 1, result: { text: 'ok', cursor: null } }),
  }));
  try {
    const service = memory.createMemoryService(async () => ({ socket: missingDataList.path, uid: null, workspaces: [], discoverWorkspaces: true }));
    const overview = await service.overview();
    assert.equal(overview.configured, false);
    assert.deepEqual(overview.workspaces.map(w => w.name), ['solo-ws']);
  } finally {
    await missingDataList.close();
  }

  // 4. Completely unavailable resident (absent socket).
  const missingStatic = memory.createMemoryService(async () => ({ socket: '/nonexistent/agent-memory-test.sock', uid: null, workspaces: ['static-a'], discoverWorkspaces: true }));
  const readMissing = await memory.readMemory(missingStatic, { route: 'memory' });
  assert.equal(readMissing.data, null);
  assert.equal(readMissing.observations[0].outcome, 'unavailable');
  await assert.rejects(() => missingStatic.startCheck({ workspace: 'static-a', corpus: 'code' }), (err: any) => err?.code === 'source_unavailable');
  await assert.rejects(() => missingStatic.startCheck({ workspace: 'other', corpus: 'code' }), (err: any) => err?.code === 'not_found');

  const missingEmpty = memory.createMemoryService(async () => ({ socket: '/nonexistent/agent-memory-test.sock', uid: null, workspaces: [], discoverWorkspaces: true }));
  await assert.rejects(() => missingEmpty.startCheck({ workspace: 'any', corpus: 'code' }), (err: any) => err?.code === 'source_unavailable');
});

test('end-to-end connections.json discover_workspaces wiring integrates resolveMemoryConfig with overview and duplicate entry points', async () => {
  const { memory } = await loadMemory();
  let live = ['static-a', 'init-wired'];
  const fake = await fakeResident(dynamicResident({ workspaces: () => live }));
  const directory = await mkdtemp(join(testTmpRoot(), 'me-'));
  try {
    const configPath = join(directory, 'connections.json');
    await writeFile(configPath, JSON.stringify({
      memory: { socket: fake.path, workspaces: ['static-a'], discover_workspaces: true },
    }));
    const service = memory.createMemoryService(() => memory.resolveMemoryConfig({ AGENT_HUB_CONFIG: configPath }, 'linux'));
    const overview = await service.overview();
    assert.equal(overview.configured, true);
    assert.deepEqual(overview.workspaces.map(w => w.name), ['static-a', 'init-wired']);
    const dup = await service.duplicates({ route: 'memoryDuplicates', workspace: 'init-wired', history: 3 });
    assert.equal(dup.workspace, 'init-wired');
    assert.ok('summary' in dup && dup.summary?.files === 42);
    const started = await service.startCheck({ workspace: 'init-wired', corpus: 'code' });
    assert.equal(started.workspace, 'init-wired');
    assert.equal(started.check.status, 'starting');

    // Removing the dynamic workspace drops it on the next overview and blocks further duplicate access.
    live = ['static-a'];
    const refreshed = await service.overview();
    assert.deepEqual(refreshed.workspaces.map(w => w.name), ['static-a']);
    await assert.rejects(() => service.startCheck({ workspace: 'init-wired', corpus: 'code' }), (err: any) => err?.code === 'not_found');
  } finally {
    await fake.close();
    await rm(directory, { recursive: true, force: true });
  }
});
