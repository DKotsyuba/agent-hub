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
  name: text, image: text, state: text, status: text, health: nullable(text), started_at_ms: nullable(count),
  cpu_percent: nullable(number), memory_bytes: nullable(count), memory_limit_bytes: nullable(count),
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
    images: array(object({ reference: text, id: text, size_bytes: count, created_at_ms: nullable(count), containers: count })),
    volumes: array(object({ name: text, project: nullable(text), size_bytes: nullable(count), containers: array(text) })),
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
