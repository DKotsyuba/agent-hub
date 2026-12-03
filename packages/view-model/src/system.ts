/** Framework-free System tab model: readable process names, agent attribution, sorting and filtering. */
import type { SystemAgent, SystemDirection, SystemFilter, SystemProcess, SystemSort } from '../../domain/src/index.ts';

/** Kernel `comm` values are cut at 15 bytes; a name this long may be truncated. */
const COMM_LIMIT = 15;
/** Longest readable name before an ellipsis. */
const NAME_LIMIT = 48;

/** Interpreters and launchers whose own name says little about the program they run. */
const GENERIC = /^(?:node(?:js)?|bun|deno|python[0-9.]*|pypy[0-9.]*|ruby[0-9.]*|perl[0-9.]*|php[0-9.]*|java|sh|bash|dash|zsh|fish|npm|npx|pnpm|yarn|tsx|ts-node|uv|uvx|cargo|env|sudo|nice|timeout|nohup|setsid)$/;
/** Subcommands of launchers that precede the real target, e.g. `bun run x`, `npm exec y`. */
const SUBCOMMANDS = new Set(['run', 'exec', 'x', 'start', 'dlx', 'tool']);
/** Path segments that never name a program by themselves. */
const FILLER = new Set(['src', 'dist', 'lib', 'build', 'out', 'bin', 'main', 'index', 'cli', 'app', '__main__', 'node_modules', '.bin', 'usr', 'local', 'opt', 'home', 'srv', 'releases', 'versions', 'share', '.local']);
/** Runtime thread names a program may give its main thread, hiding the executable. */
const THREAD_NAME = /^(?:node-)?MainThread$/;
/** A version-named executable, e.g. `~/.local/share/claude/versions/2.1.322`. */
const VERSION = /^v?[0-9]+(?:\.[0-9]+)+(?:[-+][0-9A-Za-z.-]+)?$/;

/** Returns the last path segment. */
function basename(path: string): string {
  return path.replace(/\/+$/, '').split('/').pop() ?? path;
}

/** Shortens a launcher target to one or two meaningful words, e.g. `/x/agent-hub/server/src/main.ts` → `agent-hub server`. */
function targetLabel(target: string): string {
  if (!target.includes('/')) return target.replace(/\.(?:[cm]?[jt]sx?|py|rb|pl|php)$/, '');
  const parts = target.split('/').filter(Boolean).map(part => part.replace(/\.(?:[cm]?[jt]sx?|py|rb|pl|php|jar)$/, ''));
  const kept: string[] = [];
  for (let index = parts.length - 1; index >= 0 && kept.length < 2; index--) {
    const part = parts[index];
    // An installed package is named by itself, not by the project that installed it.
    if (part === 'node_modules' && kept.length) break;
    // A package scope such as `@upstash` or a repeated directory adds nothing once the package name is known.
    if (FILLER.has(part.toLowerCase()) || /^\.?[0-9][0-9._-]*$/.test(part) || kept.length && part.startsWith('@') || kept.includes(part)) continue;
    kept.unshift(part);
  }
  return kept.join(' ') || basename(target);
}

/** Names a version-named executable by its nearest meaningful directory, e.g. `claude 2.1.322`. */
function versionedName(path: string): string {
  const parts = path.split('/').filter(Boolean);
  const version = parts.pop() ?? path;
  const owner = parts.reverse().find(part => !FILLER.has(part.toLowerCase()) && !VERSION.test(part));
  return owner ? owner + ' ' + version : version;
}

/** Cuts a name to the display limit. */
function bounded(name: string): string {
  return name.length > NAME_LIMIT ? name.slice(0, NAME_LIMIT - 1) + '…' : name;
}

/**
 * Builds a short readable process name. A truncated `comm` is replaced by the executable basename;
 * an interpreter or launcher gets its target appended, e.g. `node · agent-hub server`. Kernel
 * threads without a command line keep their `comm`.
 */
export function processName(comm: string, command: string | null): string {
  const argv = command?.split(' ').filter(Boolean) ?? [];
  if (!argv.length) return bounded(comm || '?');
  const executable = basename(argv[0]);
  let base = comm.length >= COMM_LIMIT && executable.startsWith(comm) ? executable : comm || executable;
  if (VERSION.test(executable)) return bounded(versionedName(argv[0]));
  if (THREAD_NAME.test(base)) base = executable;
  if (!GENERIC.test(base) && !GENERIC.test(executable)) return bounded(base);
  let index = 1;
  // `python -m module` runs a module; flags and launcher subcommands are skipped otherwise.
  for (; index < argv.length; index++) {
    const arg = argv[index];
    if (arg === '-m' && argv[index + 1]) return bounded(base + ' · ' + argv[index + 1]);
    if (arg.startsWith('-') || SUBCOMMANDS.has(arg) || /^[A-Z_][A-Z0-9_]*=/.test(arg)) continue;
    break;
  }
  const target = argv[index];
  return bounded(target ? base + ' · ' + targetLabel(target) : base);
}

/** Maps a one-letter `/proc` scheduler state. */
export function processStateName(state: string): SystemProcess['state'] {
  switch (state) {
    case 'R': return 'running';
    case 'S': return 'sleeping';
    case 'D': return 'disk';
    case 'I': return 'idle';
    case 'T': case 't': return 'stopped';
    case 'Z': case 'X': return 'zombie';
    default: return 'other';
  }
}

/** An agent's known process: its PID and, when reported, start time to reject a reused PID. */
export interface AgentProcessRoot {
  pid: number;
  startedAtMs: number | null;
  agent: Omit<SystemAgent, 'via'>;
}

/** Start times derived from different clocks may differ by rounding; a reused PID differs by far more. */
const START_TOLERANCE_MS = 2_000;

/**
 * Attributes rows to Agent Run agents: a PID reported by Run is `process`, any process whose
 * ancestor chain reaches one is `descendant`. Unknown processes keep a null agent.
 */
export function attributeAgents<T extends Pick<SystemProcess, 'pid' | 'ppid' | 'startedAtMs'>>(
  rows: readonly T[], roots: readonly AgentProcessRoot[],
): Map<number, SystemAgent> {
  const byPid = new Map(rows.map(row => [row.pid, row]));
  const direct = new Map<number, Omit<SystemAgent, 'via'>>();
  for (const root of roots) {
    const row = byPid.get(root.pid);
    if (!row) continue;
    if (root.startedAtMs !== null && row.startedAtMs !== null && Math.abs(root.startedAtMs - row.startedAtMs) > START_TOLERANCE_MS) continue;
    direct.set(root.pid, root.agent);
  }
  const resolved = new Map<number, SystemAgent | null>();
  /** Climbs to the nearest attributed ancestor, memoizing every visited PID. */
  const resolve = (pid: number): SystemAgent | null => {
    const chain: number[] = [];
    let found: SystemAgent | null = null;
    for (let current: number | undefined = pid, depth = 0; current !== undefined && current > 0 && depth < 256; depth++) {
      if (resolved.has(current)) { found = resolved.get(current)!; break; }
      const own = direct.get(current);
      if (own) { found = { ...own, via: 'process' }; resolved.set(current, found); break; }
      chain.push(current);
      const parent: number | undefined = byPid.get(current)?.ppid;
      current = parent === current ? undefined : parent;
    }
    const inherited = found && { ...found, via: 'descendant' as const };
    for (const visited of chain) resolved.set(visited, inherited);
    return resolved.get(pid) ?? null;
  };
  const result = new Map<number, SystemAgent>();
  for (const row of rows) {
    const agent = resolve(row.pid);
    if (agent) result.set(row.pid, agent);
  }
  return result;
}

/** Columns that read best largest-first when first selected. */
const DESCENDING = new Set<SystemSort>(['cpu', 'time', 'threads', 'memory', 'started']);

/** The direction a column takes when its header is first clicked. */
export function defaultDirection(sort: SystemSort): SystemDirection {
  return DESCENDING.has(sort) ? 'desc' : 'asc';
}

/** The next sort after a header click: same column flips, another column starts at its default. */
export function toggleSort(current: { sort: SystemSort; dir: SystemDirection }, sort: SystemSort): { sort: SystemSort; dir: SystemDirection } {
  return current.sort === sort ? { sort, dir: current.dir === 'asc' ? 'desc' : 'asc' } : { sort, dir: defaultDirection(sort) };
}

/** Extracts the comparable value of a column; null sorts last in either direction. */
function key(row: SystemProcess, sort: SystemSort): string | number | null {
  switch (sort) {
    case 'name': return row.name.toLowerCase();
    case 'pid': return row.pid;
    case 'ppid': return row.ppid;
    case 'user': return row.user?.toLowerCase() ?? (row.uid === null ? null : String(row.uid));
    case 'cpu': return row.cpuPercent;
    case 'time': return row.cpuTimeMs;
    case 'threads': return row.threads;
    case 'memory': return row.memoryBytes;
    case 'state': return row.state;
    case 'started': return row.startedAtMs;
    case 'agent': return row.agent ? (row.agent.name ?? row.agent.id).toLowerCase() : null;
  }
}

/** Orders rows by one column with PID as a stable tie-breaker. */
export function sortProcesses(rows: readonly SystemProcess[], sort: SystemSort, dir: SystemDirection): SystemProcess[] {
  const sign = dir === 'asc' ? 1 : -1;
  return [...rows].sort((a, b) => {
    const left = key(a, sort), right = key(b, sort);
    if (left !== right) {
      if (left === null) return 1;
      if (right === null) return -1;
      return (left < right ? -1 : 1) * sign;
    }
    return a.pid - b.pid;
  });
}

/** Applies a quick filter and a case-insensitive search over name, command, user, PID and agent. */
export function filterProcesses(rows: readonly SystemProcess[], filter: SystemFilter, q: string, ownUid: number | null): SystemProcess[] {
  const needle = q.trim().toLowerCase();
  return rows.filter(row => {
    if (filter === 'mine' && (ownUid === null || row.uid !== ownUid)) return false;
    if (filter === 'agents' && !row.agent) return false;
    if (!needle) return true;
    if (/^[0-9]+$/.test(needle) && (String(row.pid) === needle || String(row.ppid) === needle)) return true;
    return [row.name, row.comm, row.command, row.user, row.agent?.id, row.agent?.name, row.agent?.model]
      .some(value => value?.toLowerCase().includes(needle));
  });
}

/** Filters, sorts and limits a full table; `matched` counts rows before the limit. */
export function selectProcesses(rows: readonly SystemProcess[], query: { sort: SystemSort; dir: SystemDirection; filter: SystemFilter; q: string; limit: number }, ownUid: number | null) {
  const matched = filterProcesses(rows, query.filter, query.q, ownUid);
  return { matched: matched.length, items: sortProcesses(matched, query.sort, query.dir).slice(0, query.limit) };
}
