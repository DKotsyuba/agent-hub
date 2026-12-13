/**
 * HTTP dispatch including private owner actions for Quota, Docker and Agent Memory,
 * request authority and release asset serving.
 */
import { createHash } from 'node:crypto';
import { lstat, readFile, realpath } from 'node:fs/promises';
import { extname, join, sep } from 'node:path';
import type { RunStatusRequest } from '../../terminal/src/run-status.ts';
import { API_RESPONSES, API_VERSION, DUPLICATE_CHECK_START_HEADER, DUPLICATE_CHECK_START_HEADER_VALUE, DUPLICATE_CHECK_START_PATH, PLAN_HEADER, PLAN_HEADER_VALUE, PLAN_PATH, PRIORITY_HEADER, PRIORITY_HEADER_VALUE, PRIORITY_PATH, REDEEM_HEADER, REDEEM_HEADER_VALUE, REDEEM_PATH, REQUEST_ID,
  duplicateCheckStartRequest, duplicateCheckStarted, parseApiRequest, planWriteRequest, priorityWriteRequest, redeemRecord, redeemRequest } from '@agent-hub/domain';
import { readTranscripts } from './transcripts.ts';
import { Cursors } from './cursor.ts';
import { HubError, errorResponse, logSourceFailure } from './errors.ts';
import { Events } from './events.ts';
import type { ObservationClient } from './observer.ts';
import { held, incidents, overview, quota } from './observations.ts';
import { pool, poolContent, poolHistory, poolRecord, pools, poolSection } from './pool.ts';
import { ReadContext } from './projection.ts';
import { initialTask, sessionDetail, sessionExport, sessionHistory, sessionProcesses, sessionProcessOutput, sessionResult, sessionSubagents, sessions } from './run.ts';
import { shareReads } from './reads.ts';
import { readModelSpeed } from './model-speed.ts';
import { readTasks } from './tasks.ts';
import { createDiskTree, diskQuery } from './disk-tree.ts';
import { createDocker, dockerAction } from './docker.ts';
import { system, systemCache } from './system.ts';
import type { RedeemService } from './redeem.ts';
import { PriorityError, priorityErrorResponse, type PriorityService } from './priority.ts';
import { PlanError, planErrorResponse, type PlanService } from './plan.ts';
import { readMemory, type MemoryService } from './memory.ts';
import { DuplicateStartError, duplicateStartErrorResponse } from './memory-duplicates.ts';
import { MEMORY_MIGRATION_PATH, MigrationError, migrationErrorResponse, parseMigrationAction, parseMigrationQuery } from './memory-migration.ts';
import { MEMORY_SETTINGS_HEADER, MEMORY_SETTINGS_PATH, parseSettingsRequest, SettingsError, settingsErrorResponse } from './settings.ts';

/** Bounds aggregate projection work and one serialized finite API body. */
const FINITE_LIMIT = 24;
const RESPONSE_LIMIT = 4 * 1024 * 1024;
const DOCKER_ACTION_PATH = '/api/v1/system/docker/action';

const ID = '[A-Za-z0-9][A-Za-z0-9._-]{0,199}';
const SPA = new RegExp('^/(?:|incidents|quota|stats(?:/(?:speed|tasks))?|model-speed|tasks|system|memory'
  + '|sessions(?:/' + ID + '(?:/(?:history|result|details|processes|subagents))?)?'
  + '|pools(?:/' + ID + '(?:/(?:members|discussion|details|record|proposals|decisions|criteria|votes|deliveries))?)?)$');
const ASSET = /^\/(?:sw\.js|assets\/[A-Za-z0-9][A-Za-z0-9._-]*|[A-Za-z0-9][A-Za-z0-9._-]*\.(?:ico|svg|png|webmanifest|txt))$/;
const HASHED = /^\/assets\/.+-[A-Za-z0-9_-]{8,}\.[a-z0-9]+$/;
const TYPES: Record<string, string> = {
  '.html': 'text/html; charset=utf-8', '.css': 'text/css; charset=utf-8', '.js': 'text/javascript; charset=utf-8',
  '.svg': 'image/svg+xml', '.png': 'image/png', '.ico': 'image/x-icon', '.woff2': 'font/woff2', '.json': 'application/json',
  '.webmanifest': 'application/manifest+json', '.txt': 'text/plain; charset=utf-8', '.webp': 'image/webp',
};

/** Provides the small stable Bun runtime seam used to return file-backed bodies. */
interface FileRuntime {
  file(path: string): Blob;
}

/** Returns a known release asset with canonical containment and HTTP cache policy. */
async function staticAsset(url: URL, request: Request, webRoot: string): Promise<Response> {
  const pathname = url.pathname;
  const spa = SPA.test(pathname);
  if (!spa && !ASSET.test(pathname)) throw new HubError('not_found');
  const relative = spa ? 'index.html' : pathname.slice(1);
  let path, stat;
  try {
    const root = await realpath(webRoot);
    path = await realpath(join(root, relative));
    if (!path.startsWith(root + sep)) throw new HubError('not_found');
    stat = await lstat(path);
    if (!stat.isFile()) throw new HubError('not_found');
  } catch { throw new HubError('not_found'); }
  // The shell and worker can change without a new file size or release timestamp.
  const versioned = spa || pathname === '/sw.js' ? await readFile(path) : null;
  const etag = '"' + (versioned ? createHash('sha256').update(versioned).digest('hex') :
    stat.size.toString(16) + '-' + Math.round(stat.mtimeMs).toString(16)) + '"';
  const headers = {
    'Cache-Control': HASHED.test(pathname) ? 'public, max-age=31536000, immutable' : 'no-cache',
    'Content-Type': TYPES[extname(relative)] ?? 'application/octet-stream',
    'X-Content-Type-Options': 'nosniff', ETag: etag,
    ...(pathname === '/sw.js' ? { 'Service-Worker-Allowed': '/' } : {}),
  };
  if (request.headers.get('If-None-Match') === etag) return new Response(null, { status: 304, headers });
  const runtime = (globalThis as unknown as { Bun: FileRuntime }).Bun;
  return new Response(versioned ?? runtime.file(path), { headers });
}

/** The listener that accepted a request: the private Unix socket or the explicit loopback development port. */
export type Transport = 'unix' | 'loopback';

/** Server-owned host, release metadata and web asset path. */
export interface HttpOptions {
  localHost: string;
  publicOrigin?: string;
  release: string;
  webRoot: string;
  /** Enables the redeem action; absent means the server stays strictly read-only. */
  redeem?: RedeemService;
  /** Enables the owner priority reads and writes, proxied to Agent Quota under the same checks as redeem. */
  priority?: PriorityService;
  /** Enables the owner plan price reads and writes, proxied to Agent Quota under the same checks as redeem. */
  plan?: PlanService;
  /** Enables the Agent Memory page and its guarded owner actions. */
  memory?: MemoryService;
  /** Overrides the fixed Agent Stats endpoint for isolated socket tests. */
  statsSocket?: string;
  /** Owns the cached disk scan and its optional persistence. */
  diskTree?: ReturnType<typeof createDiskTree>;
  /** Overrides the Docker Unix socket for isolated fixtures. */
  dockerSocket?: string;
}

/** Largest accepted redeem request body, matching the listener's own limit. */
const REDEEM_BODY_LIMIT = 1024;

/** Accepts only `application/json`, optionally with a UTF-8 charset. */
function jsonContentType(value: string | null): boolean {
  return value !== null && /^application\/json\s*(?:;\s*charset=utf-?8\s*)?$/i.test(value);
}

/** Creates an isolated handler and shutdown owner, reusable in integration tests. */
export function createHttp(native: ObservationClient, options: HttpOptions) {
  const client = shareReads(native);
  const cursors = new Cursors();
  const events = new Events(client);
  const systemState = systemCache();
  const diskTree = options.diskTree ?? createDiskTree();
  const docker = createDocker(options.dockerSocket);
  const bindings = new Map<string, RunStatusRequest>();
  const shutdown = new AbortController();
  let finite = 0;
  const publicHost = options.publicOrigin ? new URL(options.publicOrigin).host : null;
  const loopbackOrigin = options.localHost.startsWith('127.0.0.1:') ? 'http://' + options.localHost : null;

  /** Same-origin proof and a bounded JSON body for a mutating route. Every refusal happens before contacting the producer. */
  async function mutationBody(request: Request, url: URL, header: string, value: string, enabled: boolean): Promise<unknown> {
    // The general Host/Origin check already ran; a mutation additionally requires an explicit Origin.
    if (request.headers.get('origin') === null) throw new HubError('forbidden');
    const site = request.headers.get('sec-fetch-site');
    if (site !== null && site !== 'same-origin') throw new HubError('forbidden');
    if (request.headers.get(header) !== value) throw new HubError('forbidden');
    if (!enabled) throw new HubError('unsupported_capability');
    if (url.search || !jsonContentType(request.headers.get('content-type'))) throw new HubError('invalid_request');
    const length = request.headers.get('content-length');
    if (length !== null && (!/^\d{1,5}$/.test(length) || Number(length) > REDEEM_BODY_LIMIT)) throw new HubError('invalid_request');
    const text = await request.text();
    if (Buffer.byteLength(text) > REDEEM_BODY_LIMIT) throw new HubError('invalid_request');
    try { return JSON.parse(text); } catch { throw new HubError('invalid_request'); }
  }

  /** Redeems one banked reset credit. */
  async function redeemSubmit(request: Request, url: URL): Promise<Response> {
    const body = await mutationBody(request, url, REDEEM_HEADER, REDEEM_HEADER_VALUE, !!options.redeem);
    let input;
    try { input = redeemRequest(body); } catch { throw new HubError('invalid_request'); }
    return json(redeemRecord(await options.redeem!.submit(input.account, input.credit_id)));
  }

  /** Sets or clears one provider's owner priority rule; a stale revision answers 409 with the current one. */
  async function priorityWrite(request: Request, url: URL, action: 'set' | 'clear'): Promise<Response> {
    const body = await mutationBody(request, url, PRIORITY_HEADER, PRIORITY_HEADER_VALUE, !!options.priority);
    let input;
    try { input = priorityWriteRequest(action, body); } catch { throw new HubError('invalid_request'); }
    const outcome = await options.priority!.write(input);
    return json(outcome.value, outcome.kind === 'conflict' ? 409 : 200);
  }

  /** Sets or clears one account's plan price; a stale revision answers 409 with the current one. */
  async function planWrite(request: Request, url: URL, action: 'set' | 'clear'): Promise<Response> {
    const body = await mutationBody(request, url, PLAN_HEADER, PLAN_HEADER_VALUE, !!options.plan);
    let input;
    try { input = planWriteRequest(action, body); } catch { throw new HubError('invalid_request'); }
    const outcome = await options.plan!.write(input);
    return json(outcome.value, outcome.kind === 'conflict' ? 409 : 200);
  }

  /** Applies the private Memory mutation authority and duplicate-action header before parsing the bounded body. */
  async function duplicateActionBody(request: Request, url: URL, host: string, transport: Transport | undefined): Promise<unknown> {
    const origin = request.headers.get('origin');
    if (origin && !managementOrigin(origin, host, transport)) throw new HubError('forbidden');
    return mutationBody(request, url, DUPLICATE_CHECK_START_HEADER, DUPLICATE_CHECK_START_HEADER_VALUE, !!options.memory);
  }

  /**
   * Starts one semantic duplicate check on the owner's explicit action, under the Docker action guard: an allowed `Origin`
   * (see `managementOrigin`), a same-origin `Sec-Fetch-Site` when present, `X-Agent-Hub-Duplicates: 1`, JSON with exactly
   * `{workspace, corpus}` and no query, within the shared mutation admission. Whether the workspace may run it is decided by
   * Agent Memory (job opt-in, allowed socket UIDs, one active check); Hub never widens that or retries a start.
   */
  async function duplicateCheckStart(request: Request, url: URL, host: string, transport: Transport | undefined): Promise<Response> {
    const body = await duplicateActionBody(request, url, host, transport);
    let input;
    try { input = duplicateCheckStartRequest(body); } catch { throw new HubError('invalid_request'); }
    if (shutdown.signal.aborted) throw new HubError('source_unavailable');
    return json(duplicateCheckStarted(await options.memory!.startCheck(input)), 202);
  }

  /** Reads a migration preview or dispatches one explicit scan or apply through the duplicate action guard. */
  async function memoryMigration(request: Request, url: URL, host: string, transport: Transport | undefined): Promise<Response> {
    const input = request.method === 'GET'
      ? parseMigrationQuery(url.searchParams)
      : parseMigrationAction(await duplicateActionBody(request, url, host, transport));
    if (!options.memory) throw new HubError('unsupported_capability');
    if (shutdown.signal.aborted) throw new HubError('source_unavailable');
    return json(await options.memory.migration(input, shutdown.signal));
  }

  /** Proxies a revisioned settings action under the same request authority as a duplicate-check start. */
  async function memorySettings(request: Request, url: URL, host: string, transport: Transport | undefined): Promise<Response> {
    const origin = request.headers.get('origin');
    if (origin && !managementOrigin(origin, host, transport)) throw new HubError('forbidden');
    const input = parseSettingsRequest(await mutationBody(request, url, MEMORY_SETTINGS_HEADER, '1', !!options.memory));
    if (shutdown.signal.aborted) throw new HubError('source_unavailable');
    return json(await options.memory!.settings(input));
  }

  /**
   * Accepts a Memory management `Origin` whose host is the request `Host`, or exactly the configured public HTTPS origin with the
   * local `Host` when the request arrived on the private Unix listener: the private gateway in front of it rewrites `Host` to the
   * local name. The transport comes from `listen()`, never from a header, so a TCP (loopback) request with a local `Host` and
   * the public `Origin` stays refused.
   */
  function managementOrigin(origin: string, host: string, transport: Transport | undefined): boolean {
    if (transport === 'unix' && options.publicOrigin !== undefined && origin === options.publicOrigin && host === options.localHost) return true;
    return new URL(origin).host === host;
  }

  /** Reads the current rules or one audit page; `before` is the only accepted query. */
  async function priorityRead(url: URL): Promise<Response> {
    if (!options.priority) throw new HubError('unsupported_capability');
    if (url.pathname === PRIORITY_PATH) {
      if (url.search) throw new HubError('invalid_request');
      return json(await options.priority.list());
    }
    if (url.pathname !== PRIORITY_PATH + '/audit') throw new HubError('not_found');
    const keys = [...url.searchParams.keys()];
    const before = url.searchParams.get('before');
    if (keys.some(key => key !== 'before') || keys.length > 1 || before !== null && !/^[1-9]\d{0,15}$/.test(before)) throw new HubError('invalid_request');
    return json(await options.priority.audit(before === null ? null : Number(before)));
  }

  /** Reads the current plans or one audit page; `before` is the only accepted query. */
  async function planRead(url: URL): Promise<Response> {
    if (!options.plan) throw new HubError('unsupported_capability');
    if (url.pathname === PLAN_PATH) {
      if (url.search) throw new HubError('invalid_request');
      return json(await options.plan.list());
    }
    if (url.pathname !== PLAN_PATH + '/audit') throw new HubError('not_found');
    const keys = [...url.searchParams.keys()];
    const before = url.searchParams.get('before');
    if (keys.some(key => key !== 'before') || keys.length > 1 || before !== null && !/^[1-9]\d{0,15}$/.test(before)) throw new HubError('invalid_request');
    return json(await options.plan.audit(before === null ? null : Number(before)));
  }

  /** Reads one attempt's status. */
  async function redeemStatus(url: URL): Promise<Response> {
    if (!options.redeem) throw new HubError('unsupported_capability');
    let id;
    try { id = REQUEST_ID(url.pathname.slice(REDEEM_PATH.length + 1)); } catch { throw new HubError('invalid_request'); }
    if (url.search) throw new HubError('invalid_request');
    return json(redeemRecord(await options.redeem.status(id)));
  }

  /** Admits one private route operation against the shared finite-work limit. */
  async function redeemAdmitted(run: () => Promise<Response>): Promise<Response> {
    if (finite >= FINITE_LIMIT) throw new HubError('saturated');
    finite++;
    try { return await run(); } finally { finite--; }
  }

  /** Serializes one uncached JSON body. */
  function json(value: unknown, status = 200): Response {
    return new Response(JSON.stringify(value), { status, headers: { 'Content-Type': 'application/json', 'Cache-Control': 'no-store', 'X-Content-Type-Options': 'nosniff' } });
  }

  /**
   * Checks authority and input before any use of the observer. `transport` is the listener that accepted the request, set
   * only by `listen()`; absent means no transport provenance.
   */
  async function fetch(request: Request, disableIdleTimeout?: () => void, transport?: Transport): Promise<Response> {
    const requestId = crypto.randomUUID();
    let admitted = false;
    try {
      const host = request.headers.get('host');
      const origin = request.headers.get('origin');
      const allowedOrigin = origin === null || origin === options.publicOrigin
        || host === options.localHost && origin === loopbackOrigin;
      if (!host || host !== options.localHost && host !== publicHost || request.url.length > 8192) {
        throw new HubError('invalid_request');
      }
      const url = new URL(request.url);
      const migration = url.pathname === MEMORY_MIGRATION_PATH;
      const memoryManagement = url.pathname === DUPLICATE_CHECK_START_PATH || url.pathname === MEMORY_SETTINGS_PATH || migration;
      if (!allowedOrigin) throw new HubError(url.pathname === DOCKER_ACTION_PATH || memoryManagement ? 'forbidden' : 'invalid_request');
      if (request.method === 'POST' && url.pathname === REDEEM_PATH) return await redeemAdmitted(() => redeemSubmit(request, url));
      if (request.method === 'POST' && (url.pathname === PRIORITY_PATH + '/set' || url.pathname === PRIORITY_PATH + '/clear')) {
        const action = url.pathname.endsWith('/set') ? 'set' : 'clear';
        return await redeemAdmitted(() => priorityWrite(request, url, action));
      }
      if (request.method === 'POST' && (url.pathname === PLAN_PATH + '/set' || url.pathname === PLAN_PATH + '/clear')) {
        const action = url.pathname.endsWith('/set') ? 'set' : 'clear';
        return await redeemAdmitted(() => planWrite(request, url, action));
      }
      if (memoryManagement) {
        if (migration && (request.method === 'GET' || request.method === 'POST')) {
          return await redeemAdmitted(() => memoryMigration(request, url, host, transport));
        }
        if (request.method !== 'POST') {
          const response = errorResponse(new HubError('method_not_allowed'), requestId);
          response.headers.set('Allow', migration ? 'GET, POST' : 'POST');
          return response;
        }
        return await redeemAdmitted(() => url.pathname === MEMORY_SETTINGS_PATH
          ? memorySettings(request, url, host, transport) : duplicateCheckStart(request, url, host, transport));
      }
      if (url.pathname === DOCKER_ACTION_PATH) {
        if (request.method !== 'POST') {
          const response = errorResponse(new HubError('method_not_allowed'), requestId);
          response.headers.set('Allow', 'POST');
          return response;
        }
        if (origin && new URL(origin).host !== host) throw new HubError('forbidden');
        const input = dockerAction(await mutationBody(request, url, 'x-agent-hub-docker', '1', true));
        if (shutdown.signal.aborted) throw new HubError('source_unavailable');
        return await redeemAdmitted(async () => {
          disableIdleTimeout?.();
          const result = await docker.act(input);
          return json(result, result.ok ? 200 : 409);
        });
      }
      if (url.pathname === '/api/v1/system/disk-tree/scan') {
        if (request.method !== 'POST') {
          const response = errorResponse(new HubError('method_not_allowed'), requestId);
          response.headers.set('Allow', 'POST');
          return response;
        }
        const site = request.headers.get('sec-fetch-site');
        if (site !== null && site !== 'same-origin') throw new HubError('forbidden');
        if (url.search || request.body !== null || request.headers.has('transfer-encoding')
          || Number(request.headers.get('content-length')) !== 0) throw new HubError('invalid_request');
        if (shutdown.signal.aborted) throw new HubError('source_unavailable');
        return json(diskTree.start(), 202);
      }
      if (request.method !== 'GET') throw new HubError('method_not_allowed');
      if (url.pathname === '/api/memory/transcripts') {
        if (transport !== 'unix' || !options.publicOrigin || request.headers.get('sec-fetch-site') !== 'same-origin') throw new HubError('forbidden');
        if (finite >= FINITE_LIMIT) throw new HubError('saturated');
        finite++;
        admitted = true;
        const response = Response.json(await readTranscripts(url.searchParams));
        response.headers.set('Cache-Control', 'private, no-store');
        return response;
      }
      if (url.pathname === '/api/v1/system/disk-tree' || url.pathname === '/api/v1/system/docker') {
        if (shutdown.signal.aborted) throw new HubError('source_unavailable');
        if (finite >= FINITE_LIMIT) throw new HubError('saturated');
        finite++;
        admitted = true;
        const isDisk = url.pathname.endsWith('/disk-tree');
        if (!isDisk && url.search) throw new HubError('invalid_request');
        const result = isDisk ? await diskTree.read(diskQuery(url.searchParams)) : await docker.read();
        if (shutdown.signal.aborted) throw new HubError('source_unavailable');
        return json(result);
      }
      if (url.pathname.startsWith(REDEEM_PATH + '/')) return await redeemAdmitted(() => redeemStatus(url));
      if (url.pathname === PLAN_PATH || url.pathname.startsWith(PLAN_PATH + '/')) return await redeemAdmitted(() => planRead(url));
      if (url.pathname === PRIORITY_PATH || url.pathname.startsWith(PRIORITY_PATH + '/')) return await redeemAdmitted(() => priorityRead(url));
      if (!url.pathname.startsWith('/api/') && url.pathname !== '/api') return await staticAsset(url, request, options.webRoot);
      let query;
      try { query = parseApiRequest(url); } catch { throw new HubError('invalid_request'); }
      if (!query) throw new HubError('not_found');
      if (shutdown.signal.aborted) throw new HubError('source_unavailable');
      if (query.route === 'events') {
        const stream = events.open(query.topics, query.interval, request.signal);
        disableIdleTimeout?.();
        return stream;
      }
      if (query.route !== 'health') {
        if (finite >= FINITE_LIMIT) throw new HubError('saturated');
        finite++;
        admitted = true;
      }
      const position = cursors.decode(query);
      const ctx = new ReadContext(client, cursors, AbortSignal.any([request.signal, shutdown.signal, AbortSignal.timeout(30_000)]), bindings,
        (resource, failure) => logSourceFailure(query.route, requestId, resource, failure));
      let result: unknown;
      switch (query.route) {
        case 'health': result = { ready: true, apiVersion: API_VERSION, release: options.release, mode: 'live' }; break;
        case 'overview': result = await overview(ctx, query); break;
        case 'sessions': result = await sessions(ctx, query, position); break;
        case 'session': result = await sessionDetail(ctx, query); break;
        case 'sessionProcesses': result = await sessionProcesses(ctx, query); break;
        case 'sessionProcessOutput': result = await sessionProcessOutput(ctx, query); break;
        case 'sessionSubagents': result = await sessionSubagents(ctx, query); break;
        case 'sessionHistory': result = await sessionHistory(ctx, query, position); break;
        case 'initialTask': result = await initialTask(ctx, query, position); break;
        case 'sessionResult': result = await sessionResult(ctx, query, position); break;
        case 'sessionExport': result = await sessionExport(ctx, query, position); break;
        case 'pools': result = await pools(ctx, query, position); break;
        case 'pool': result = await pool(ctx, query); break;
        case 'poolSection': result = await poolSection(ctx, query, position); break;
        case 'poolHistory': result = await poolHistory(ctx, query, position); break;
        case 'poolContent': result = await poolContent(ctx, query, position); break;
        case 'poolRecord': result = await poolRecord(ctx, query, position); break;
        case 'modelSpeed':
        case 'modelSpeedSeries': result = await readModelSpeed(query, ctx.signal, options.statsSocket); break;
      case 'tasks': result = await readTasks(query, ctx.signal, options.statsSocket); break;
        case 'memory':
        case 'memorySearch':
        case 'memoryNotes':
        case 'memoryDocuments':
        case 'memoryDocument':
        case 'memoryDocumentRevision':
        case 'memoryDuplicates':
        case 'memoryDuplicateGroups':
        case 'memoryDuplicateCandidates':
        case 'memoryDuplicateCheck':
        case 'memoryNotesDigest': result = await readMemory(options.memory, query); break;
        case 'quota': result = await quota(ctx); break;
        case 'system': result = await system(ctx, query, systemState); break;
        case 'incidents': result = await incidents(ctx, query, position); break;
        case 'held': result = await held(ctx); break;
      }
      if (ctx.signal.aborted) throw new HubError('source_unavailable');
      const body = JSON.stringify(API_RESPONSES[query.route](result));
      if (Buffer.byteLength(body) > RESPONSE_LIMIT) throw new HubError('invalid_projection');
      return new Response(body, { headers: { 'Content-Type': 'application/json', 'Cache-Control': 'no-store', 'X-Content-Type-Options': 'nosniff' } });
    } catch (error) {
      return error instanceof PlanError ? planErrorResponse(error, requestId) : error instanceof PriorityError ? priorityErrorResponse(error, requestId)
        : error instanceof DuplicateStartError ? duplicateStartErrorResponse(error, requestId)
          : error instanceof MigrationError ? migrationErrorResponse(error, requestId)
          : error instanceof SettingsError ? settingsErrorResponse(error, requestId) : errorResponse(error, requestId);
    }
    finally { if (admitted) finite--; }
  }

  /** Cancels streams and waits until the shared observer owner has reaped its children. */
  async function close(): Promise<void> {
    shutdown.abort();
    events.close();
    await Promise.all([client.close(), diskTree.close(), docker.close()]);
  }

  return { fetch, close };
}
