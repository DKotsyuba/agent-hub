/** Browser contracts for the versioned host disk and Docker projections. */
import { array, bool, count, matching, nullable, number, object, oneOf, optional, text } from '../../packages/domain/src/schema';
import { HubHttpError } from './client';

const absolutePath = matching(/^\/[^\0]*$/, 'absolute path');
const diskChild = object({
  name: text, path: absolutePath, size_bytes: count, files: count, modified_at_ms: nullable(count),
  hidden: bool, has_children: bool, access: oneOf('ok', 'denied', 'partial'),
});

/** Decodes one scanned directory. Allows absent access details from older collectors. */
export const decodeDiskTree = object({
  schema_version: oneOf(1), mount: absolutePath, total_bytes: count, used_bytes: count,
  scanned_at_ms: nullable(count), scanning: bool, scan_started_at_ms: nullable(count),
  path: absolutePath, size_bytes: count, files: count, children: array(diskChild), unreadable_bytes: count,
  access: optional(oneOf('ok', 'denied', 'partial')),
});

/** Decodes the accepted scan's start time in Unix milliseconds. */
export const decodeScan = object({ scan_started_at_ms: count });

const dockerContainer = object({
  id: text, name: text, image: text, state: text, status: text, health: nullable(text), started_at_ms: nullable(count),
  cpu_percent: nullable(number), memory_bytes: nullable(count), memory_limit_bytes: nullable(count),
});

const dockerBuildEntry = object({
  id: text, type: text, description: text, size_bytes: count, in_use: bool, shared: bool, last_used_at_ms: nullable(count),
});

const dockerTotals = object({
  containers_running: count, containers_stopped: count, memory_bytes: count, images_bytes: count,
  images_reclaimable_bytes: count, volumes_bytes: count, build_cache_bytes: count,
});

/** Decodes Docker usage, including the unavailable reply with absent inventory. */
export function decodeDocker(value: unknown) {
  const base = object({ schema_version: oneOf(1), observed_at_ms: count, available: bool, error: nullable(text) })(value);
  if (!base.available) return { ...base, available: false as const };
  const inventory = object({
    totals: dockerTotals,
    projects: array(object({
      name: nullable(text), compose: bool, state: text, cpu_percent: nullable(number), memory_bytes: nullable(count),
      volumes_bytes: nullable(count), containers: array(dockerContainer),
    })),
    images: array(object({
      reference: text, id: text, size_bytes: count, created_at_ms: nullable(count), containers: count, tags: array(text), in_use_by: array(text),
    })),
    volumes: array(object({ name: text, project: nullable(text), size_bytes: nullable(count), containers: array(text) })),
    build_cache: object({ total_bytes: count, reclaimable_bytes: count, entries: array(dockerBuildEntry) }),
  })(value);
  return { ...base, ...inventory, available: true as const };
}

/** A decoded scanned directory and its immediate entries. */
export type DiskTree = ReturnType<typeof decodeDiskTree>;

/** A decoded Docker inventory or unavailable observation. */
export type DockerSnapshot = ReturnType<typeof decodeDocker>;

/** Reads only same-origin System endpoints and distinguishes denied access from unavailability. */
export async function systemRequest<T>(path: string, decode: (value: unknown) => T, signal?: AbortSignal, scan = false) {
  const response = await fetch('/api/v1/system/' + path, { signal, cache: 'no-store', method: scan ? 'POST' : 'GET' });
  if (response.status === 401 || response.status === 403) throw new HubHttpError('System access denied', response.status);
  if (response.status !== (scan ? 202 : 200)) throw new HubHttpError('System source unavailable', response.status);
  return decode(await response.json());
}

/** What a Docker management action targets; the identity is the one the row showed, so the server can refuse a changed target. */
export interface DockerActionRequest {
  kind: 'container' | 'project' | 'image' | 'volume' | 'build_cache';
  op: 'start' | 'stop' | 'restart' | 'remove' | 'prune';
  /** Full container id, project name, bare image hex (no `sha256:`), volume name, or `*` for the build cache. */
  id: string;
  /** Image rows that share an id with other tags remove only this tag. */
  tag?: string;
}

/** Why the server refused an action; `detail` lists the containers or tags behind the refusal. */
export type DockerRefusal = { ok: false; error: string; detail: { containers: string[]; tags: string[] } };
/** The outcome of one action request; a project action reports one result per member container. */
export type DockerActionResult = { ok: true; results: { target: string; outcome: string }[]; reclaimed_bytes: number | null } | DockerRefusal;

const actionDone = object({ ok: oneOf(true), results: array(object({ target: text, outcome: text })), reclaimed_bytes: optional(count) });
const actionRefused = object({
  ok: oneOf(false), error: text, detail: optional(object({ containers: optional(array(text)), tags: optional(array(text)) })),
});

/** Request header that the server's mutation guard requires for Docker actions. */
export const DOCKER_ACTION_HEADER = 'x-agent-hub-docker';

/** The bare hex id the action endpoint expects for an image: the snapshot's `sha256:` prefix is dropped. */
export function bareImageId(id: string) {
  return id.replace(/^sha256:/, '');
}

/**
 * Sends one same-origin Docker action. A refusal or failed guard resolves with a stable error code and never with an upstream body;
 * only a transport failure throws.
 */
export async function dockerAction(request: DockerActionRequest, signal?: AbortSignal): Promise<DockerActionResult> {
  const body: Record<string, string> = { kind: request.kind, op: request.op, id: request.kind === 'image' ? bareImageId(request.id) : request.id };
  if (request.tag !== undefined) body.tag = request.tag;
  const response = await fetch('/api/v1/system/docker/action', {
    method: 'POST', signal, cache: 'no-store', headers: { 'content-type': 'application/json', [DOCKER_ACTION_HEADER]: '1' }, body: JSON.stringify(body),
  });
  const payload: unknown = await response.json().catch(() => null);
  if (response.ok) {
    try { const done = actionDone(payload); return { ok: true, results: done.results, reclaimed_bytes: done.reclaimed_bytes ?? null }; }
    catch { return refusal('invalid_projection'); }
  }
  try {
    const refused = actionRefused(payload);
    return refusal(refused.error, refused.detail?.containers, refused.detail?.tags);
  } catch { return refusal(response.status === 403 ? 'forbidden' : response.status === 400 ? 'invalid_request' : 'unavailable'); }
}

function refusal(error: string, containers: string[] = [], tags: string[] = []): DockerRefusal {
  return { ok: false, error, detail: { containers, tags } };
}
