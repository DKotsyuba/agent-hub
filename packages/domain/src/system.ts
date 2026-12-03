/** Hub host system monitor DTOs: one sampled process table with system totals. */
import { array, bool, count, invalid, nullable, number, object, oneOf, text, type Decoded, type Decoder } from './schema.ts';

/** Sortable process table columns. */
export const SYSTEM_SORTS = ['name', 'pid', 'ppid', 'user', 'cpu', 'time', 'threads', 'memory', 'state', 'started', 'agent'] as const;
/** Parses one sortable column. */
export const systemSort = oneOf(...SYSTEM_SORTS);
/** Quick filters: every process, the Hub server's own user, or Agent Run attributed processes. */
export const systemFilter = oneOf('all', 'mine', 'agents');
/** Sort direction. */
export const systemDirection = oneOf('asc', 'desc');
/** Returned row bounds; the client asks for more in steps of the default. */
export const SYSTEM_LIMITS = { default: 200, max: 2000 } as const;

/** Normalized scheduler state of one process. */
export const systemProcessState = oneOf('running', 'sleeping', 'disk', 'idle', 'stopped', 'zombie', 'other');

/** The Agent Run agent a process belongs to; `descendant` means through its process tree. */
export const systemAgent = object({
  id: text, name: nullable(text), model: nullable(text), runtime: nullable(text), via: oneOf('process', 'descendant'),
});

/** One process row. CPU is a share of one core over the sample window; 200 means two cores. */
export const systemProcess = object({
  pid: count, ppid: count, uid: nullable(count), user: nullable(text),
  name: text, comm: text, command: nullable(text), state: systemProcessState,
  threads: count, memoryBytes: nullable(count), cpuPercent: number, cpuTimeMs: count,
  startedAtMs: nullable(count), agent: nullable(systemAgent),
});

/** Exactly three load averages. */
const loadAverages: Decoder<[number, number, number]> = (value, path = '$') => {
  const values = array(number)(value, path);
  return values.length === 3 ? [values[0], values[1], values[2]] : invalid(path, 'three load averages');
};

/** Rejects an oversized table before rendering. */
const processRows: Decoder<Decoded<typeof systemProcess>[]> = (value, path = '$') =>
  Array.isArray(value) && value.length <= SYSTEM_LIMITS.max ? array(systemProcess)(value, path) : invalid(path, `at most ${SYSTEM_LIMITS.max} rows`);

/** Space on one mounted filesystem with `df` semantics: used includes reserved blocks, available is what ordinary users get. */
export const systemDisk = object({ mountPoint: text, totalBytes: count, usedBytes: count, availableBytes: count });

/** Decodes a field that may be absent: `null` when missing or null, so one unreadable source never hides the rest. */
const absentAsNull = <T>(decode: Decoder<T>): Decoder<T | null> => (value, path = '$') => value == null ? null : decode(value, path);

/** Whole-host totals with the selected, sorted and limited rows. CPU split percentages are of all cores. */
export const systemSnapshot = object({
  sampledAtMs: count, intervalMs: count, cpuCount: count, ownUid: nullable(count),
  cpu: object({ user: number, system: number, idle: number, iowait: number, steal: number }),
  load: nullable(loadAverages),
  memory: object({
    totalBytes: count, usedBytes: count, cachedBytes: count, freeBytes: count, availableBytes: count,
    swapTotalBytes: count, swapUsedBytes: count,
  }),
  /** Root filesystem (`/`) space, or null where it could not be read. */
  disk: absentAsNull(systemDisk),
  /** Other real block-device mounts, largest first; empty when there are none. */
  disks: absentAsNull(array(systemDisk)),
  processCount: count, threadCount: count, agentProcessCount: count, complete: bool,
  /** Agent attribution state: an unavailable, unsupported or denying Run leaves every agent empty. */
  agents: oneOf('ok', 'partial', 'unavailable', 'unsupported', 'denied'),
  matched: count, items: processRows,
});

/** One sampled process. */
export type SystemProcess = Decoded<typeof systemProcess>;
/** Agent attribution of a process. */
export type SystemAgent = Decoded<typeof systemAgent>;
/** Space on one mounted filesystem. */
export type SystemDisk = Decoded<typeof systemDisk>;
/** Host totals and selected rows. */
export type SystemSnapshot = Decoded<typeof systemSnapshot>;
/** A sortable column. */
export type SystemSort = Decoded<typeof systemSort>;
/** A quick filter. */
export type SystemFilter = Decoded<typeof systemFilter>;
/** A sort direction. */
export type SystemDirection = Decoded<typeof systemDirection>;
