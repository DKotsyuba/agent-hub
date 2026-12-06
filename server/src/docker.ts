/** Docker Engine inventory and guarded actions over the local Unix socket. */
import { request } from 'node:http';
import { HubError } from './errors.ts';

const SOCKET = '/var/run/docker.sock';
const CACHE_MS = 5_000;
const REQUEST_MS = 5_000;
const ACTION_MS = 60_000;
const HEX_ID = /^[a-f0-9]{12,64}$/;
const VOLUME_NAME = /^[A-Za-z0-9][A-Za-z0-9_.-]{0,254}$/;
const ACTIVE_STATES = ['running', 'restarting', 'paused'];
const INACTIVE_STATES = ['exited', 'created', 'dead'];
const REFRESH_MS = 20_000;
const BODY_LIMIT = 4 * 1024 * 1024;
const DETAIL_LIMIT = 64;
const STATS_CONCURRENCY = 4;
const COMPOSE = 'com.docker.compose.project';

/** Stable failures exposed to the web client. */
type DockerError = 'socket_missing' | 'permission_denied' | 'timeout' | 'engine_error';

/** Docker JSON object after checking its outer shape. */
type RecordValue = Record<string, unknown>;

/** Returns a Docker JSON object or an empty object for an absent optional field. */
function record(value: unknown): RecordValue {
  return value !== null && typeof value === 'object' && !Array.isArray(value) ? value as RecordValue : {};
}

/** Checks a list envelope and accepts null for legacy Docker df arrays. */
function list(value: unknown): RecordValue[] {
  if (value == null) return [];
  if (!Array.isArray(value) || value.some(item => item === null || typeof item !== 'object' || Array.isArray(item))) {
    throw new Error('Invalid Docker list');
  }
  return value;
}

/** Normalizes Docker sentinels (including -1) to an absent value. */
function number(value: unknown): number | null {
  return typeof value === 'number' && Number.isSafeInteger(value) && value >= 0 ? value : null;
}

/** Reads an optional producer string without coercion. */
function string(value: unknown): string {
  return typeof value === 'string' ? value : '';
}

/** Maps socket and deadline failures to the narrow browser contract. */
function errorCode(error: unknown): DockerError {
  const code = record(error).code;
  if (code === 'ENOENT') return 'socket_missing';
  if (code === 'EACCES' || code === 'EPERM') return 'permission_denied';
  if (code === 'ABORT_ERR' || code === 'ETIMEDOUT') return 'timeout';
  return 'engine_error';
}

/** Sends one bounded Unix socket request and retains only safe status information on errors. */
function exchange(socketPath: string, path: string, parent: AbortSignal,
  method: 'GET' | 'POST' | 'DELETE' = 'GET', timeout = REQUEST_MS): Promise<{ status: number; body: unknown }> {
  const signal = AbortSignal.any([parent, AbortSignal.timeout(timeout)]);
  return new Promise((resolve, reject) => {
    const req = request({ socketPath, path, method, agent: false, signal }, res => {
      res.on('error', reject);
      const status = res.statusCode ?? 0;
      if (status < 200 || status >= 300 || (method === 'GET' && status !== 200)) {
        reject(Object.assign(new Error('Docker request failed'), {
          status, code: status === 401 || status === 403 ? 'EACCES' : undefined,
        }));
        res.destroy();
        return;
      }
      const chunks: Buffer[] = [];
      let size = 0;
      res.on('data', (chunk: Buffer) => {
        size += chunk.length;
        if (size > BODY_LIMIT) {
          reject(new Error('Docker response exceeds budget'));
          res.destroy();
        } else chunks.push(chunk);
      });
      res.on('end', () => {
        try { resolve({ status, body: size === 0 && method !== 'GET' ? null : JSON.parse(Buffer.concat(chunks, size).toString('utf8')) }); }
        catch { reject(Object.assign(new Error('Invalid Docker response'), { status })); }
      });
    });
    req.on('error', reject);
    req.end();
  });
}

/** Reads a bounded JSON inventory response. */
async function get(socketPath: string, path: string, refresh: AbortSignal): Promise<unknown> {
  return (await exchange(socketPath, path, refresh)).body;
}

/** Keeps only valid RepoTags, excluding Docker's historical dangling-image placeholder. */
function imageTags(row: RecordValue): string[] {
  return Array.isArray(row.RepoTags)
    ? [...new Set(row.RepoTags.filter((tag): tag is string => typeof tag === 'string' && tag !== '<none>:<none>'))]
    : [];
}

/** Extracts the display name for inventory and live dependency refusals. */
function containerName(row: RecordValue): string {
  return string(Array.isArray(row.Names) ? row.Names[0] : null).replace(/^\//, '') || string(row.Id).slice(0, 12);
}

/** Matches a named-volume mount, including mounts held by stopped containers. */
function usesVolume(row: RecordValue, name: string): boolean {
  return list(row.Mounts).some(mount => mount.Type === 'volume' && mount.Name === name);
}

/** Projects Docker's cache entries and totals, which include entries beyond the display bound. */
function buildCache(df: RecordValue) {
  const summary = record(df.BuildCacheUsage);
  const entries = list(summary.Items ?? df.BuildCache).map(row => {
    const lastUsed = Date.parse(string(row.LastUsedAt));
    return {
      id: string(row.ID ?? row.Id), type: string(row.Type), description: string(row.Description),
      size_bytes: number(row.Size) ?? 0, in_use: row.InUse === true, shared: row.Shared === true,
      last_used_at_ms: Number.isFinite(lastUsed) && lastUsed > 0 ? lastUsed : null,
    };
  });
  return {
    total_bytes: number(summary.TotalSize) ?? entries.reduce((sum, row) => sum + row.size_bytes, 0),
    reclaimable_bytes: number(summary.Reclaimable)
      ?? entries.reduce((sum, row) => sum + (!row.in_use && !row.shared ? row.size_bytes : 0), 0),
    entries: entries.sort((a, b) => b.size_bytes - a.size_bytes).slice(0, 256),
  };
}

/** Docker CPU counters can exceed the exact integer range of a JavaScript number. */
function counter(value: unknown): number | null {
  return typeof value === 'number' && Number.isFinite(value) && value >= 0 ? value : null;
}

/** Container inspect fields retained by the Hub. */
type ContainerDetails = { started_at_ms: number | null; health: string | null };

/** Extracts the start and health fields immediately, discarding the rest of the inspect body. */
function details(payload: unknown): ContainerDetails {
  const state = record(record(payload).State);
  const started = Date.parse(string(state.StartedAt));
  const health = string(record(state.Health).Status);
  return {
    started_at_ms: Number.isFinite(started) && started > 0 ? started : null,
    health: ['starting', 'healthy', 'unhealthy'].includes(health) ? health : null,
  };
}

/** Converts one stats sample to CPU, working-set memory, and optional memory limit. */
function metrics(sample: unknown) {
  const stats = record(sample);
  const current = record(stats.cpu_stats);
  const prior = record(stats.precpu_stats);
  const cpu = counter(record(current.cpu_usage).total_usage);
  const previousCpu = counter(record(prior.cpu_usage).total_usage);
  const system = counter(current.system_cpu_usage);
  const previousSystem = counter(prior.system_cpu_usage);
  const perCpu = record(current.cpu_usage).percpu_usage;
  const cores = number(current.online_cpus) ?? (Array.isArray(perCpu) ? perCpu.length : 0);
  const cpu_percent = cpu !== null && previousCpu !== null && system !== null && previousSystem !== null
    && previousSystem > 0 && system > previousSystem && cpu >= previousCpu && cores > 0
    ? (cpu - previousCpu) / (system - previousSystem) * cores * 100 : null;
  const memory = record(stats.memory_stats);
  const usage = number(memory.usage);
  const cache = number(record(memory.stats).total_inactive_file) ?? number(record(memory.stats).inactive_file) ?? 0;
  return {
    cpu_percent, memory_bytes: usage === null ? null : usage - (cache <= usage ? cache : 0),
    memory_limit_bytes: number(memory.limit),
  };
}

/** Projects containers, images and volumes and computes Docker-wide and project totals. */
function project(containers: RecordValue[], imageRows: RecordValue[], volumeRows: RecordValue[],
  df: RecordValue, samples: Map<string, ReturnType<typeof metrics>>, inspected: Map<string, ContainerDetails>) {
  const imageUsage = record(df.ImageUsage);
  const volumeUsage = record(df.VolumeUsage);
  const build_cache = buildCache(df);
  const imageDf = new Map(list(imageUsage.Items ?? df.Images).map(row => [string(row.Id), row]));
  const volumeDf = new Map(list(volumeUsage.Items ?? df.Volumes).map(row => [string(row.Name), row]));
  const mounts = new Map<string, Set<string>>();
  const imageUsers = new Map<string, string[]>();
  const groups = new Map<string | null, ReturnType<typeof container>[]>();

  /** Keeps only public container summary fields and sampled usage. */
  function container(row: RecordValue) {
    const id = string(row.Id);
    const status = string(row.Status);
    const health = /\((healthy|unhealthy|health: starting)\)(?:\s|$)/.exec(status)?.[1];
    return {
      id, name: containerName(row), image: string(row.Image),
      state: string(row.State), status,
      health: inspected.get(id)?.health ?? (health === 'health: starting' ? 'starting' : health ?? null),
      started_at_ms: inspected.get(id)?.started_at_ms ?? null,
      ...(samples.get(id) ?? metrics(null)),
    };
  }

  for (const row of containers) {
    const entry = container(row);
    const name = string(record(row.Labels)[COMPOSE]) || null;
    const group = groups.get(name) ?? [];
    group.push(entry);
    groups.set(name, group);
    const imageId = string(row.ImageID);
    const users = imageUsers.get(imageId) ?? [];
    users.push(entry.name);
    imageUsers.set(imageId, users);
    for (const mount of list(row.Mounts)) {
      if (mount.Type !== 'volume' || typeof mount.Name !== 'string') continue;
      const usedBy = mounts.get(mount.Name) ?? new Set<string>();
      usedBy.add(entry.name);
      mounts.set(mount.Name, usedBy);
    }
  }

  const volumes = volumeRows.map(row => {
    const name = string(row.Name);
    return {
      name, project: string(record(row.Labels)[COMPOSE]) || null,
      size_bytes: number(record(volumeDf.get(name)?.UsageData).Size) ?? 0,
      containers: [...(mounts.get(name) ?? [])].sort(),
    };
  });
  const volumeSizes = new Map<string | null, number>();
  for (const volume of volumes) {
    volumeSizes.set(volume.project, (volumeSizes.get(volume.project) ?? 0) + volume.size_bytes);
  }
  const projects = [...groups].map(([name, members]) => {
    const active = members.filter(row => row.state === 'running').length;
    return {
      name, compose: name !== null, state: active === 0 ? 'stopped' : active === members.length ? 'running' : 'partial',
      cpu_percent: members.reduce((sum, row) => sum + (row.cpu_percent ?? 0), 0),
      memory_bytes: members.reduce((sum, row) => sum + (row.memory_bytes ?? 0), 0),
      volumes_bytes: volumeSizes.get(name) ?? 0, containers: members,
    };
  });
  const images = imageRows.map(row => {
    const id = string(row.Id);
    const tags = imageTags(row);
    const in_use_by = [...new Set(imageUsers.get(id))].sort();
    return {
      reference: tags[0] || id, id, tags, in_use_by,
      size_bytes: number(row.Size) ?? 0, created_at_ms: (number(row.Created) ?? 0) * 1_000,
      containers: imageUsers.get(id)?.length ?? number(imageDf.get(id)?.Containers) ?? 0,
    };
  });
  const imagesBytes = number(imageUsage.TotalSize) ?? number(df.LayersSize) ?? 0;
  let activeImageBytes = 0;
  let inactiveImages = 0;
  for (const [id, row] of imageDf) {
    if ((imageUsers.get(id)?.length ?? number(row.Containers) ?? 0) > 0) {
      const size = number(row.Size);
      const shared = number(row.SharedSize);
      if (size !== null && shared !== null) activeImageBytes += Math.max(0, size - shared);
    } else inactiveImages++;
  }
  const containers_running = containers.filter(row => row.State === 'running').length;
  return {
    totals: {
      containers_running, containers_stopped: containers.length - containers_running,
      memory_bytes: projects.reduce((sum, row) => sum + row.memory_bytes, 0),
      images_bytes: imagesBytes,
      images_reclaimable_bytes: number(imageUsage.Reclaimable)
        ?? (inactiveImages > 0 ? Math.max(0, imagesBytes - activeImageBytes) : 0),
      volumes_bytes: number(volumeUsage.TotalSize) ?? volumes.reduce((sum, row) => sum + row.size_bytes, 0),
      build_cache_bytes: build_cache.total_bytes,
    },
    projects, images, volumes, build_cache,
  };
}

/** Allowed container operations, reused for Compose project members. */
type ContainerOp = 'start' | 'stop' | 'restart' | 'remove';

/** A validated action with a literal identity and no engine parameters. */
type DockerAction =
  | { kind: 'container'; op: ContainerOp; id: string }
  | { kind: 'project'; op: Exclude<ContainerOp, 'remove'>; id: string }
  | { kind: 'image'; op: 'remove'; id: string; tag?: string }
  | { kind: 'volume'; op: 'remove'; id: string }
  | { kind: 'build_cache'; op: 'prune'; id: '*' };

/** Validates exact request keys, the operation allowlist and the identity format. */
export function dockerAction(value: unknown): DockerAction {
  const { kind, op, id, tag } = record(value);
  const allowTag = kind === 'image' && op === 'remove';
  if (typeof id !== 'string' || Object.keys(record(value)).some(key =>
    !['kind', 'op', 'id'].includes(key) && !(allowTag && key === 'tag'))) throw new HubError('invalid_request');
  if (kind === 'container' && HEX_ID.test(id) && (op === 'start' || op === 'stop' || op === 'restart' || op === 'remove')) {
    return { kind, op, id };
  }
  if (kind === 'project' && id.trim() && (op === 'start' || op === 'stop' || op === 'restart')) return { kind, op, id };
  if (kind === 'image' && op === 'remove' && HEX_ID.test(id) && (tag === undefined || typeof tag === 'string' && tag.length > 0)) {
    return { kind, op, id, tag };
  }
  if (kind === 'volume' && op === 'remove' && VOLUME_NAME.test(id)) return { kind, op, id };
  if (kind === 'build_cache' && op === 'prune' && id === '*') return { kind, op, id };
  throw new HubError('invalid_request');
}

/** Public conflicts carry only current Docker names and tags when relevant. */
type RefusalCode = 'in_use' | 'multiple_tags' | 'state_changed' | 'not_found' | 'busy' | 'engine_conflict';

/** An action refusal with optional live context for the client. */
class Refusal extends Error {
  /** Creates a safe conflict without retaining the Docker response body. */
  constructor(readonly code: RefusalCode, readonly detail: { containers?: string[]; tags?: string[] } = {}) {
    super(code);
  }
}

/** Maps Docker statuses and local checks to a stable outcome for HTTP and journal use. */
function refusal(error: unknown): Refusal | undefined {
  if (error instanceof Refusal) return error;
  switch (record(error).status) {
    case 304: return new Refusal('state_changed');
    case 404: return new Refusal('not_found');
    case 409: return new Refusal('engine_conflict');
  }
}

/** Captures a Docker HTTP failure in the journal without retaining the response body. */
function recordStatus(error: unknown, statuses: number[]) {
  const status = number(record(error).status);
  if (status !== null) statuses.push(status);
}

/** One result per operated target, including independent refusals in a project. */
type ActionResult = { target: string; outcome: 'done' | RefusalCode | 'source_unavailable' };

/** Owns the inventory cache, per-target action locks and socket request cancellation. */
export function createDocker(socketPath = SOCKET) {
  const shutdown = new AbortController();
  const empty = project([], [], [], {}, new Map(), new Map());
  let cached: Awaited<ReturnType<typeof collect>> | undefined;
  let pending: ReturnType<typeof collect> | undefined;
  const refreshes = new Set<ReturnType<typeof collect>>();
  const locked = new Set<string>();

  /** Reads the complete live container list, including stopped dependents. */
  async function liveContainers() {
    const rows = await get(socketPath, '/containers/json?all=1', shutdown.signal);
    if (!Array.isArray(rows)) throw new Error('Invalid live Docker inventory');
    return list(rows);
  }

  /** Sends a fixed Docker mutation and records its status for the enclosing action. */
  async function mutate(method: 'POST' | 'DELETE', path: string, statuses: number[]) {
    const result = await exchange(socketPath, path, shutdown.signal, method, ACTION_MS);
    statuses.push(result.status);
    return result.body;
  }

  /** Rechecks container identity, project membership and state immediately before mutation. */
  async function operateContainer(id: string, op: ContainerOp, statuses: number[], projectName?: string) {
    const row = (await liveContainers()).find(row => row.Id === id);
    if (!row) throw new Refusal('not_found');
    if (projectName !== undefined && record(row.Labels)[COMPOSE] !== projectName) throw new Refusal('state_changed');
    const state = string(row.State);
    if (op !== 'restart' && !ACTIVE_STATES.includes(state) && !INACTIVE_STATES.includes(state)) throw new Refusal('state_changed');
    if ((op === 'start' && state === 'running') || (op === 'stop' && !ACTIVE_STATES.includes(state))
      || (op === 'remove' && ACTIVE_STATES.includes(state))) throw new Refusal('state_changed');
    const path = '/containers/' + id;
    if (op === 'remove') await mutate('DELETE', path + '?v=false&force=false', statuses);
    else await mutate('POST', path + '/' + op + (op === 'start' ? '' : '?t=10'), statuses);
  }

  /** Attempts project members sequentially and acquires the same locks as direct container actions. */
  async function operateProject(input: Extract<DockerAction, { kind: 'project' }>, statuses: number[]) {
    const members = (await liveContainers()).filter(row => record(row.Labels)[COMPOSE] === input.id);
    if (!members.length) throw new Refusal('not_found');
    const results: ActionResult[] = [];
    for (const row of members) {
      const target = string(row.Id);
      const key = 'container:' + target;
      if (locked.has(key)) {
        results.push({ target, outcome: 'busy' });
        continue;
      }
      locked.add(key);
      try {
        if (!HEX_ID.test(target)) throw new Refusal('state_changed');
        await operateContainer(target, input.op, statuses, input.id);
        results.push({ target, outcome: 'done' });
      } catch (error) {
        recordStatus(error, statuses);
        results.push({ target, outcome: refusal(error)?.code ?? 'source_unavailable' });
      } finally {
        locked.delete(key);
      }
    }
    return results;
  }

  /** Rechecks stopped and running dependents and resolves removals to verified identities. */
  async function removeResource(input: Extract<DockerAction, { kind: 'image' | 'volume' }>, statuses: number[]) {
    if (input.kind === 'volume') {
      const path = '/volumes/' + input.id;
      const volume = record(await get(socketPath, path, shutdown.signal));
      if (volume.Name !== input.id) throw new Refusal('not_found');
      const containers = (await liveContainers()).filter(row => usesVolume(row, input.id)).map(containerName).sort();
      if (containers.length) throw new Refusal('in_use', { containers });
      await mutate('DELETE', path + '?force=false', statuses);
      return;
    }
    const rows = await get(socketPath, '/images/json', shutdown.signal);
    if (!Array.isArray(rows)) throw new Error('Invalid live Docker inventory');
    const image = list(rows).find(row => row.Id === 'sha256:' + input.id || row.Id === input.id);
    if (!image) throw new Refusal('not_found');
    const containers = (await liveContainers()).filter(row => row.ImageID === image.Id).map(containerName).sort();
    if (containers.length) throw new Refusal('in_use', { containers });
    const tags = imageTags(image);
    if (tags.length > 1 && input.tag === undefined) throw new Refusal('multiple_tags', { tags });
    if (input.tag !== undefined && (tags.length < 2 || !tags.includes(input.tag))) throw new Refusal('state_changed', { tags });
    const identity = encodeURIComponent(input.tag ?? string(image.Id));
    await mutate('DELETE', '/images/' + identity + '?force=false&noprune=false', statuses);
  }

  /** Executes a validated action, invalidates the inventory and logs exactly one journal record. */
  async function act(input: DockerAction) {
    const key = input.kind + ':' + input.id;
    const statuses: number[] = [];
    let acquired = false;
    let outcome: string = 'source_unavailable';
    try {
      if (locked.has(key)) throw new Refusal('busy');
      locked.add(key);
      acquired = true;
      if (input.kind === 'project') {
        const results = await operateProject(input, statuses);
        outcome = results.every(result => result.outcome === 'done') ? 'done'
          : results.some(result => result.outcome === 'done') ? 'partial' : 'refused';
        return { ok: true as const, results };
      }
      let reclaimed: number | null = null;
      if (input.kind === 'container') await operateContainer(input.id, input.op, statuses);
      else if (input.kind === 'build_cache') {
        reclaimed = number(record(await mutate('POST', '/build/prune', statuses)).SpaceReclaimed);
      } else await removeResource(input, statuses);
      outcome = 'done';
      return { ok: true as const, results: [{ target: input.id, outcome: 'done' as const }],
        ...(reclaimed === null ? {} : { reclaimed_bytes: reclaimed }) };
    } catch (error) {
      recordStatus(error, statuses);
      const conflict = refusal(error);
      if (!conflict) throw new HubError('source_unavailable');
      outcome = conflict.code;
      return { ok: false as const, error: conflict.code, detail: conflict.detail };
    } finally {
      if (acquired) {
        cached = undefined;
        pending = undefined;
        locked.delete(key);
      }
      console.log(JSON.stringify({ event: 'docker_action', action: input.op, kind: input.kind, target: input.id,
        outcome, docker_status: input.kind === 'project' ? statuses : statuses.at(-1) ?? null }));
    }
  }

  /** Refreshes inventory and reads details for up to 64 containers with four requests in flight. */
  async function collect() {
    const refresh = AbortSignal.any([shutdown.signal, AbortSignal.timeout(REFRESH_MS)]);
    try {
      const inventory = await Promise.allSettled([
        get(socketPath, '/containers/json?all=1', refresh), get(socketPath, '/images/json', refresh),
        get(socketPath, '/system/df?verbose=true', refresh), get(socketPath, '/volumes', refresh),
      ]);
      const [containersRaw, imagesRaw, dfRaw, volumesRaw] = inventory.map(read => {
        if (read.status === 'rejected') throw read.reason;
        return read.value;
      });
      if (!Array.isArray(containersRaw) || !Array.isArray(imagesRaw) || !Object.keys(record(dfRaw)).length
        || !Object.hasOwn(record(volumesRaw), 'Volumes')) throw new Error('Invalid Docker inventory');
      const containers = list(containersRaw);
      const selected = containers.filter(row => /^[a-f0-9]{64}$/.test(string(row.Id)))
        .sort((a, b) => Number(b.State === 'running') - Number(a.State === 'running')).slice(0, DETAIL_LIMIT);
      const samples = new Map<string, ReturnType<typeof metrics>>();
      const inspected = new Map<string, ContainerDetails>();
      let index = 0;
      /** Takes the next container until the shared refresh expires. */
      async function sample(): Promise<void> {
        while (!refresh.aborted && index < selected.length) {
          const row = selected[index++];
          const id = string(row.Id);
          const base = '/containers/' + id;
          try { inspected.set(id, details(await get(socketPath, base + '/json', refresh))); }
          catch { /* A removed or slow container has unavailable inspect fields. */ }
          if (row.State !== 'running' || refresh.aborted) continue;
          try { samples.set(id, metrics(await get(socketPath, base + '/stats?stream=false', refresh))); }
          catch { /* A stopped or slow container has unavailable sample fields. */ }
        }
      }
      await Promise.all(Array.from({ length: Math.min(STATS_CONCURRENCY, selected.length) }, sample));
      const data = project(containers, list(imagesRaw), list(record(volumesRaw).Volumes), record(dfRaw), samples, inspected);
      if (Buffer.byteLength(JSON.stringify(data)) > BODY_LIMIT) throw new Error('Docker inventory exceeds budget');
      return { schema_version: 1, observed_at_ms: Date.now(), available: true, error: null, ...data };
    } catch (error) {
      return { schema_version: 1, observed_at_ms: Date.now(), available: false, error: errorCode(error), ...empty };
    }
  }

  /** Shares in-flight work and returns fresh cached success or failure. */
  async function read() {
    if (cached && Date.now() - cached.observed_at_ms < CACHE_MS) return cached;
    if (pending) return pending;
    const refresh = collect().then(result => {
      if (pending === refresh) cached = result;
      return result;
    }).finally(() => {
      if (pending === refresh) pending = undefined;
      refreshes.delete(refresh);
    });
    refreshes.add(refresh);
    pending = refresh;
    return refresh;
  }

  /** Aborts outstanding socket requests and waits for their refresh to settle. */
  async function close(): Promise<void> {
    shutdown.abort();
    await Promise.all(refreshes);
  }

  return { read, act, close };
}
