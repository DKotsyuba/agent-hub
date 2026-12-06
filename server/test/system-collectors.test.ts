/** Disk and Docker v1 HTTP contracts with local fixtures and no live producer. */
import assert from 'node:assert/strict';
import { mkdtemp, readdir, rm, stat, writeFile } from 'node:fs/promises';
import { createServer } from 'node:http';
import { join } from 'node:path';
import test from 'node:test';
import { createDiskTree, DISK_SCAN_INTERVAL_MS, type DiskNode, type DiskSnapshot } from '../src/disk-tree.ts';
import { createHttp, type HttpOptions } from '../src/http.ts';

const prefix = '/api/v1/system';

/** Isolates system route tests from every native observer resource. */
function hub(options: Partial<HttpOptions> = {}) {
  const http = createHttp({
    async read() { throw new Error('Unexpected observer read'); },
    async close() {},
  }, { localHost: 'localhost', release: 'test', webRoot: '.', ...options });
  return {
    close: http.close,
    request(path: string, method = 'GET', headers = {}) {
      return http.fetch(new Request('http://localhost' + prefix + path, { method, headers: { host: 'localhost', ...headers } }));
    },
  };
}

/** Builds a directory summary for a fixed scan result. */
function node(name: string, size_bytes: number, overrides: Partial<DiskNode> = {}): DiskNode {
  return { name, size_bytes, files: 1, modified_at_ms: 10, access: 'ok', unreadable_bytes: 0, children: [], ...overrides };
}

test('disk tree validates paths, filters dot entries, restores snapshots and coalesces scans', async () => {
  const directory = await mkdtemp(join(process.env.TMPDIR!, 'disk-'));
  let complete!: (snapshot: DiskSnapshot) => void;
  const deferred = new Promise<DiskSnapshot>(resolve => { complete = resolve; });
  let scans = 0;
  const diskTree = createDiskTree(() => { scans++; return deferred; }, directory);
  const http = hub({ diskTree });
  try {
    for (const query of ['path=relative', 'path=', 'path=%2Fa%2F..', 'path=/a//b', 'path=/a/',
      'path=/%00', 'path=/&path=/a', 'hidden=2', 'other=1']) {
      assert.equal((await http.request('/disk-tree?' + query)).status, 400, query);
    }
    const empty = await (await http.request('/disk-tree')).json();
    assert.equal(empty.scanned_at_ms, null);
    assert.equal(empty.scanning, false);
    assert.deepEqual(empty.children, []);
    assert.equal((await http.request('/disk-tree/scan', 'POST', { 'sec-fetch-site': 'cross-site' })).status, 403);
    const first = await http.request('/disk-tree/scan', 'POST');
    const second = await http.request('/disk-tree/scan', 'POST');
    assert.equal(first.status, 202);
    assert.equal(second.status, 202);
    const start = await first.json();
    assert.deepEqual(await second.json(), start);
    const running = await (await http.request('/disk-tree')).json();
    assert.equal(running.scanning, true);
    assert.equal(running.scanned_at_ms, null);
    assert.equal(running.scan_started_at_ms, start.scan_started_at_ms);
    assert.equal(scans, 1);

    complete({
      schema_version: 1, scanned_at_ms: 42, total_bytes: 4096, used_bytes: 512,
      root: node('', 512, {
        access: 'partial', unreadable_bytes: 16,
        children: [node('visible', 256), node('.hidden', 128), node('locked', 16, {
          access: 'denied', files: 0, unreadable_bytes: 16,
        })],
      }),
    });
    const full = await (await http.request('/disk-tree')).json();
    assert.equal(full.scanned_at_ms, 42);
    assert.equal(full.children[1].hidden, true);
    assert.equal(full.children[2].access, 'denied');
    const filtered = await (await http.request('/disk-tree?path=/&hidden=0')).json();
    assert.deepEqual(filtered.children.map((child: DiskNode) => child.name), ['visible', 'locked']);
    assert.equal(filtered.size_bytes, 512);
    assert.equal(filtered.unreadable_bytes, 16);
    const denied = await (await http.request('/disk-tree?path=/locked')).json();
    assert.equal(denied.unreadable_bytes, 16);
    assert.deepEqual(denied.children, []);
    assert.equal((await http.request('/disk-tree?path=/unknown')).status, 404);
    await http.close();
    assert.deepEqual(await readdir(directory), ['disk-tree-v1.json']);
    assert.equal((await stat(join(directory, 'disk-tree-v1.json'))).mode & 0o777, 0o600);
    const restored = hub({ diskTree: createDiskTree(undefined, directory) });
    try {
      const result = await (await restored.request('/disk-tree')).json();
      assert.equal(result.scanned_at_ms, 42);
      assert.equal(result.scanning, false);
      assert.deepEqual(result.children, full.children);
    } finally { await restored.close(); }
  } finally {
    await http.close();
    await rm(directory, { recursive: true, force: true });
  }
});

test('scheduled scans keep a fresh persisted result and refresh stale or missing results on startup', async () => {
  const directory = await mkdtemp(join(process.env.TMPDIR!, 'disk-age-'));
  const file = join(directory, 'disk-tree-v1.json');
  const current: DiskSnapshot = {
    schema_version: 1, scanned_at_ms: Date.now(), total_bytes: 4096, used_bytes: 512, root: node('', 512),
  };
  const query = { path: '/', hidden: true };
  try {
    for (const age of [null, 0, DISK_SCAN_INTERVAL_MS + 1]) {
      const saved = age === null ? null : { ...current, scanned_at_ms: current.scanned_at_ms - age };
      if (saved) await writeFile(file, JSON.stringify(saved), { mode: 0o600 });
      let calls = 0;
      let completed!: (result: DiskSnapshot) => void;
      const pending = new Promise<DiskSnapshot>(resolve => { completed = resolve; });
      const disk = createDiskTree(() => { calls++; return pending; }, directory, DISK_SCAN_INTERVAL_MS);
      try {
        const initial = await disk.read(query);
        assert.equal(initial.scanned_at_ms, saved?.scanned_at_ms ?? null);
        assert.equal(initial.scanning, age !== 0);
        if (age !== 0) {
          assert.equal(disk.start().scan_started_at_ms, initial.scan_started_at_ms);
          assert.equal(calls, 1);
        } else {
          assert.equal(calls, 0);
        }
      } finally {
        completed(current);
        await disk.close();
        await rm(file, { force: true });
      }
    }
  } finally { await rm(directory, { recursive: true, force: true }); }
});

test('Docker uses GET only, groups containers, maps legacy df and shares its cache', async () => {
  const directory = await mkdtemp(join(process.env.TMPDIR!, 'dock-'));
  const path = join(directory, 's');
  const label = { 'com.docker.compose.project': 'demo' };
  const id = 'a'.repeat(64);
  const otherIds = ['b'.repeat(64), 'c'.repeat(64)];
  const calls: string[] = [];
  const fixtures = new Map<string, unknown>([
    ['/containers/json?all=1', [
      { Id: id, Names: ['/web'], Labels: label, State: 'running', Status: 'Up 2 hours', Image: 'web:main',
        ImageID: 'sha256:web', Mounts: [{ Type: 'volume', Name: 'demo_data' }] },
      ...otherIds.map((Id, i) => ({ Id, Names: ['/standalone-' + i], State: 'exited',
        ImageID: 'sha256:web', Mounts: [{ Type: 'volume', Name: 'demo_data' }] })),
    ]],
    ['/images/json', [
      { Id: 'sha256:web', RepoTags: ['web:main'], Created: 100, Size: 80 },
      { Id: 'sha256:unused', RepoTags: null, Created: 200, Size: 60 },
    ]],
    ['/volumes', { Volumes: [{ Name: 'demo_data', Labels: label }] }],
    ['/system/df?verbose=true', {
      LayersSize: 110, Images: [
        { Id: 'sha256:web', Containers: 1, Size: 80, SharedSize: 30 },
        { Id: 'sha256:unused', Containers: 0, Size: 60, SharedSize: 30 },
      ],
      Volumes: [{ Name: 'demo_data', UsageData: { Size: 12, RefCount: 1 } }], BuildCache: [{ ID: 'cache-1', Size: 3, Type: 'regular', Description: 'layer', LastUsedAt: '2026-12-01T00:00:00Z' }],
    }],
    ['/containers/' + id + '/json', {
      State: { StartedAt: '2026-12-05T00:00:00.123456789Z', Health: { Status: 'healthy' } },
      Config: { Env: ['PRIVATE=fixture'] },
    }],
    ...otherIds.map((value): [string, unknown] => ['/containers/' + value + '/json', { State: {} }]),
    ['/containers/' + id + '/stats?stream=false', {
      cpu_stats: { cpu_usage: { total_usage: 10 }, system_cpu_usage: 100, online_cpus: 2 },
      precpu_stats: { cpu_usage: { total_usage: 5 }, system_cpu_usage: 50 },
      memory_stats: { usage: 70, limit: 128, stats: { inactive_file: 10 } },
    }],
  ]);
  const server = createServer((request, response) => {
    calls.push(request.method + ' ' + request.url);
    const fixture = fixtures.get(request.url ?? '');
    response.statusCode = request.method === 'GET' && fixture ? 200 : 404;
    response.end(JSON.stringify(fixture ?? {}));
  });
  const http = hub({ dockerSocket: path });
  try {
    await new Promise<void>((resolve, reject) => server.once('error', reject).listen(path, resolve));
    const values = await Promise.all([http.request('/docker'), http.request('/docker')]);
    const [result, second] = await Promise.all(values.map(response => response.json()));
    assert.deepEqual(second, result);
    assert.deepEqual(await (await http.request('/docker')).json(), result);
    assert.deepEqual(calls.sort(), [...fixtures.keys()].map(path => 'GET ' + path).sort());
    assert.equal(result.available, true);
    assert.equal(result.error, null);
    assert.deepEqual(result.totals, {
      containers_running: 1, containers_stopped: 2, memory_bytes: 60, images_bytes: 110,
      images_reclaimable_bytes: 60, volumes_bytes: 12, build_cache_bytes: 3,
    });
    assert.equal(result.projects.length, 2);
    assert.equal(result.projects[1].name, null);
    assert.equal(result.projects[1].containers.length, 2);
    assert.deepEqual(result.projects[0], {
      name: 'demo', compose: true, state: 'running', cpu_percent: 20, memory_bytes: 60, volumes_bytes: 12,
      containers: [{
        id, name: 'web', image: 'web:main', state: 'running', status: 'Up 2 hours', health: 'healthy',
        started_at_ms: Date.parse('2026-12-05T00:00:00.123Z'), cpu_percent: 20, memory_bytes: 60, memory_limit_bytes: 128,
      }],
    });
    assert.deepEqual(result.volumes, [{ name: 'demo_data', project: 'demo', size_bytes: 12, containers: ['standalone-0', 'standalone-1', 'web'] }]);
    assert.deepEqual(result.images.map((image: { containers: number }) => image.containers), [3, 0]);

    assert.deepEqual(result.images[0].tags, ['web:main']);
    assert.deepEqual(result.images[0].in_use_by, result.volumes[0].containers);
    assert.deepEqual(result.build_cache, { total_bytes: 3, reclaimable_bytes: 3, entries: [{
      id: 'cache-1', type: 'regular', description: 'layer', size_bytes: 3, in_use: false, shared: false,
      last_used_at_ms: Date.parse('2026-12-01T00:00:00Z'),
    }] });

    fixtures.set('/system/df?verbose=true', {
      ImageUsage: { TotalSize: 110, Reclaimable: 30 },
      VolumeUsage: { TotalSize: 12, Items: [{ Name: 'demo_data', UsageData: { Size: 12 } }] },
      BuildCacheUsage: { TotalSize: 3, Reclaimable: 1, Items: Array.from({ length: 260 }, (_, index) =>
        ({ ID: 'cache-' + index, Size: index, InUse: true, Shared: true })) },
    });
    const modern = hub({ dockerSocket: path });
    try {
      const current = await (await modern.request('/docker')).json();
      assert.deepEqual(current.totals, { ...result.totals, images_reclaimable_bytes: 30 });
      assert.deepEqual(current.volumes, result.volumes);
      assert.equal(current.build_cache.entries.length, 256);
      assert.equal(current.build_cache.entries[0].size_bytes, 259);
      assert.equal(current.build_cache.reclaimable_bytes, 1);
    } finally { await modern.close(); }
  } finally {
    await http.close();
    await new Promise<void>(resolve => server.close(() => resolve()));
    await rm(directory, { recursive: true, force: true });
  }
});

test('Docker reports a missing socket as an unavailable snapshot', async () => {
  const directory = await mkdtemp(join(process.env.TMPDIR!, 'dock-'));
  const http = hub({ dockerSocket: join(directory, 'missing') });
  try {
    const response = await http.request('/docker');
    assert.equal(response.status, 200);
    const result = await response.json();
    assert.equal(result.available, false);
    assert.equal(result.error, 'socket_missing');
    assert.deepEqual(result.projects, []);
  } finally {
    await http.close();
    await rm(directory, { recursive: true, force: true });
  }
});
