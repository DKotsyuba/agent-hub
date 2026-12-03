/** System route: observer projection, agent attribution, selection, sample reuse and unsupported platforms. */
import assert from 'node:assert/strict';
import test from 'node:test';
import { API_RESPONSES } from '@agent-hub/domain';
import fixture from '../../packages/client/fixtures/run-processes-v1.json';
import { createHttp } from '../src/http.ts';
import type { NativeResponse, ObservationClient, ObserverResource } from '../src/observer.ts';

const now = 1_730_000_000_000;
const own = process.getuid?.() ?? 1000;

/** Wraps a fake payload in the native protocol. */
function envelope(resource: ObserverResource, data: unknown, outcome: NativeResponse['outcome'] = 'ok'): NativeResponse {
  return { schema_version: 1, source: resource.split('.')[0], resource, observed_at_ms: now, data, outcome,
    error: data === null ? { code: 'synthetic', message: 'private' } : null };
}

/** Raw observer row with defaults. */
function row(pid: number, ppid: number, comm: string, command: string | null, extra: Record<string, unknown> = {}) {
  return { pid, ppid, uid: 0, user: 'root', comm, command_line: command, state: 'S', threads: 1, rss_bytes: 1024 * 1024,
    cpu_percent: 0, cpu_time_ms: 1000, started_at_ms: now - 60_000, ...extra };
}

/** The observer's raw sample: an agent harness (913 per the Run fixture), its child and unrelated processes. */
const SAMPLE = {
  version: 1, sampled_at_ms: now, interval_ms: 1004, boot_time_ms: now - 86_400_000, cpu_count: 8,
  cpu: { user: 20, nice: 1, system: 5, idle: 72, iowait: 1, irq: 0.5, softirq: 0.5, steal: 0 },
  load: [1.5, 1.25, 1],
  memory: { total_bytes: 16e9, free_bytes: 2e9, available_bytes: 10e9, cached_bytes: 5e9, buffers_bytes: 1e9, swap_total_bytes: 4e9, swap_free_bytes: 3e9 },
  disk: { mount_point: '/', total_bytes: 500e9, used_bytes: 250e9, available_bytes: 200e9 }, disks: [],
  process_count: 5, thread_count: 40, complete: true,
  processes: [
    row(1, 0, 'systemd', '/sbin/init'),
    row(900, 1, 'node', 'node /home/u/agent-hub/server/src/main.ts', { uid: own, user: 'me', cpu_percent: 2.5, rss_bytes: 300e6 }),
    row(913, 900, 'cargo', 'cargo test', { uid: own, user: 'me', cpu_percent: 50, started_at_ms: fixture.snapshot.items[0].started_at_ms }),
    row(914, 913, 'rustc', 'rustc --edition=2024 src/main.rs', { uid: own, user: 'me', cpu_percent: 180.25, threads: 9 }),
    row(2000, 1, 'kworker/1:0', null, { state: 'I' }),
  ],
};

/** Fakes the observer: system sample, active Run inventory and the fixture agent's process list. */
function producer(mode: { system: 'ok' | 'incompatible'; reads: string[]; run?: 'denied' }): ObservationClient {
  const agent = { agent_id: fixture.snapshot.agent_id, sequence: fixture.snapshot.sequence, status: 'running', name: 'hub-sysmon', model: 'opus', runtime: 'claude', observed_at: now / 1000 };
  return {
    async close() {},
    async read(resource, params) {
      mode.reads.push(resource);
      switch (resource) {
        case 'system.processes':
          assert.deepEqual(params, {});
          return mode.system === 'ok' ? envelope(resource, SAMPLE) : envelope(resource, null, 'incompatible');
        case 'run.agents': return envelope(resource, {
          items: [agent], offset: 0, limit: 200, total: 1, next_offset: null, complete: true, revision: 1, observed_at: agent.observed_at,
        });
        case 'run.processes':
          assert.deepEqual(params, { agent_id: agent.agent_id, sequence: agent.sequence, limit: 64 });
          if (mode.run === 'denied') return { ...envelope(resource, null, 'incompatible'), error: { code: 'run_process_denied', message: 'private' } };
          return envelope(resource, fixture.snapshot);
        default: throw new Error('unexpected observation: ' + resource);
      }
    },
  };
}

/** Reads and decodes one System response. */
async function get(http: ReturnType<typeof createHttp>, query = '') {
  const response = await http.fetch(new Request('http://hub.test/api/v1/system' + query, { headers: { host: 'hub.test' } }));
  assert.equal(response.status, 200, await response.clone().text());
  return API_RESPONSES.system(await response.json());
}

test('the system route projects totals, names, agent attribution and the default CPU order', async () => {
  const reads: string[] = [];
  const http = createHttp(producer({ system: 'ok', reads }), { localHost: 'hub.test', release: 'test', webRoot: '/nonexistent' });
  try {
    const result = await get(http);
    const data = result.data!;
    assert.equal(result.observations[0].source, 'system');
    assert.deepEqual(data.cpu, { user: 21, system: 6, idle: 72, iowait: 1, steal: 0 });
    assert.deepEqual(data.load, [1.5, 1.25, 1]);
    assert.equal(data.memory.usedBytes, 6e9);
    assert.equal(data.memory.cachedBytes, 6e9);
    assert.equal(data.memory.swapUsedBytes, 1e9);
    assert.deepEqual(data.disk, { mountPoint: '/', totalBytes: 500e9, usedBytes: 250e9, availableBytes: 200e9 });
    assert.deepEqual(data.disks, []);
    assert.equal(data.ownUid, own);
    assert.equal(data.agents, 'ok');
    assert.deepEqual(data.items.map(item => item.pid), [914, 913, 900, 1, 2000]);
    const [rustc, cargo, node] = data.items;
    assert.deepEqual(cargo.agent, { id: fixture.snapshot.agent_id, name: 'hub-sysmon', model: 'opus', runtime: 'claude', via: 'process' });
    assert.equal(rustc.agent?.via, 'descendant');
    assert.equal(node.agent, null);
    assert.equal(node.name, 'node · agent-hub server');
    assert.equal(data.items.at(-1)!.state, 'idle');
    assert.equal(data.agentProcessCount, 2);

    const sorted = await get(http, '?sort=memory&dir=desc&filter=mine&limit=2');
    assert.deepEqual(sorted.data!.items.map(item => item.pid), [900, 913]);
    assert.equal(sorted.data!.matched, 3);
    assert.deepEqual((await get(http, '?filter=agents&sort=pid&dir=asc')).data!.items.map(item => item.pid), [913, 914]);
    assert.deepEqual((await get(http, '?q=hub-sys')).data!.items.map(item => item.pid), [914, 913]);
    assert.deepEqual((await get(http, '?q=2000')).data!.items.map(item => item.pid), [2000]);
    // Selection changes within the reuse window answer from the same sample and attribution.
    assert.equal(reads.filter(read => read === 'system.processes').length, 1);
    assert.equal(reads.filter(read => read === 'run.processes').length, 1);
    const invalid = await http.fetch(new Request('http://hub.test/api/v1/system?sort=bogus', { headers: { host: 'hub.test' } }));
    assert.equal(invalid.status, 400);
  } finally { await http.close(); }
});

test('an unsupported platform answers null data with an incompatible observation', async () => {
  const reads: string[] = [];
  const http = createHttp(producer({ system: 'incompatible', reads }), { localHost: 'hub.test', release: 'test', webRoot: '/nonexistent' });
  try {
    const result = await get(http);
    assert.equal(result.data, null);
    assert.equal(result.observations[0].outcome, 'incompatible');
  } finally { await http.close(); }
});

test('a Run that refuses the process view leaves agents empty and says so', async () => {
  const reads: string[] = [];
  const http = createHttp(producer({ system: 'ok', reads, run: 'denied' }), { localHost: 'hub.test', release: 'test', webRoot: '/nonexistent' });
  try {
    const data = (await get(http)).data!;
    assert.equal(data.agents, 'denied');
    assert.ok(data.items.every(item => item.agent === null));
    assert.equal(data.agentProcessCount, 0);
  } finally { await http.close(); }
});
