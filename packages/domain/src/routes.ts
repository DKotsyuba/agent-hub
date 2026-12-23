/** Versioned HTTP routes with typed parameters and success decoders. */
import { API_PREFIX, API_VERSION, PAGE_LIMITS, opaque, pagedResponse, resourceId, response } from './common.ts';
import { INTERVALS, detailScope, topic } from './events.ts';
import { modelSeries, modelStats, speedBucket, speedGrouping, speedWindow, statsLabel } from './model-speed.ts';
import { taskGrouping, taskStats, taskWindow } from './tasks.ts';
import { MEMORY_SEARCH, memoryOverview, memorySearch } from './memory.ts';
import { NOTE_CATEGORIES, NOTE_LIMITS, NOTE_STATES, memoryNotesDigest, memoryNotesPage } from './memory-notes.ts';
import { DUPLICATE_CORPORA, DUPLICATE_HISTORY, DUPLICATE_LABELS, DUPLICATE_MODES, duplicateCursor, memoryDuplicateCandidates, memoryDuplicateCheck, memoryDuplicateGroups, memoryDuplicates } from './memory-duplicates.ts';
import { documentId, documentKinds, documentStatuses, memoryDocument, memoryDocumentRevision, memoryDocuments } from './memory-documents.ts';
import { bridgeIncident, heldMessages, overview, quota } from './observations.ts';
import { POOL_SECTIONS, poolContent, poolDetail, poolHistory, poolRecord, poolSection, pools } from './pools.ts';
import { initialTask, runStatus, session, sessionDetail, sessionExport, sessionHistory, sessionResult } from './sessions.ts';
import { processBoundary, processId, processSourceId, sessionProcesses, sessionProcessOutput } from './processes.ts';
import { sessionSubagents, subagentId } from './subagents.ts';
import { SYSTEM_LIMITS, systemDirection, systemFilter, systemSnapshot, systemSort } from './system.ts';
import { type Decoded, type Decoder, array, bool, count, invalid, matching, nullable, object, oneOf, optional, tagged, text } from './schema.ts';
import { SECRETS_DOMAIN_LIMIT, isSecretsDomain } from './secrets-domains.ts';

/** Process readiness and fixture/live mode are independent of source availability. */
export const health = object({ ready: oneOf(true, false), apiVersion: oneOf(API_VERSION), release: text, mode: oneOf('live', 'fixture') });

/** Process and release metadata. */
export type Health = Decoded<typeof health>;

/** Exact v1 paths. The process and subagent views share the session path and are selected by its view query. */
export const API_ROUTES = {
  health: '/health', overview: '/overview', sessions: '/sessions', session: '/sessions/:id',
  sessionProcesses: '/sessions/:id', sessionProcessOutput: '/sessions/:id', sessionSubagents: '/sessions/:id',
  sessionHistory: '/sessions/:id/history', initialTask: '/sessions/:id/initial-task',
  sessionResult: '/sessions/:id/result', sessionExport: '/sessions/:id/export',
  pools: '/pools', pool: '/pools/:id', poolSection: '/pools/:id/sections/:section',
  poolHistory: '/pools/:id/history', poolContent: '/pools/:id/content/:field',
  poolRecord: '/pools/:id/records/:record', modelSpeed: '/model-speed', modelSpeedSeries: '/model-speed/series', tasks: '/tasks',
  memory: '/memory', memorySearch: '/memory/search', memoryNotes: '/memory/notes', memoryNotesDigest: '/memory/notes/digest',
  memoryDocuments: '/memory/documents', memoryDocument: '/memory/documents/:id', memoryDocumentRevision: '/memory/documents/:id/revisions/:revision',
  memoryDuplicates: '/memory/duplicates', memoryDuplicateGroups: '/memory/duplicates/groups',
  memoryDuplicateCandidates: '/memory/duplicates/candidates', memoryDuplicateCheck: '/memory/duplicates/check',
  quota: '/quota', system: '/system', incidents: '/bridge/incidents', held: '/bridge/held', events: '/events',
  secrets: '/secrets',
} as const;

/** A supported v1 route name. */
export type RouteName = keyof typeof API_ROUTES;

/** Secrets endpoint and the header carrying a legacy token or vault session when required. */
export const SECRETS_PATH = API_PREFIX + API_ROUTES.secrets;
export const SECRETS_TOKEN_HEADER = 'x-secrets-token';

/** UTF-8 bytes allowed in a Secrets socket frame, including its terminating newline. */
export const SECRETS_FRAME_LIMIT = 1024 * 1024;

/** Rejects unknown Secrets fields before decoding the known required and optional fields. */
function secretsObject<T extends Record<string, Decoder<unknown>>>(fields: T) {
  const project = object(fields);
  return (value: unknown, path = '$') => {
    if (!value || typeof value !== 'object' || Array.isArray(value) || Object.keys(value).some(key => !Object.hasOwn(fields, key))) {
      return invalid(path, 'exact Secrets object');
    }
    return project(value, path);
  };
}

/** Measures wire strings in UTF-8 bytes and rejects unpaired UTF-16 surrogates. */
function secretsText(limit: number, pattern?: RegExp): Decoder<string> {
  return (value, path = '$') => {
    const string = text(value, path);
    if (/[\uD800-\uDFFF]/u.test(string) || new TextEncoder().encode(string).length > limit || pattern?.test(string)) {
      return invalid(path, 'bounded Secrets text');
    }
    return string;
  };
}

/** Accepts an unsigned 32-bit Unix UID. */
const secretsUid: Decoder<number> = (value, path = '$') => {
  const uid = count(value, path);
  return uid <= 0xffff_ffff ? uid : invalid(path, 'Unix UID');
};

/** Accepts at most 64 UID grants. */
const secretsUids: Decoder<number[]> = (value, path = '$') => {
  if (!Array.isArray(value) || value.length > 64) return invalid(path, 'up to 64 UID grants');
  return array(secretsUid)(value, path);
};

/** Validates the old HTTPS field on legacy daemon metadata before redaction. */
const legacySecretsUrl: Decoder<string> = (value, path = '$') => {
  const raw = secretsText(2048, /[\s\u0000-\u001f\u007f-\u009f\\#]/)(value, path);
  if (!/^https:\/\/[^/@?#]+(?:[/?]|$)/i.test(raw)) return invalid(path, 'exact HTTPS URL');
  const url = new URL(raw);
  return url.hostname ? raw : invalid(path, 'exact HTTPS URL');
};

const secretsName = matching(/[A-Z][A-Z0-9_]{0,63}/, 'Secrets name');
const secretsValue = secretsText(8192, /[\u0000-\u001f\u007f-\u009f]/);
const secretsShared = {
  name: secretsName, description: secretsText(512), project: nullable(matching(/[A-Za-z0-9._-]{1,64}/, 'project slug')),
  uids: secretsUids, expires_at: nullable(count),
};

/** Accepts the producer's bounded list of unique exact host names. */
const secretsDomains: Decoder<string[]> = (value, path = '$') => {
  if (!Array.isArray(value) || value.length > SECRETS_DOMAIN_LIMIT) return invalid(path, 'up to 32 host names');
  const hosts = array(text)(value, path);
  return hosts.every(isSecretsDomain) && new Set(hosts).size === hosts.length ? hosts : invalid(path, 'unique host names');
};

/** Destination fields are absent from producers that predate allowed domains. */
const secretsDestinations = { domains: optional(secretsDomains), body: optional(bool) };

const secretsListRow = secretsObject({
  ...secretsShared, ...secretsDestinations, mode: oneOf('trusted', 'protected'), revision: count,
  url: optional(nullable(legacySecretsUrl)), method: optional(oneOf('GET', 'POST', null)),
});

/** Accepts redacted metadata and the old protected pair, and always removes endpoint data. */
function secretsMetadata(value: unknown, path = '$') {
  const { url, method, ...row } = secretsListRow(value, path);
  if ((url != null || method != null) && (row.mode !== 'protected' || url == null || method == null)) {
    return invalid(path, 'legacy protected destination pair');
  }
  if ((row.domains === undefined) !== (row.body === undefined)) return invalid(path, 'domains and body together');
  return { ...row, url: null, method: null };
}

const vaultHex = matching(/^[0-9a-f]{64}$/, '32 bytes in lowercase hex');
const vaultCode = matching(/[0-9a-f]{16}/, '16 lowercase hex characters');
const vaultMaterial = matching(/^(?!0{64}$)[0-9a-f]{64}$/, 'nonzero vault material');

/** Keeps a public identifier and each new wrapping key distinct within an enrollment. */
function enrollment<T extends { id: string; key: string; recovery?: string }>(decode: Decoder<T>): Decoder<T> {
  return (value, path = '$') => {
    const row = decode(value, path);
    if (row.id === row.key || row.id === row.recovery || row.key === row.recovery) return invalid(path, 'distinct vault fields');
    return row;
  };
}

/** Bounds the returned passkey list and rejects duplicate identifiers. */
const vaultIds: Decoder<string[]> = (value, path = '$') => {
  if (!Array.isArray(value) || !value.length || value.length > 8) return invalid(path, 'one to eight passkeys');
  const ids = array(vaultMaterial)(value, path);
  return new Set(ids).size === ids.length ? ids : invalid(path, 'unique passkey identifiers');
};

/** Exact HTTP allowlist. Session fields, wire wrappers and value retrieval stay outside this contract. */
export const secretsRequest = tagged('op', {
  vault_status: secretsObject({ op: oneOf('vault_status') }),
  vault_pair: secretsObject({ op: oneOf('vault_pair'), code: vaultCode }),
  vault_setup: enrollment(secretsObject({ op: oneOf('vault_setup'), id: vaultMaterial, key: vaultMaterial, recovery: vaultMaterial })),
  vault_unlock: secretsObject({ op: oneOf('vault_unlock'), key: vaultHex }),
  vault_activate: enrollment(secretsObject({ op: oneOf('vault_activate'), id: vaultMaterial, key: vaultMaterial, recovery: vaultMaterial })),
  vault_keys: secretsObject({ op: oneOf('vault_keys') }),
  vault_add: enrollment(secretsObject({ op: oneOf('vault_add'), id: vaultMaterial, key: vaultMaterial })),
  vault_remove: secretsObject({ op: oneOf('vault_remove'), id: vaultMaterial }),
  vault_recovery: secretsObject({ op: oneOf('vault_recovery'), recovery: vaultMaterial }),
  vault_logout: secretsObject({ op: oneOf('vault_logout') }),
  vault_lock: secretsObject({ op: oneOf('vault_lock') }),
  list: secretsObject({ op: oneOf('list') }),
  audit: secretsObject({ op: oneOf('audit') }),
  put: secretsObject({ op: oneOf('put'), ...secretsShared, ...secretsDestinations, value: secretsValue, mode: optional(oneOf('trusted')) }),
  rotate: secretsObject({ op: oneOf('rotate'), name: secretsName, revision: count, value: secretsValue }),
  grant: secretsObject({ op: oneOf('grant'), name: secretsName, revision: count, uids: secretsUids }),
  domains: secretsObject({ op: oneOf('domains'), name: secretsName, revision: count, domains: secretsDomains, body: bool }),
  revoke: secretsObject({ op: oneOf('revoke'), name: secretsName, revision: count }),
});

/** A checked Secrets owner request. */
export type SecretsRequest = Decoded<typeof secretsRequest>;

const secretsMutation = secretsObject({ ok: oneOf(true), data: secretsObject({ name: secretsName }) });
const vaultSession = secretsObject({ ok: oneOf(true), data: secretsObject({ session: vaultHex }) });
const vaultTicket = secretsObject({ ok: oneOf(true), data: secretsObject({ ticket: vaultHex, expires_in: oneOf(900) }) });
const vaultDone = secretsObject({ ok: oneOf(true), data: secretsObject({ done: oneOf(true) }) });

/** Operation-specific successful envelopes with exact field projection. */
export const SECRETS_SUCCESSES = {
  vault_status: secretsObject({ ok: oneOf(true), data: secretsObject({ mode: oneOf('uninitialized', 'legacy', 'passkey'), locked: bool }) }),
  vault_pair: vaultTicket, vault_setup: vaultSession, vault_unlock: vaultSession, vault_activate: vaultSession,
  vault_keys: secretsObject({ ok: oneOf(true), data: secretsObject({ ids: vaultIds }) }),
  vault_add: vaultDone, vault_remove: vaultDone, vault_recovery: vaultDone, vault_logout: vaultDone, vault_lock: vaultDone,
  list: secretsObject({ ok: oneOf(true), data: array(secretsMetadata) }),
  // Old audit entries can still describe a request made before HTTP use was removed.
  audit: secretsObject({ ok: oneOf(true), data: array(secretsObject({
    at: count, uid: secretsUid, op: oneOf('list', 'audit', 'put', 'rotate', 'grant', 'domains', 'revoke', 'use', 'request', 'env'),
    name: nullable(secretsName), ok: bool,
    domain: optional(secretsText(253, /[^a-z0-9.-]/)), reason: optional(matching(/[a-z][a-z_]{0,63}/, 'reason code')),
    count: optional(count),
  })) }),
  put: secretsMutation, rotate: secretsMutation, grant: secretsMutation, domains: secretsMutation, revoke: secretsMutation,
};

/** Validates any Secrets success envelope when the submitted operation is unknown. */
function secretsSuccess(value: unknown, path = '$') {
  const data = (value as { data?: unknown } | null)?.data;
  if (Array.isArray(data)) {
    return data[0] && Object.hasOwn(data[0], 'at') ? SECRETS_SUCCESSES.audit(value, path) : SECRETS_SUCCESSES.list(value, path);
  }
  if (data && typeof data === 'object') {
    if (Object.hasOwn(data, 'mode')) return SECRETS_SUCCESSES.vault_status(value, path);
    if (Object.hasOwn(data, 'ticket')) return vaultTicket(value, path);
    if (Object.hasOwn(data, 'session')) return vaultSession(value, path);
    if (Object.hasOwn(data, 'ids')) return SECRETS_SUCCESSES.vault_keys(value, path);
    if (Object.hasOwn(data, 'done')) return vaultDone(value, path);
  }
  return secretsMutation(value, path);
}

/** Successful JSON response validators. Events have their own decoder in events.ts. */
export const API_RESPONSES = {
  health, overview: response(overview), sessions: pagedResponse(object({ items: array(session) })),
  session: response(sessionDetail), sessionProcesses: response(sessionProcesses), sessionProcessOutput: response(sessionProcessOutput), sessionSubagents: response(sessionSubagents), sessionHistory: pagedResponse(sessionHistory),
  initialTask: pagedResponse(initialTask), sessionResult: pagedResponse(sessionResult), sessionExport: pagedResponse(sessionExport),
  pools: pagedResponse(pools), pool: response(poolDetail), poolSection: pagedResponse(poolSection),
  poolHistory: pagedResponse(poolHistory), poolContent: pagedResponse(poolContent), poolRecord: pagedResponse(poolRecord),
  modelSpeed: response(nullable(modelStats)), modelSpeedSeries: response(nullable(modelSeries)), tasks: response(nullable(taskStats)),
  memory: response(nullable(memoryOverview)), memorySearch: response(nullable(memorySearch)),
  memoryNotes: response(nullable(memoryNotesPage)), memoryNotesDigest: response(nullable(memoryNotesDigest)),
  memoryDocuments: response(nullable(memoryDocuments)), memoryDocument: response(nullable(memoryDocument)),
  memoryDocumentRevision: response(nullable(memoryDocumentRevision)),
  memoryDuplicates: response(nullable(memoryDuplicates)), memoryDuplicateGroups: response(nullable(memoryDuplicateGroups)),
  memoryDuplicateCandidates: response(nullable(memoryDuplicateCandidates)), memoryDuplicateCheck: response(nullable(memoryDuplicateCheck)),
  quota: response(quota), system: response(nullable(systemSnapshot)),
  incidents: pagedResponse(object({ items: array(bridgeIncident) })), held: response(heldMessages),
  secrets: secretsSuccess,
} as const;

/** A successful response DTO indexed by route. */
export type ApiResponse<K extends keyof typeof API_RESPONSES> = Decoded<typeof API_RESPONSES[K]>;

/** Final normalized request states for each route. */
export type ApiRequest = ReturnType<typeof parseApiRequest>;

/** A single filter value bounded to a safe, small search string. */
function search(value: string): string {
  const normalized = value.trim();
  if (normalized.length > 200 || /[\u0000-\u001f\u007f]/.test(normalized)) return invalid('q', 'search text up to 200 characters');
  return normalized;
}

/** Converts an epoch millisecond, limit or interval from its exact decimal form. */
function integer(value: string): number {
  if (!/^(0|[1-9][0-9]{0,15})$/.test(value) || !Number.isSafeInteger(Number(value))) return invalid('query', 'nonnegative safe integer');
  return Number(value);
}

/** A note label as the resident stores it: lowercase letters, digits and `._/-`, at most 32 characters. */
function noteLabel(value: string): string {
  return /^[A-Za-z0-9._/-]{1,32}$/.test(value) ? value.toLowerCase() : invalid('label', 'label up to 32 characters');
}

/** A status keyword such as `in_progress`. */
function noteWord(value: string): string {
  return /^[a-z_]{1,20}$/.test(value) ? value : invalid('status', 'status keyword');
}

/** A task assignee: a Run agent id or short free text without control characters. */
function noteAssignee(value: string): string {
  return value.length >= 1 && value.length <= 80 && !/[\u0000-\u001f\u007f]/.test(value) ? value : invalid('assignee', 'assignee up to 80 characters');
}

/** The resident's list continuation, an offset such as `o20`. */
function noteAfter(value: string): string {
  return /^o[0-9]{1,6}$/.test(value) ? value : invalid('after', 'notes continuation');
}

/** Decodes observation query parameters. Unknown paths and POST-only actions return null. */
export function parseApiRequest(url: URL) {
  if (!url.pathname.startsWith(`${API_PREFIX}/`)) return null;
  const path = url.pathname.slice(API_PREFIX.length).split('/');
  for (const [route, template] of Object.entries(API_ROUTES) as [RouteName, string][]) {
    if (route === 'secrets') continue; // Registered HTTP route with its own POST-only request guard.
    const parts = template.split('/');
    if (parts.length !== path.length || !parts.every((part, index) => part.startsWith(':') || part === path[index])) continue;
    const params = new Map(parts.flatMap((part, index) => part.startsWith(':') ? [[part.slice(1), path[index]]] : []));
    return readRouteRequest(route, params, url.searchParams);
  }
  return null;
}

/** Produces typed, bounded, normalized fields and rejects aliases, duplicates or undeclared parameters. */
function readRouteRequest(route: RouteName, params: Map<string, string>, query: URLSearchParams) {
  const used = new Set<string>();
  const param = (key: string) => decodeURIComponent(params.get(key)!);
  const get = <T>(key: string, decode: (value: string) => T) => {
    used.add(key);
    const inputs = query.getAll(key);
    if (inputs.length > 1) return invalid(key, 'one query value');
    return inputs.length ? decode(inputs[0]) : null;
  };
  const done = <K extends RouteName, T extends object>(name: K, fields: T): { route: K } & T => {
    for (const key of query.keys()) if (!used.has(key)) invalid('query', 'declared query parameter');
    return { route: name, ...fields };
  };
  const id = () => resourceId(param('id'));
  const execution = () => get('execution', opaque);
  const cursor = () => ({ cursor: get('cursor', opaque) });
  const pagination = (max: number = PAGE_LIMITS.max) => {
    const limit = get('limit', integer) ?? PAGE_LIMITS.default;
    if (limit === 0) invalid('limit', 'positive page size');
    return { ...cursor(), limit: Math.min(limit, max) };
  };
  const period = () => {
    const from = get('from', integer), to = get('to', integer);
    if (from !== null && to !== null && from >= to) invalid('period', 'from earlier than to');
    return { from, to };
  };
  const history = () => ({
    edge: get('edge', oneOf('start', 'tail')),
    direction: get('direction', oneOf('older', 'newer')),
    ...pagination(),
  });
  const project = () => get('project', resourceId);
  const proposal = () => get('proposal', resourceId);
  switch (route) {
    case 'health': return done(route, {});
    case 'overview': return done(route, period());
    case 'sessions': return done(route, {
      status: get('status', value => ['active', 'finished', 'all'].includes(value)
        ? oneOf('active', 'finished', 'all')(value) : runStatus(value)) ?? 'all',
      project: project(), q: get('q', search) ?? '', ...period(), ...pagination(),
    });
    case 'session': {
      const view = get('view', oneOf('processes', 'process_output', 'subagents'));
      /** Preserves the execution sequence already displayed in the detail view. */
      const sequence = () => get('sequence', value => {
        const parsed = integer(value);
        return parsed >= 1 && parsed <= 0xffff_ffff ? parsed : invalid('sequence', 'positive u32');
      }) ?? invalid('sequence', 'execution sequence');
      if (view === 'processes') return done('sessionProcesses', { id: id(), execution: execution(), sequence: sequence() });
      if (view === 'subagents') return done('sessionSubagents', { id: id(), execution: execution(), sequence: sequence() });
      if (view === 'process_output') {
        const lines = get('lines', integer) ?? 80;
        if (lines < 1 || lines > 200) invalid('lines', '1 to 200');
        return done('sessionProcessOutput', {
          id: id(), execution: execution(), sequence: sequence(), lines,
          boundary: get('boundary', processBoundary) ?? invalid('boundary', 'process execution boundary'),
          process: get('process', processId) ?? invalid('process', 'process ID'),
          source: get('source', processSourceId) ?? invalid('source', 'process source ID'),
        });
      }
      return done(route, { id: id(), execution: execution() });
    }
    case 'sessionHistory': return done(route, { id: id(), execution: execution(), subagent: get('subagent', subagentId), ...history() });
    case 'initialTask': return done(route, { id: id(), execution: execution(), ...cursor() });
    case 'sessionResult': return done(route, { id: id(), execution: execution(), ...cursor() });
    case 'sessionExport': return done(route, {
      id: id(), execution: execution(), mode: get('mode', oneOf('retained', 'exact')) ?? 'retained', ...cursor(),
    });
    case 'pools': return done(route, {
      state: get('state', oneOf('live', 'finished', 'open', 'closed', 'all')) ?? 'all', q: get('q', search) ?? '', ...pagination(),
    });
    case 'pool': return done(route, { id: id() });
    case 'poolSection': {
      const section = oneOf(...POOL_SECTIONS)(param('section'));
      return done(route, {
        id: id(), section, proposal: section === 'members' || section === 'deliveries' ? null : proposal(), ...pagination(),
      });
    }
    case 'poolHistory': return done(route, { id: id(), ...history() });
    case 'poolContent': {
      const field = oneOf('purpose', 'snapshot')(param('field'));
      return done(route, { id: id(), field, proposal: field === 'snapshot' ? proposal() : null, ...cursor() });
    }
    case 'poolRecord': return done(route, { id: id(), record: resourceId(param('record')), ...cursor() });
    case 'modelSpeed': return done(route, {
      window: get('window', speedWindow) ?? '24h', group_by: get('group_by', speedGrouping) ?? 'provider+model',
    });
    case 'tasks': return done(route, {
      window: get('window', taskWindow) ?? '7d', group_by: get('group_by', taskGrouping) ?? 'model',
    });
    case 'memory': return done(route, {});
    case 'memorySearch': {
      const q = get('q', search);
      const k = get('k', integer) ?? MEMORY_SEARCH.default;
      if (!q) invalid('q', 'nonempty search text');
      if (k < 1 || k > MEMORY_SEARCH.max) invalid('k', '1 to 20');
      return done(route, { workspace: get('workspace', resourceId) ?? invalid('workspace', 'workspace name'), q, k });
    }
    case 'memoryNotes': {
      const limit = get('limit', integer) ?? NOTE_LIMITS.default;
      if (limit < 1 || limit > NOTE_LIMITS.max) invalid('limit', '1 to 20');
      return done(route, {
        workspace: get('workspace', resourceId) ?? invalid('workspace', 'workspace name'),
        category: get('category', oneOf(...NOTE_CATEGORIES)), state: get('state', oneOf(...NOTE_STATES)) ?? 'active',
        label: get('label', noteLabel), status: get('status', noteWord), assignee: get('assignee', noteAssignee),
        after: get('after', noteAfter), limit,
      });
    }
    case 'memoryNotesDigest': return done(route, { workspace: get('workspace', resourceId) ?? invalid('workspace', 'workspace name') });
    case 'memoryDocuments': {
      const limit = get('limit', integer) ?? 20;
      if (limit < 1 || limit > 20) invalid('limit', '1 to 20');
      return done(route, {
        workspace: get('workspace', resourceId) ?? invalid('workspace', 'workspace name'),
        kind: get('kind', oneOf(...documentKinds)), status: get('status', oneOf(...documentStatuses)),
        label: get('label', noteLabel), after: get('after', noteAfter), limit,
      });
    }
    case 'memoryDocument': return done(route, {
      workspace: get('workspace', resourceId) ?? invalid('workspace', 'workspace name'), id: documentId(param('id')),
    });
    case 'memoryDocumentRevision': {
      const revision = integer(param('revision'));
      if (revision === 0) invalid('revision', 'positive revision');
      return done(route, { workspace: get('workspace', resourceId) ?? invalid('workspace', 'workspace name'),
        id: documentId(param('id')), revision });
    }
    case 'memoryDuplicates': {
      const history = get('history', integer) ?? DUPLICATE_HISTORY.default;
      if (history < 1 || history > DUPLICATE_HISTORY.max) invalid('history', '1 to 100');
      return done(route, { workspace: get('workspace', resourceId) ?? invalid('workspace', 'workspace name'), history });
    }
    case 'memoryDuplicateGroups': return done(route, {
      workspace: get('workspace', resourceId) ?? invalid('workspace', 'workspace name'),
      mode: get('mode', oneOf(...DUPLICATE_MODES)) ?? 'exact',
      crossOnly: (get('cross', oneOf('true', 'false')) ?? 'false') === 'true', after: get('after', duplicateCursor),
    });
    case 'memoryDuplicateCandidates': return done(route, {
      workspace: get('workspace', resourceId) ?? invalid('workspace', 'workspace name'),
      corpus: get('corpus', oneOf(...DUPLICATE_CORPORA)) ?? 'code', after: get('after', duplicateCursor),
    });
    case 'memoryDuplicateCheck': return done(route, {
      workspace: get('workspace', resourceId) ?? invalid('workspace', 'workspace name'),
      label: get('label', oneOf(...DUPLICATE_LABELS)), after: get('after', duplicateCursor),
    });
    case 'modelSpeedSeries': {
      const window = get('window', speedWindow) ?? '24h';
      const bucket = get('bucket', speedBucket) ?? (window === '24h' ? 'hour' : 'day');
      const model = get('model', statsLabel) ?? invalid('model', 'Agent Stats label');
      return done(route, { model, window, bucket });
    }
    case 'quota': return done(route, {});
    case 'system': {
      const limit = get('limit', integer) ?? SYSTEM_LIMITS.default;
      if (limit === 0) invalid('limit', 'positive row count');
      return done(route, {
        sort: get('sort', systemSort) ?? 'cpu', dir: get('dir', systemDirection) ?? 'desc',
        filter: get('filter', systemFilter) ?? 'all', q: get('q', search) ?? '', limit: Math.min(limit, SYSTEM_LIMITS.max),
      });
    }
    case 'incidents': return done(route, {
      ...period(), includeClosed: (get('includeClosed', oneOf('true', 'false')) ?? 'false') === 'true', ...pagination(),
    });
    case 'held': return done(route, {});
    case 'events': {
      used.add('topic');
      const topics = query.getAll('topic');
      if (!topics.length || topics.length > 16) invalid('topic', 'one to sixteen topics');
      const selected = [...new Set(topics.map(value => topic(value)))];
      const scopes = new Set(selected.map(detailScope).filter(Boolean));
      if (scopes.size > 1) invalid('topic', 'at most one selected resource');
      const interval = get('interval', value => oneOf(...INTERVALS)(integer(value))) ?? 3;
      return done(route, { topics: selected, interval });
    }
  }
}
