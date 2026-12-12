/** Versioned read route map with typed parameters and success decoders. */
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
import { type Decoded, array, invalid, nullable, object, oneOf, text } from './schema.ts';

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
} as const;

/** A supported v1 route name. */
export type RouteName = keyof typeof API_ROUTES;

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

/** Decodes a request by its explicit route, returning null for an unknown path. Throws for invalid parameters. */
export function parseApiRequest(url: URL) {
  if (!url.pathname.startsWith(`${API_PREFIX}/`)) return null;
  const path = url.pathname.slice(API_PREFIX.length).split('/');
  for (const [route, template] of Object.entries(API_ROUTES) as [RouteName, string][]) {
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
