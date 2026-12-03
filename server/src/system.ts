/** Hub host System tab: one sampled process table, Agent Run attribution and a bounded, sorted selection. */
import type { Observation, SystemDisk, SystemProcess, SystemSnapshot } from '@agent-hub/domain';
import { runProcesses } from '../../packages/domain/src/processes.ts';
import { array, bool, count, nullable, number, object, oneOf, text, type Decoded, type Decoder } from '../../packages/domain/src/schema.ts';
import { attributeAgents, processName, processStateName, selectProcesses, type AgentProcessRoot } from '../../packages/view-model/src/index.ts';
import { activeStatus } from '../../src/live/protocol.ts';
import type { NativeResponse } from './observer.ts';
import { coverage, observed, type Input, type ReadContext } from './projection.ts';
import { runInventory } from './run.ts';

/** A sampled table is reused this long, so a sort, filter or "show more" answers without a new sample. */
const SNAPSHOT_REUSE_MS = 1_000;
/** Agent process lists are refreshed this often; new children are attributed meanwhile through the live process tree. */
const AGENTS_TTL_MS = 10_000;
/** A Run without the process view, or one that refuses this user, is asked again only this often. */
const AGENTS_REFUSED_TTL_MS = 60_000;
/** The first request waits this long for attribution before answering without it. */
const AGENTS_WAIT_MS = 3_000;
/** Most active agents whose process lists are read per refresh. */
const AGENT_LIMIT = 32;

/** The observer's raw `/proc` row. */
const rawProcess = object({
  pid: count, ppid: count, uid: nullable(count), user: nullable(text), comm: text, command_line: nullable(text),
  state: text, threads: count, rss_bytes: nullable(count), cpu_percent: number, cpu_time_ms: count, started_at_ms: nullable(count),
});

/** One mounted filesystem's space; `disks` lists real mounts other than the root filesystem, largest first. */
const rawDisk = object({ mount_point: text, total_bytes: count, used_bytes: count, available_bytes: count });

/** Accepts an absent or null field from an older observer without failing the whole snapshot. */
const optionalDisk = <T>(decode: Decoder<T>): Decoder<T | null> => (value, path = '$') => value == null ? null : decode(value, path);

/** The observer's raw `system.processes` payload. */
const rawSystem = object({
  version: oneOf(1), sampled_at_ms: count, interval_ms: count, cpu_count: count,
  cpu: object({ user: number, nice: number, system: number, idle: number, iowait: number, irq: number, softirq: number, steal: number }),
  load: nullable(array(number)),
  memory: object({
    total_bytes: count, free_bytes: count, available_bytes: count, cached_bytes: count, buffers_bytes: count,
    swap_total_bytes: count, swap_free_bytes: count,
  }),
  disk: optionalDisk(rawDisk), disks: optionalDisk(array(rawDisk)),
  process_count: count, thread_count: count, complete: bool, processes: array(rawProcess),
});

/** Renames one filesystem's space to the public shape; null stays null. */
function diskView(disk: Decoded<typeof rawDisk> | null): SystemDisk | null {
  return disk && { mountPoint: disk.mount_point, totalBytes: disk.total_bytes, usedBytes: disk.used_bytes, availableBytes: disk.available_bytes };
}

/** Attribution roots and how completely they were read. */
interface AgentState { roots: AgentProcessRoot[]; state: SystemSnapshot['agents'] }

/** Per-server cache shared by every System request. */
export interface SystemCache {
  /** Latest successful sample and its receipt time. */
  snapshot: { at: number; envelope: NativeResponse } | null;
  /** Latest attribution and its refresh time. */
  agents: (AgentState & { at: number }) | null;
  /** The running attribution refresh, if any. */
  refreshing: Promise<void> | null;
}

/** Creates an empty cache owned by one HTTP handler. */
export function systemCache(): SystemCache {
  return { snapshot: null, agents: null, refreshing: null };
}

/** Reads every active agent's Run process list; a failed agent only makes the result partial. */
async function readAgentRoots(ctx: ReadContext): Promise<AgentState> {
  const inventory = await runInventory(ctx, true);
  const agents = inventory.rows.filter(row => activeStatus(row.status)).slice(0, AGENT_LIMIT);
  const roots: AgentProcessRoot[] = [];
  let failed = 0;
  for (const agent of agents) {
    if (ctx.signal.aborted) throw new Error('aborted');
    const envelope = await ctx.read('run.processes', { agent_id: agent.id, sequence: agent.sequence, limit: 64 });
    if (envelope.outcome === 'incompatible') {
      return { roots, state: roots.length ? 'partial' : envelope.error?.code === 'run_process_denied' ? 'denied' : 'unsupported' };
    }
    try {
      const value = ctx.project(envelope, runProcesses);
      if (value.agent_id !== agent.id) throw new Error('mismatch');
      for (const item of value.items) {
        if (item.state === 'exited') continue;
        roots.push({ pid: item.pid, startedAtMs: item.started_at_ms, agent: { id: agent.id, name: agent.name, model: agent.model, runtime: agent.runtime } });
      }
    } catch { failed++; }
  }
  const complete = inventory.observation.coverage?.state !== 'partial' && agents.length === inventory.rows.filter(row => activeStatus(row.status)).length;
  return { roots, state: failed && failed === agents.length ? 'unavailable' : failed || !complete ? 'partial' : 'ok' };
}

/** Returns cached attribution, starting a refresh when it is old; only the first request waits, and only briefly. */
function agentRoots(ctx: ReadContext, cache: SystemCache): Promise<AgentState> {
  const ttl = cache.agents?.state === 'unsupported' || cache.agents?.state === 'denied' ? AGENTS_REFUSED_TTL_MS : AGENTS_TTL_MS;
  if (!cache.refreshing && (!cache.agents || Date.now() - cache.agents.at >= ttl)) {
    cache.refreshing = readAgentRoots(ctx).then(result => { cache.agents = { ...result, at: Date.now() }; }, () => {
      // A cancelled request leaves the old attribution in place for the next request to refresh.
      if (!ctx.signal.aborted) cache.agents = { roots: cache.agents?.roots ?? [], state: 'unavailable', at: Date.now() };
    }).finally(() => { cache.refreshing = null; });
  }
  if (cache.agents) return Promise.resolve(cache.agents);
  const pending = cache.refreshing;
  return new Promise(resolve => {
    const timer = setTimeout(() => resolve({ roots: [], state: 'unavailable' }), AGENTS_WAIT_MS);
    timer.unref?.();
    void pending?.then(() => { clearTimeout(timer); resolve(cache.agents ?? { roots: [], state: 'unavailable' }); });
  });
}

/** Reuses a just-taken sample or reads a new one. */
async function sample(ctx: ReadContext, cache: SystemCache): Promise<NativeResponse> {
  if (cache.snapshot && Date.now() - cache.snapshot.at < SNAPSHOT_REUSE_MS) return cache.snapshot.envelope;
  const envelope = await ctx.read('system.processes', {});
  if (envelope.outcome === 'ok' || envelope.outcome === 'partial') cache.snapshot = { at: Date.now(), envelope };
  return envelope;
}

/** Projects the host sample; an unsupported platform or failed read answers with null data and its outcome. */
export async function system(ctx: ReadContext, query: Input<'system'>, cache: SystemCache) {
  const attribution = agentRoots(ctx, cache);
  const envelope = await sample(ctx, cache);
  if (envelope.outcome !== 'ok' && envelope.outcome !== 'partial') {
    const observation: Observation = observed(envelope);
    return { data: null, observations: [observation] };
  }
  const raw = ctx.project(envelope, rawSystem);
  const agents = await attribution;
  const ownUid = typeof process.getuid === 'function' ? process.getuid() : null;
  const rows: SystemProcess[] = raw.processes.map(row => ({
    pid: row.pid, ppid: row.ppid, uid: row.uid, user: row.user,
    name: processName(row.comm, row.command_line), comm: row.comm, command: row.command_line,
    state: processStateName(row.state), threads: row.threads, memoryBytes: row.rss_bytes,
    cpuPercent: row.cpu_percent, cpuTimeMs: row.cpu_time_ms, startedAtMs: row.started_at_ms, agent: null,
  }));
  const owners = attributeAgents(rows, agents.roots);
  for (const row of rows) row.agent = owners.get(row.pid) ?? null;
  const { matched, items } = selectProcesses(rows, query, ownUid);
  const { cpu, memory } = raw;
  const load = raw.load?.length === 3 ? [raw.load[0], raw.load[1], raw.load[2]] as [number, number, number] : null;
  const data: SystemSnapshot = {
    sampledAtMs: raw.sampled_at_ms, intervalMs: raw.interval_ms, cpuCount: raw.cpu_count, ownUid,
    cpu: { user: cpu.user + cpu.nice, system: cpu.system + cpu.irq + cpu.softirq, idle: cpu.idle, iowait: cpu.iowait, steal: cpu.steal },
    load,
    memory: {
      totalBytes: memory.total_bytes, usedBytes: Math.max(0, memory.total_bytes - memory.available_bytes),
      cachedBytes: memory.cached_bytes + memory.buffers_bytes, freeBytes: memory.free_bytes, availableBytes: memory.available_bytes,
      swapTotalBytes: memory.swap_total_bytes, swapUsedBytes: Math.max(0, memory.swap_total_bytes - memory.swap_free_bytes),
    },
    disk: diskView(raw.disk), disks: (raw.disks ?? []).map(diskView).filter(disk => disk !== null),
    processCount: raw.process_count, threadCount: raw.thread_count, agentProcessCount: owners.size,
    complete: raw.complete, agents: agents.state, matched, items,
  };
  return { data, observations: [observed(envelope, raw.sampled_at_ms, coverage('current', raw.complete, 'snapshot'))] };
}
