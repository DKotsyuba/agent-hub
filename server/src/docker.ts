/** Read-only Docker Engine inventory over the local Unix socket. */
import { request } from 'node:http';

const SOCKET = '/var/run/docker.sock';
const CACHE_MS = 5_000;
const REQUEST_MS = 5_000;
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

/** Sends one bounded GET and never follows a redirect or forwards producer errors. */
function get(socketPath: string, path: string, refresh: AbortSignal): Promise<unknown> {
  const signal = AbortSignal.any([refresh, AbortSignal.timeout(REQUEST_MS)]);
  return new Promise((resolve, reject) => {
    const req = request({ socketPath, path, method: 'GET', agent: false, signal }, res => {
      res.on('error', reject);
      if (res.statusCode !== 200) {
        reject(Object.assign(new Error('Docker request failed'), {
          code: res.statusCode === 401 || res.statusCode === 403 ? 'EACCES' : undefined,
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
        try { resolve(JSON.parse(Buffer.concat(chunks, size).toString('utf8'))); }
        catch (error) { reject(error); }
      });
    });
    req.on('error', reject);
    req.end();
  });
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
  const buildUsage = record(df.BuildCacheUsage);
  const imageDf = new Map(list(imageUsage.Items ?? df.Images).map(row => [string(row.Id), row]));
  const volumeDf = new Map(list(volumeUsage.Items ?? df.Volumes).map(row => [string(row.Name), row]));
  const mounts = new Map<string, Set<string>>();
  const imageCounts = new Map<string, number>();
  const groups = new Map<string | null, ReturnType<typeof container>[]>();

  /** Keeps only public container summary fields and sampled usage. */
  function container(row: RecordValue) {
    const id = string(row.Id);
    const names = Array.isArray(row.Names) ? row.Names : [];
    const status = string(row.Status);
    const health = /\((healthy|unhealthy|health: starting)\)(?:\s|$)/.exec(status)?.[1];
    return {
      name: string(names[0]).replace(/^\//, '') || id.slice(0, 12), image: string(row.Image),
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
    imageCounts.set(imageId, (imageCounts.get(imageId) ?? 0) + 1);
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
    const refs = Array.isArray(row.RepoTags) ? row.RepoTags : [];
    const reference = refs.find(ref => typeof ref === 'string' && ref !== '<none>:<none>');
    return {
      reference: string(reference) || id, id,
      size_bytes: number(row.Size) ?? 0, created_at_ms: (number(row.Created) ?? 0) * 1_000,
      containers: imageCounts.get(id) ?? number(imageDf.get(id)?.Containers) ?? 0,
    };
  });
  const imagesBytes = number(imageUsage.TotalSize) ?? number(df.LayersSize) ?? 0;
  let activeImageBytes = 0;
  let inactiveImages = 0;
  for (const [id, row] of imageDf) {
    if ((imageCounts.get(id) ?? number(row.Containers) ?? 0) > 0) {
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
      build_cache_bytes: number(buildUsage.TotalSize)
        ?? list(df.BuildCache).reduce((sum, row) => sum + (number(row.Size) ?? 0), 0),
    },
    projects, images, volumes,
  };
}

/** Caches one shared refresh for five seconds and owns its cancellation at shutdown. */
export function createDocker(socketPath = SOCKET) {
  const shutdown = new AbortController();
  const empty = project([], [], [], {}, new Map(), new Map());
  let cached: Awaited<ReturnType<typeof collect>> | undefined;
  let pending: ReturnType<typeof collect> | undefined;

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
    pending ??= collect().then(result => cached = result).finally(() => { pending = undefined; });
    return pending;
  }

  /** Aborts outstanding socket requests and waits for their refresh to settle. */
  async function close(): Promise<void> {
    shutdown.abort();
    await pending;
  }

  return { read, close };
}
