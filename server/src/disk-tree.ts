/** Cached Linux disk inventory and lifecycle of its standalone scan worker. */
import { spawn } from 'node:child_process';
import { lstat, readFile, rename, statfs, unlink, writeFile } from 'node:fs/promises';
import { join } from 'node:path';
import { HubError } from './errors.ts';

const SCAN_LIMIT_MS = 120_000;
const SNAPSHOT_LIMIT = 16 * 1024 * 1024;
const CACHE_FILE = 'disk-tree-v1.json';

/** Linux service disk inventory refresh cadence, in milliseconds. */
export const DISK_SCAN_INTERVAL_MS = 6 * 60 * 60 * 1000;

/** A retained directory and its physical allocation, including aggregated descendants. */
export interface DiskNode {
  name: string;
  size_bytes: number;
  files: number;
  modified_at_ms: number;
  access: 'ok' | 'denied' | 'partial';
  unreadable_bytes: number;
  children: DiskNode[];
}

/** Internal snapshot shared between the observer worker and server state file. */
export interface DiskSnapshot {
  schema_version: 1;
  scanned_at_ms: number;
  total_bytes: number;
  used_bytes: number;
  root: DiskNode;
}

/** One cancellable scan owned by the process-wide cache. */
type Scan = (signal: AbortSignal) => Promise<DiskSnapshot>;

/** Accepts canonical absolute directory paths and the two documented hidden modes. */
export function diskQuery(query: URLSearchParams) {
  const path = query.get('path') ?? '/';
  const hidden = query.get('hidden') ?? '1';
  if ([...query.keys()].some(key => key !== 'path' && key !== 'hidden')
    || query.getAll('path').length > 1 || query.getAll('hidden').length > 1
    || (hidden !== '0' && hidden !== '1')
    || !path.startsWith('/') || path.includes('\0') || Buffer.byteLength(path) > 4096
    || (path !== '/' && path.slice(1).split('/').some(part => !part || part === '.' || part === '..'))) {
    throw new HubError('invalid_request');
  }
  return { path, hidden: hidden === '1' };
}

/** Validates the bounded versioned on-disk and subprocess wire format before publishing it. */
function decodeSnapshot(bytes: Buffer): DiskSnapshot {
  const value = JSON.parse(bytes.toString('utf8')) as DiskSnapshot;
  let nodes = 0;
  /** Validates one level of directory summaries without building a second tree. */
  function validNode(node: DiskNode, depth: number): boolean {
    return !!node && depth <= 8 && ++nodes <= 8_000 && typeof node.name === 'string'
      && !/[\/\0]/.test(node.name) && node.name !== '.' && node.name !== '..'
      && (depth === 0 ? node.name === '' : node.name !== '')
      && [node.size_bytes, node.files, node.unreadable_bytes].every(n => Number.isSafeInteger(n) && n >= 0)
      && Number.isSafeInteger(node.modified_at_ms)
      && ['ok', 'denied', 'partial'].includes(node.access) && Array.isArray(node.children)
      && node.children.length <= 256 && node.children.every(child => validNode(child, depth + 1));
  }
  if (value?.schema_version !== 1
    || ![value.total_bytes, value.used_bytes, value.scanned_at_ms].every(n => Number.isSafeInteger(n) && n >= 0)
    || !validNode(value.root, 0)) throw new Error('Invalid disk snapshot');
  return value;
}

/** Runs the fixed observer command, bounding time and output and reaping on cancellation. */
export function diskWorker(executable: string): Scan {
  return signal => new Promise((resolve, reject) => {
    const child = spawn(executable, ['--disk-tree-scan'], { stdio: ['ignore', 'pipe', 'ignore'] });
    const chunks: Buffer[] = [];
    let size = 0;
    let failed = false;
    /** Stops the worker and prevents buffered output from being published. */
    function stop(): void {
      failed = true;
      child.kill('SIGKILL');
    }
    const timer = setTimeout(stop, SCAN_LIMIT_MS);
    signal.addEventListener('abort', stop, { once: true });
    if (signal.aborted) stop();
    child.stdout.on('data', (chunk: Buffer) => {
      if (failed) return;
      size += chunk.length;
      if (size > SNAPSHOT_LIMIT) stop();
      else chunks.push(chunk);
    });
    child.on('error', () => { failed = true; });
    child.on('close', code => {
      clearTimeout(timer);
      signal.removeEventListener('abort', stop);
      if (failed || code !== 0) reject(new Error('Disk worker failed'));
      else {
        try { resolve(decodeSnapshot(Buffer.concat(chunks, size))); }
        catch (error) { reject(error); }
      }
    });
  });
}

/** Restores an optional prior result and owns at most one scan until it is reaped.
 * When an interval is supplied, refreshes a missing or expired result and schedules subsequent scans. */
export function createDiskTree(scan?: Scan, stateDir?: string, scanIntervalMs?: number) {
  const abort = new AbortController();
  const file = stateDir && join(stateDir, CACHE_FILE);
  let snapshot: DiskSnapshot | undefined;
  let scheduled: ReturnType<typeof setTimeout> | undefined;
  let running: { started: number; work: Promise<void> } | undefined;

  const ready = file ? lstat(file).then(async stat => {
    if (stat.isFile() && stat.size <= SNAPSHOT_LIMIT) snapshot = decodeSnapshot(await readFile(file));
  }).catch((error: NodeJS.ErrnoException) => {
    if (error.code !== 'ENOENT') console.error('Disk tree snapshot could not be restored.');
  }) : Promise.resolve();

  // Capture capacity for the never-scanned view without waiting for a directory walk.
  const capacity = scan ? statfs('/').then(stat => ({
    total_bytes: stat.blocks * stat.bsize,
    used_bytes: (stat.blocks - stat.bfree) * stat.bsize,
  })).catch(() => undefined) : Promise.resolve(undefined);

  /** Returns a directory from the last snapshot, with current scan activity and display filtering. */
  async function read(query: ReturnType<typeof diskQuery>) {
    await ready;
    const { path, hidden } = query;
    const current = snapshot;
    let node = current?.root;
    for (const part of path.slice(1).split('/').filter(Boolean)) {
      node = node?.children.find(child => child.name === part);
    }
    if (!node && path !== '/') throw new HubError('not_found');
    const space = current ?? await capacity;
    return {
      schema_version: 1, mount: '/', total_bytes: space?.total_bytes ?? 0, used_bytes: space?.used_bytes ?? 0,
      scanned_at_ms: current?.scanned_at_ms ?? null, scanning: !!running, scan_started_at_ms: running?.started ?? null,
      path, size_bytes: node?.size_bytes ?? 0, files: node?.files ?? 0,
      children: node?.children.filter(child => hidden || !child.name.startsWith('.')).map(child => ({
        name: child.name, path: (path === '/' ? '' : path) + '/' + child.name, size_bytes: child.size_bytes,
        files: child.files, modified_at_ms: child.modified_at_ms, hidden: child.name.startsWith('.'),
        has_children: child.children.length > 0, access: child.access,
      })) ?? [],
      unreadable_bytes: node?.unreadable_bytes ?? 0,
    };
  }

  /** Starts a scan immediately or returns the timestamp of the active one. */
  function start() {
    if (running) return { scan_started_at_ms: running.started };
    if (!scan || abort.signal.aborted) throw new HubError('source_unavailable');
    const started = Date.now();
    const work = ready.then(async () => {
      if (abort.signal.aborted) return;
      const result = await scan(abort.signal);
      if (abort.signal.aborted) return;
      snapshot = result;
      if (!file) return;
      const temporary = file + '.' + crypto.randomUUID();
      try {
        await writeFile(temporary, JSON.stringify(result), { mode: 0o600, flag: 'wx' });
        await rename(temporary, file);
      } catch {
        console.error('Disk tree snapshot could not be saved.');
        await unlink(temporary).catch(() => {});
      }
    }).catch(() => {
      if (!abort.signal.aborted) console.error('Disk tree scan failed.');
    }).finally(() => { running = undefined; });
    running = { started, work };
    return { scan_started_at_ms: started };
  }

  if (scan && scanIntervalMs !== undefined) {
    const interval = scanIntervalMs;
    /** Shares the manual scan slot and arms the next run even after a worker failure. */
    function runScheduledScan() {
      if (abort.signal.aborted) return;
      start();
      scheduled = setTimeout(runScheduledScan, interval).unref();
    }
    void ready.then(() => {
      if (abort.signal.aborted) return;
      const age = snapshot ? Math.max(0, Date.now() - snapshot.scanned_at_ms) : interval;
      const delay = Math.max(0, interval - age);
      if (delay === 0) runScheduledScan();
      else scheduled = setTimeout(runScheduledScan, delay).unref();
    });
  }

  /** Stops the worker and waits for publication or cleanup already in flight. */
  async function close(): Promise<void> {
    abort.abort();
    clearTimeout(scheduled);
    await ready;
    await running?.work;
  }

  return { read, start, close };
}
