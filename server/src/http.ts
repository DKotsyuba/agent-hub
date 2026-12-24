/**
 * HTTP dispatch including private owner actions for Quota, Docker, Agent Memory and Agent Secrets,
 * request authority and release asset serving.
 */
import { createHash } from 'node:crypto';
import { lstat, readFile, realpath } from 'node:fs/promises';
import { extname, join, sep } from 'node:path';
import type { RunStatusRequest } from '../../terminal/src/run-status.ts';
import { API_RESPONSES, API_VERSION, DUPLICATE_CHECK_START_HEADER, DUPLICATE_CHECK_START_HEADER_VALUE, DUPLICATE_CHECK_START_PATH, LABEL_HEADER, LABEL_HEADER_VALUE, LABEL_PATH, PLAN_HEADER, PLAN_HEADER_VALUE, PLAN_PATH, PRIORITY_HEADER, PRIORITY_HEADER_VALUE, PRIORITY_PATH, REDEEM_HEADER, REDEEM_HEADER_VALUE, REDEEM_PATH, REQUEST_ID,
  SECRETS_FRAME_LIMIT, SECRETS_PATH, SECRETS_TOKEN_HEADER, duplicateCheckStartRequest, duplicateCheckStarted, labelWriteRequest, parseApiRequest, planWriteRequest, priorityWriteRequest, redeemRecord, redeemRequest, secretsRequest } from '@agent-hub/domain';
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
import { PriorityError, priorityErrorResponse, type PriorityOutcome, type PriorityService } from './priority.ts';
import { LabelError, labelErrorResponse, type LabelOutcome, type LabelService } from './label.ts';
import { PlanError, planErrorResponse, type PlanOutcome, type PlanService } from './plan.ts';
import { readMemory, type MemoryService } from './memory.ts';
import { DuplicateStartError, duplicateStartErrorResponse } from './memory-duplicates.ts';
import { MEMORY_SETTINGS_HEADER, MEMORY_SETTINGS_PATH, parseSettingsRequest, SettingsError, settingsErrorResponse } from './settings.ts';
import { NOTE_PRIORITY_HEADER, NOTE_PRIORITY_HEADER_VALUE, NOTE_PRIORITY_PATH, notePriorityWriteRequest } from '@agent-hub/domain';
import { NotePriorityError, notePriorityErrorResponse } from './note-priority.ts';
import { SECRETS_ERRORS, decodeSecretsReply, exchangeSecrets, prepareSecretsFrame, type SecretsConfig, type SecretsError } from './secrets.ts';

/** Bounds aggregate projection work and one serialized finite API body. */
const FINITE_LIMIT = 24;
const RESPONSE_LIMIT = 4 * 1024 * 1024;
const DOCKER_ACTION_PATH = '/api/v1/system/docker/action';

const ID = '[A-Za-z0-9][A-Za-z0-9._-]{0,199}';
const SPA = new RegExp('^/(?:|incidents|quota|stats(?:/(?:speed|tasks))?|model-speed|tasks|system|memory|secrets'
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
  /** Enables the redeem action. */
  redeem?: RedeemService;
  /** Enables the owner priority reads and writes, proxied to Agent Quota under the same checks as redeem. */
  priority?: PriorityService;
  /** Enables the owner plan price reads and writes, proxied to Agent Quota under the same checks as redeem. */
  plan?: PlanService;
  /** Enables the owner account name reads and writes, proxied to Agent Quota under the same checks as redeem. */
  label?: LabelService;
  /** Enables the Agent Memory page and its guarded owner actions. */
  memory?: MemoryService;
  /** Enables the guarded Agent Secrets vault and owner operations. */
  secrets?: SecretsConfig;
  /** Overrides the fixed Agent Stats endpoint for isolated socket tests. */
  statsSocket?: string;
  /** Owns the cached disk scan and its optional persistence. */
  diskTree?: ReturnType<typeof createDiskTree>;
  /** Overrides the Docker Unix socket for isolated fixtures. */
  dockerSocket?: string;
}

/** Largest admitted JSON request body for the existing Hub actions, in bytes. */
export const ACTION_BODY_LIMIT = 1024;

/** Accepts only `application/json`, optionally with a UTF-8 charset. */
function jsonContentType(value: string | null): boolean {
  return value !== null && /^application\/json\s*(?:;\s*charset=utf-?8\s*)?$/i.test(value);
}

/** Bounds body bytes as they arrive, then decodes a JSON document without exposing parser errors. */
async function actionJson(request: Request, limit: number, decoder = new TextDecoder()): Promise<unknown> {
  const reader = request.body?.getReader();
  if (!reader) throw new HubError('invalid_request');
  const chunks: Uint8Array[] = [];
  let bytes = 0;
  try {
    for (;;) {
      const { done, value } = await reader.read();
      if (done) break;
      bytes += value.byteLength;
      if (bytes > limit) {
        void reader.cancel().catch(() => {});
        throw new HubError('invalid_request');
      }
      chunks.push(value);
    }
    return JSON.parse(decoder.decode(Buffer.concat(chunks, bytes)));
  } catch { throw new HubError('invalid_request'); }
  finally { reader.releaseLock(); }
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

  /** Requires explicit same-origin proof after the common Host and Origin checks. */
  function mutationOrigin(request: Request): string {
    // The general Host/Origin check already ran; a mutation additionally requires an explicit Origin.
    const origin = request.headers.get('origin');
    if (origin === null) throw new HubError('forbidden');
    const site = request.headers.get('sec-fetch-site');
    if (site !== null && site !== 'same-origin') throw new HubError('forbidden');
    return origin;
  }

  /** Applies a route's action header and availability checks before parsing a bounded JSON body. */
  async function mutationBody(request: Request, url: URL, header: string, value: string, enabled: boolean): Promise<unknown> {
    mutationOrigin(request);
    if (request.headers.get(header) !== value) throw new HubError('forbidden');
    if (!enabled) throw new HubError('unsupported_capability');
    if (url.search || !jsonContentType(request.headers.get('content-type'))) throw new HubError('invalid_request');
    const length = request.headers.get('content-length');
    if (length !== null && (!/^\d{1,5}$/.test(length) || Number(length) > ACTION_BODY_LIMIT)) throw new HubError('invalid_request');
    return actionJson(request, ACTION_BODY_LIMIT);
  }

  /** Converts a request decoder's failure to the shared public input error. */
  function parseInput<T>(decode: () => T): T {
    try { return decode(); } catch { throw new HubError('invalid_request'); }
  }

  /** Redeems one banked reset credit. */
  async function redeemSubmit(request: Request, url: URL): Promise<Response> {
    const body = await mutationBody(request, url, REDEEM_HEADER, REDEEM_HEADER_VALUE, !!options.redeem);
    const input = parseInput(() => redeemRequest(body));
    return json(redeemRecord(await options.redeem!.submit(input.account, input.credit_id)));
  }

  /** Handles a revisioned Quota write with the route's own header, decoder and policy. */
  async function quotaWrite<Input>(
    request: Request, url: URL, action: 'set' | 'clear', header: string, value: string,
    service: { write(input: Input): Promise<PlanOutcome | PriorityOutcome | LabelOutcome> } | undefined,
    decode: (action: 'set' | 'clear', body: unknown) => Input,
  ): Promise<Response> {
    const body = await mutationBody(request, url, header, value, !!service);
    const input = parseInput(() => decode(action, body));
    const outcome = await service!.write(input);
    return json(outcome.value, outcome.kind === 'conflict' ? 409 : 200);
  }

  /** Applies private Memory mutation authority before parsing a bounded body under its route's header. */
  function memoryMutationBody(request: Request, url: URL, host: string, transport: Transport | undefined,
    header = DUPLICATE_CHECK_START_HEADER, value = DUPLICATE_CHECK_START_HEADER_VALUE): Promise<unknown> {
    const origin = request.headers.get('origin');
    if (origin && !managementOrigin(origin, host, transport)) throw new HubError('forbidden');
    return mutationBody(request, url, header, value, !!options.memory);
  }

  /**
   * Starts one semantic duplicate check on the owner's explicit action, under the Docker action guard: an allowed `Origin`
   * (see `managementOrigin`), a same-origin `Sec-Fetch-Site` when present, `X-Agent-Hub-Duplicates: 1`, JSON with exactly
   * `{workspace, corpus}` and no query, within the shared mutation admission. Whether the workspace may run it is decided by
   * Agent Memory (job opt-in, allowed socket UIDs, one active check); Hub never widens that or retries a start.
   */
  async function duplicateCheckStart(request: Request, url: URL, host: string, transport: Transport | undefined): Promise<Response> {
    const body = await memoryMutationBody(request, url, host, transport);
    const input = parseInput(() => duplicateCheckStartRequest(body));
    if (shutdown.signal.aborted) throw new HubError('source_unavailable');
    return json(duplicateCheckStarted(await options.memory!.startCheck(input)), 202);
  }

  /** Proxies a revisioned settings action under the same request authority as a duplicate-check start. */
  async function memorySettings(request: Request, url: URL, host: string, transport: Transport | undefined): Promise<Response> {
    const input = parseSettingsRequest(await memoryMutationBody(request, url, host, transport, MEMORY_SETTINGS_HEADER, '1'));
    return json(await options.memory!.settings(input, AbortSignal.any([request.signal, shutdown.signal])));
  }

  /** Sends one task priority change under the same request authority as a settings write. */
  async function memoryNotePriority(request: Request, url: URL, host: string, transport: Transport | undefined): Promise<Response> {
    const body = await memoryMutationBody(request, url, host, transport, NOTE_PRIORITY_HEADER, NOTE_PRIORITY_HEADER_VALUE);
    return json(await options.memory!.taskPriority(parseInput(() => notePriorityWriteRequest(body)), AbortSignal.any([request.signal, shutdown.signal])));
  }

  /**
   * Accepts a management `Origin` whose host is the request `Host`, or exactly the configured public HTTPS origin with the
   * local `Host` when the request arrived on the private Unix listener: the private gateway in front of it rewrites `Host` to the
   * local name. The transport comes from `listen()`, never from a header, so a TCP (loopback) request with a local `Host` and
   * the public `Origin` stays refused.
   */
  function managementOrigin(origin: string, host: string, transport: Transport | undefined): boolean {
    if (transport === 'unix' && options.publicOrigin !== undefined && origin === options.publicOrigin && host === options.localHost) return true;
    return new URL(origin).host === host;
  }

  /** Returns a fixed Secrets error without disclosing any submitted or producer content. */
  function secretsFailure(error: SecretsError, status: number = SECRETS_ERRORS[error]): Response {
    return json({ ok: false, error }, status);
  }

  /** Guards all Secrets operations, including reads, and sends at most one call to the verified producer. */
  async function secretsSubmit(request: Request, url: URL, host: string, transport: Transport | undefined): Promise<Response> {
    if (request.method !== 'POST') {
      const response = secretsFailure('invalid_request', 405);
      response.headers.set('Allow', 'POST');
      return response;
    }
    try {
      if (!managementOrigin(mutationOrigin(request), host, transport)) return secretsFailure('forbidden');
    } catch { return secretsFailure('forbidden'); }
    const config = options.secrets;
    if (!config || finite >= FINITE_LIMIT || shutdown.signal.aborted) return secretsFailure('unavailable');
    return redeemAdmitted(async () => {
      if (url.href.includes('?') || !jsonContentType(request.headers.get('content-type'))) return secretsFailure('invalid_request');
      const length = request.headers.get('content-length');
      if (length !== null && (!/^\d{1,7}$/.test(length) || Number(length) >= SECRETS_FRAME_LIMIT)) return secretsFailure('invalid_request');
      let input;
      try {
        input = secretsRequest(await actionJson(request, SECRETS_FRAME_LIMIT - 1, new TextDecoder('utf-8', { fatal: true, ignoreBOM: true })));
      } catch { return secretsFailure('invalid_request'); }
      const proof = request.headers.get(SECRETS_TOKEN_HEADER);
      const prepared = await prepareSecretsFrame(config, input, proof);
      if ('error' in prepared) return secretsFailure(prepared.error);
      let reply: unknown;
      try { reply = await exchangeSecrets(config, prepared.frame, AbortSignal.any([request.signal, shutdown.signal])); }
      catch { /* Missing producer replies use the fixed unavailable error, with no retry. */ }
      const result = decodeSecretsReply(input, reply, proof);
      if (input.op !== 'list' && input.op !== 'audit' && input.op !== 'vault_status' && input.op !== 'vault_keys') {
        console.error(JSON.stringify({ event: 'secrets_management', op: input.op, outcome: result.ok ? 'ok' : result.error }));
      }
      return result.ok ? json(result) : secretsFailure(result.error);
    });
  }

  /** Reads a Quota control or one audit page, accepting only a single decimal `before` cursor. */
  async function quotaRead(url: URL, path: string, service: PlanService | PriorityService | LabelService | undefined): Promise<Response> {
    if (!service) throw new HubError('unsupported_capability');
    if (url.pathname === path) {
      if (url.search) throw new HubError('invalid_request');
      return json(await service.list());
    }
    if (url.pathname !== path + '/audit') throw new HubError('not_found');
    const before = url.searchParams.get('before');
    if (url.searchParams.size > (before === null ? 0 : 1) || before !== null && !/^[1-9]\d{0,15}$/.test(before)) throw new HubError('invalid_request');
    return json(await service.audit(before === null ? null : Number(before)));
  }

  /** Reads one attempt's status. */
  async function redeemStatus(url: URL): Promise<Response> {
    if (!options.redeem) throw new HubError('unsupported_capability');
    const id = parseInput(() => REQUEST_ID(url.pathname.slice(REDEEM_PATH.length + 1)));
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
      const url = new URL(request.url);
      if (url.pathname === SECRETS_PATH) {
        if (!host || host !== options.localHost && host !== publicHost || request.url.length > 8192) return secretsFailure('invalid_request');
        if (!allowedOrigin) return secretsFailure('forbidden');
        return await secretsSubmit(request, url, host, transport).catch(() => secretsFailure('unavailable'));
      }
      if (!host || host !== options.localHost && host !== publicHost || request.url.length > 8192) {
        throw new HubError('invalid_request');
      }
      const memoryManagement = url.pathname === DUPLICATE_CHECK_START_PATH || url.pathname === MEMORY_SETTINGS_PATH || url.pathname === NOTE_PRIORITY_PATH;
      if (!allowedOrigin) throw new HubError(url.pathname === DOCKER_ACTION_PATH || memoryManagement ? 'forbidden' : 'invalid_request');
      if (request.method === 'POST' && url.pathname === REDEEM_PATH) return await redeemAdmitted(() => redeemSubmit(request, url));
      if (request.method === 'POST' && (url.pathname === PRIORITY_PATH + '/set' || url.pathname === PRIORITY_PATH + '/clear')) {
        const action = url.pathname.endsWith('/set') ? 'set' : 'clear';
        return await redeemAdmitted(() => quotaWrite(request, url, action, PRIORITY_HEADER, PRIORITY_HEADER_VALUE, options.priority, priorityWriteRequest));
      }
      if (request.method === 'POST' && (url.pathname === PLAN_PATH + '/set' || url.pathname === PLAN_PATH + '/clear')) {
        const action = url.pathname.endsWith('/set') ? 'set' : 'clear';
        return await redeemAdmitted(() => quotaWrite(request, url, action, PLAN_HEADER, PLAN_HEADER_VALUE, options.plan, planWriteRequest));
      }
      if (request.method === 'POST' && (url.pathname === LABEL_PATH + '/set' || url.pathname === LABEL_PATH + '/clear')) {
        const action = url.pathname.endsWith('/set') ? 'set' : 'clear';
        return await redeemAdmitted(() => quotaWrite(request, url, action, LABEL_HEADER, LABEL_HEADER_VALUE, options.label, labelWriteRequest));
      }
      if (memoryManagement) {
        if (request.method !== 'POST') {
          const response = errorResponse(new HubError('method_not_allowed'), requestId);
          response.headers.set('Allow', 'POST');
          return response;
        }
        return await redeemAdmitted(() => url.pathname === NOTE_PRIORITY_PATH ? memoryNotePriority(request, url, host, transport)
          : url.pathname === MEMORY_SETTINGS_PATH ? memorySettings(request, url, host, transport) : duplicateCheckStart(request, url, host, transport));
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
      if (url.pathname === PLAN_PATH || url.pathname.startsWith(PLAN_PATH + '/')) return await redeemAdmitted(() => quotaRead(url, PLAN_PATH, options.plan));
      if (url.pathname === LABEL_PATH || url.pathname.startsWith(LABEL_PATH + '/')) return await redeemAdmitted(() => quotaRead(url, LABEL_PATH, options.label));
      if (url.pathname === PRIORITY_PATH || url.pathname.startsWith(PRIORITY_PATH + '/')) return await redeemAdmitted(() => quotaRead(url, PRIORITY_PATH, options.priority));
      if (!url.pathname.startsWith('/api/') && url.pathname !== '/api') return await staticAsset(url, request, options.webRoot);
      const query = parseInput(() => parseApiRequest(url));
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
      return error instanceof LabelError ? labelErrorResponse(error, requestId) : error instanceof PlanError ? planErrorResponse(error, requestId) : error instanceof PriorityError ? priorityErrorResponse(error, requestId)
        : error instanceof DuplicateStartError ? duplicateStartErrorResponse(error, requestId)
          : error instanceof NotePriorityError ? notePriorityErrorResponse(error, requestId)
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

  return { fetch, close, maxRequestBodySize: options.secrets ? SECRETS_FRAME_LIMIT : ACTION_BODY_LIMIT };
}
