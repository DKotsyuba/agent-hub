/**
 * Read-only Agent Memory source: workspace status and compact search through the resident's Unix socket.
 *
 * The resident speaks one `{version:1, selection, method}` JSON line per connection and answers with a text page
 * (`{version:1, result:{text, cursor, data?}}` or `{version:1, error}`). Hub sends exactly these methods: `status`,
 * `search`, and for notes `note_list`, `show` of a `note-N` reference and `review_digest` without `ack`. Never
 * `refresh`, `register`, `unregister` or any note write. The reply is projected into typed DTOs here. A resident older
 * than the `Progress {json}` status line, or one that omits a report field, still projects: every missing field
 * becomes null; one without note methods closes the connection on them and the notes read reports `unsupported`.
 */
import { readFile, lstat } from 'node:fs/promises';
import { isAbsolute, join } from 'node:path';
import { MEMORY_SEARCH, type ApiRequest, type MemoryHit, type MemoryNotesDigest, type MemoryNotesPage, type MemoryNotesSummary, type MemoryOverview, type MemorySearch, type MemoryState, type MemoryWorkspace, type Observation, resourceId } from '@agent-hub/domain';
import { HubError } from './errors.ts';
import { LINE_LIMIT, clean, code, finite, record, str, whole } from './memory-text.ts';
import { SHOW_CONCURRENCY, mapLimited, parseDigest, parseNoteList, parseNoteShow } from './memory-notes.ts';
import { exchange, QuotaRedeemError, type QuotaEndpoint } from './redeem.ts';

/** The resident answers within its own read deadline; one status page is small. */
const TIMEOUT_MS = 5000;
/** A status report fits the 8 KiB page budget; a longer report continues through cursors. */
const STATUS_PAGES = 4;
/** Most workspaces the page lists, and most read at once. */
const WORKSPACE_LIMIT = 16;
/** Config files are tiny; the observer applies the same bound. */
const CONFIG_LIMIT = 64 * 1024;
/** Evidence lines kept per search hit. */
const LINES_PER_HIT = 4;

/** Default resident socket on Linux; the socket owner is trusted only when its directory has the same owner. */
const DEFAULT_SOCKET = '/run/agent-memory/memory.sock';

/** Where the resident is and which workspaces Hub shows; the list is empty when the resident serves a single workspace. */
export interface MemoryConfig { socket: string; uid: number | null; workspaces: string[] }

/** Reads the optional `memory` block of the same connection file as Agent Quota; a malformed block disables the source. */
export async function resolveMemoryConfig(env: NodeJS.ProcessEnv = process.env, platform: string = process.platform): Promise<MemoryConfig | null> {
  const fallback: MemoryConfig | null = platform === 'linux' ? { socket: DEFAULT_SOCKET, uid: null, workspaces: [] } : null;
  const explicit = env.AGENT_HUB_CONFIG;
  let paths: string[];
  if (explicit !== undefined) {
    if (!isAbsolute(explicit)) return null;
    paths = [explicit];
  } else {
    const home = env.HOME && isAbsolute(env.HOME) ? env.HOME : null;
    const config = env.XDG_CONFIG_HOME && isAbsolute(env.XDG_CONFIG_HOME) ? env.XDG_CONFIG_HOME : home ? join(home, '.config') : null;
    paths = [...(config ? [join(config, 'dev.agent-mcp.hub', 'connections.json')] : []), '/etc/agent-hub/connections.json'];
  }
  for (const path of paths) {
    let bytes: Buffer;
    try { bytes = await readFile(path); } catch (error) {
      if ((error as NodeJS.ErrnoException).code === 'ENOENT' && explicit === undefined) continue;
      return null;
    }
    if (bytes.length > CONFIG_LIMIT) return null;
    try {
      const block = (JSON.parse(bytes.toString('utf8')) as { memory?: Record<string, unknown> }).memory;
      if (block === undefined) return fallback;
      if (block === null || typeof block !== 'object' || Array.isArray(block)) return null;
      const socket = block.socket === undefined ? fallback?.socket : block.socket;
      const uid = block.server_uid === undefined ? null : block.server_uid;
      const names = block.workspaces === undefined ? [] : block.workspaces;
      if (typeof socket !== 'string' || !isAbsolute(socket) || (uid !== null && !(Number.isSafeInteger(uid) && (uid as number) >= 0))
        || !Array.isArray(names) || names.length > WORKSPACE_LIMIT || !names.every(name => typeof name === 'string' && isName(name))) return null;
      return { socket, uid: uid as number | null, workspaces: [...new Set(names as string[])] };
    } catch { /* A malformed config disables the source rather than guessing another endpoint. */ }
    return null;
  }
  return fallback;
}

/** A workspace name Hub accepts in a URL. */
function isName(value: string): boolean {
  try { resourceId(value); return true; } catch { return false; }
}

/** Failure texts the resident writes into its service line when a refresh does not complete. */
const FAILURE = /^(?:refresh failed|first build failed|refresh worker failed)/;

/** The structured `Progress` line, tolerant of fields a newer or older resident adds or omits. */
function progressLine(page: string): Record<string, unknown> | null {
  const line = page.split('\n').find(row => row.startsWith('Progress '));
  if (!line) return null;
  try { return record(JSON.parse(line.slice('Progress '.length))); } catch { return null; }
}

/** The service line's running-build part, `building: indexing, 23 s elapsed, 97970 chunks; last result: …`. */
function legacyBuild(service: string): { phase: string; elapsedMs: number | null; chunks: number | null; last: string | null } | null {
  const match = /^building: ([^,;]+)((?:, [^;]*)?)(?:; last result: (.*))?$/.exec(service);
  if (!match) return null;
  const elapsed = /(\d+) s elapsed/.exec(match[2]);
  const chunks = /(\d+) chunks/.exec(match[2]);
  return { phase: match[1], elapsedMs: elapsed ? Number(elapsed[1]) * 1000 : null, chunks: chunks ? Number(chunks[1]) : null, last: match[3] ?? null };
}

/** Seconds in each unit of the resident's coarse ages such as `45s ago` or `3m ago`. */
const AGE_UNIT: Record<string, number> = { s: 1, m: 60, h: 3600, d: 86_400 };

/** Fetch status lines, one per remote member, keyed by member name. */
function fetchLines(lines: string[]) {
  const board = new Map<string, { base: string; outcome: 'pending' | 'updated' | 'unchanged' | 'failed'; ageSeconds: number | null; error: string | null }>();
  let seconds: number | null = null;
  let disabled = false;
  let seen = false;
  for (const line of lines) {
    const head = /^Fetch every (\d+)s$/.exec(line);
    if (head) { seen = true; seconds = Number(head[1]); continue; }
    if (line.startsWith('Fetch disabled')) { seen = true; disabled = true; continue; }
    const row = /^ {2}(\S+) (\S+): (pending|updated|unchanged|failed)(?: (\d+)([smhd]) ago)?(?:: (.*))?$/.exec(line);
    if (row) board.set(row[1], { base: row[2], outcome: row[3] as 'pending', ageSeconds: row[4] ? Number(row[4]) * AGE_UNIT[row[5]] : null, error: row[6] ? clean(row[6]) : null });
  }
  return { board, seconds, disabled, seen };
}

/** Pool health of the last build, when its report carries it. */
function poolHealth(report: Record<string, unknown>): MemoryWorkspace['pool'] {
  const health = report.pool_health;
  if (health === null || typeof health !== 'object' || Array.isArray(health)) return null;
  const fields = health as Record<string, unknown>;
  return {
    reachable: fields.reachable === true, poolsSeen: whole(fields.pools_seen), poolsInScope: whole(fields.pools_in_scope),
    poolsLinked: whole(fields.pools_linked), runAttestations: whole(fields.run_attestations),
  };
}

/** The status page's `Notes: 412 live (fact 120, gotcha 88) · 9 unverified (oldest 2026-12-07) · 14 stale · 3 open tasks` line. */
export function parseNotesLine(page: string): MemoryNotesSummary | null {
  const line = page.split('\n').find(row => row.startsWith('Notes: '));
  if (!line) return null;
  const parts = line.slice('Notes: '.length).split(' · ');
  const live = /^(\d+) live(?: \(([^)]*)\))?$/.exec(parts[0]);
  if (!live) return null;
  const find = (pattern: RegExp) => parts.slice(1).map(part => pattern.exec(part)).find(match => match !== null) ?? null;
  const unverified = find(/^(\d+) unverified(?: \(oldest (\d{4}-\d{2}-\d{2})\))?$/);
  const categories = (live[2] ?? '').split(', ').flatMap(item => {
    const match = /^([a-z][a-z0-9_-]{0,31}) (\d+)$/.exec(item);
    return match ? [{ name: match[1], count: Number(match[2]) }] : [];
  });
  const open = find(/^(\d+) open tasks?$/);
  // Agent Memory 0.8.8+ appends `N backlog tasks` only when it is above zero.
  const backlog = find(/^(\d+) backlog tasks?$/);
  const pending = find(/^(\d+) pending projection$/);
  return {
    live: Number(live[1]), unverified: unverified ? Number(unverified[1]) : 0, oldest: unverified?.[2] ?? null,
    stale: Number(find(/^(\d+) stale$/)?.[1] ?? 0), openTasks: open ? Number(open[1]) : null,
    backlogTasks: backlog ? Number(backlog[1]) : open ? 0 : null, pending: pending ? Number(pending[1]) : null, categories,
  };
}

/** Projects one resident status page; throws when the page is not a status page at all. */
export function parseMemoryStatus(page: string): MemoryWorkspace {
  const lines = page.split('\n');
  const name = /^Workspace (\S+)$/.exec(lines[0] ?? '')?.[1];
  const service = /^Service (.*)$/.exec(lines[1] ?? '')?.[1];
  if (!name || service === undefined) throw new TypeError('not a status page');
  const jsonAt = lines.findIndex((line, index) => index > 1 && line === '{');
  const header = lines.slice(2, jsonAt < 0 ? undefined : jsonAt);
  let report: Record<string, unknown> | null = null;
  if (jsonAt >= 0) {
    // The pretty-printed report ends at the first closing brace in column 0; a 0.8 resident appends its `Notes:` line after it.
    const closeAt = lines.findIndex((line, index) => index > jsonAt && line === '}');
    try { report = record(JSON.parse(lines.slice(jsonAt, closeAt < 0 ? undefined : closeAt + 1).join('\n'))); } catch { report = null; }
  }
  const structured = progressLine(page);
  const legacy = legacyBuild(service);
  const running = structured ? structured.running === true : legacy !== null;
  const last = running
    ? (structured ? str(structured.last) : legacy?.last ? clean(legacy.last) : null)
    : structured && str(structured.last) ? str(structured.last) : clean(service) || null;
  const failed = structured ? structured.failed === true && !running : FAILURE.test(service);
  const state: MemoryState = running ? 'building' : failed ? 'failed' : report ? 'ready' : 'unbuilt';
  const fetch = fetchLines(header);
  const revisions = record(report?.revisions);
  const bases = record(report?.bases);
  const members = Object.keys(revisions).sort().map(member => {
    const board = fetch.board.get(member);
    const revs = revisions[member];
    return {
      name: clean(member, 80), base: str(bases[member]) ?? board?.base ?? null,
      revisions: Array.isArray(revs) ? revs.filter((rev): rev is string => typeof rev === 'string').map(rev => rev.slice(0, 40)) : [],
      fetch: board ? { outcome: board.outcome, ageSeconds: board.ageSeconds, error: board.error } : null,
    };
  });
  // A fetched repository that holds no snapshot revision yet still belongs in the list.
  for (const [member, board] of fetch.board) {
    if (!members.some(item => item.name === member)) members.push({ name: clean(member, 80), base: board.base, revisions: [], fetch: { outcome: board.outcome, ageSeconds: board.ageSeconds, error: board.error } });
  }
  const provider = record(report?.embedding_provider);
  const embedded = whole(report?.embedded_chunks);
  const sources = Object.entries(record(report?.sources)).flatMap(([kind, value]) => whole(value) === null ? [] : [{ kind: clean(kind, 40), count: whole(value)! }])
    .sort((a, b) => b.count - a.count || a.kind.localeCompare(b.kind));
  const builtAt = whole(report?.built_at_unix);
  const progress = running ? {
    phase: structured ? str(structured.phase) : legacy?.phase ?? null,
    percent: structured ? whole(structured.percent) : null,
    elapsedMs: structured ? whole(structured.elapsed_ms) : legacy?.elapsedMs ?? null,
    filesDone: structured ? whole(structured.files_done) : null, filesTotal: structured ? whole(structured.files_total) : null,
    chunks: structured ? whole(structured.chunks) : legacy?.chunks ?? null,
    inputsDone: structured ? whole(structured.inputs_done) : null, inputsTotal: structured ? whole(structured.inputs_total) : null,
    etaMs: structured ? whole(structured.eta_ms) : null,
  } : null;
  return {
    name: clean(name, 80), state, summary: clean(service), lastResult: last,
    failure: state === 'failed' ? last : null, structured: structured !== null, progress,
    build: report && Object.keys(report).length ? {
      builtAtMs: builtAt === null ? null : builtAt * 1000, mode: str(report.mode), seconds: finite(report.seconds),
      chunks: whole(report.chunks), files: whole(report.files), commits: whole(report.history_commits_read),
      reports: whole(report.archived_reports), indexBytes: whole(report.database_bytes), sources,
    } : null,
    members,
    fetch: fetch.seen ? { seconds: fetch.seconds, disabled: fetch.disabled } : null,
    warnings: Array.isArray(report?.warnings) ? report.warnings.filter((item): item is string => typeof item === 'string').slice(0, 20).map(item => clean(item)) : [],
    pool: report ? poolHealth(report) : null,
    embedding: report && (embedded !== null || provider.model !== undefined) ? {
      model: str(provider.model), host: str(provider.host), dimensions: whole(provider.dimensions),
      embeddedChunks: embedded, reusedVectors: whole(report.reused_vectors), tokens: whole(report.embedding_tokens),
      estimatedUsd: finite(report.estimated_embedding_usd),
    } : null,
    notes: parseNotesLine(page),
  };
}

/** Projects one search page into ranked hits with their first evidence lines. */
export function parseMemorySearch(workspace: string, query: string, text: string, more: boolean): MemorySearch {
  const hits: MemoryHit[] = [];
  let hit: MemoryHit | null = null;
  for (const raw of text.split('\n')) {
    const head = /^(\d{1,3})\. \[([^\]]{1,40})\] (\S+)(.*)$/.exec(raw);
    if (head) {
      hit = { rank: Number(head[1]), role: clean(head[2], 40), reference: clean(head[3], 400), current: head[4].includes('(current)'), lines: [] };
      hits.push(hit);
      continue;
    }
    if (!hit || !/^\s/.test(raw)) { hit = null; continue; }
    const body = raw.trim();
    if (!body || body === '…' || hit.lines.length >= LINES_PER_HIT) continue;
    // Numbered evidence keeps its own indentation; an unnumbered preview line is only trimmed.
    const numbered = /^ *(\d{1,9}) {2}(.*)$/.exec(raw);
    hit.lines.push(numbered ? { line: Number(numbered[1]), text: code(numbered[2]) } : { line: null, text: clean(body, LINE_LIMIT) });
  }
  return { workspace, query, hits: hits.slice(0, MEMORY_SEARCH.max), more };
}

/** A notes read that the resident answered with a structured error page (`data.error`) is a refusal, not data. */
function refused(data: Record<string, unknown>): void {
  if (data.error === undefined) return;
  const field = record(data.error).code;
  throw new MemoryError(typeof field === 'string' && /^[a-z][a-z0-9_]{0,63}$/.test(field) ? field : 'invalid_query');
}

/** A resident refusal or an unreadable reply, as a safe code. */
export class MemoryError extends Error {
  constructor(readonly code: string) { super(code); }
}

/** One resident page: its text, a continuation and the structured `data` of the notes methods (empty for the others). */
interface Reply { text: string; cursor: string | null; data: Record<string, unknown> }

/** Unwraps `{version:1, result|error}`; an unknown version is incompatible, not unavailable. */
function unwrap(reply: unknown): Reply {
  const fields = record(reply);
  if (fields.version !== 1) throw new MemoryError('incompatible');
  if (typeof fields.error === 'string') throw new MemoryError(/^[a-z][a-z0-9_]{0,63}$/.test(fields.error) ? fields.error : 'request_unavailable');
  const result = record(fields.result);
  if (typeof result.text !== 'string') throw new MemoryError('invalid');
  return { text: result.text, cursor: typeof result.cursor === 'string' ? result.cursor : null, data: record(result.data) };
}

/** Creates the memory reader. The endpoint is resolved per call so configuration changes apply without a restart. */
export function createMemoryService(resolve: () => Promise<MemoryConfig | null> = () => resolveMemoryConfig(), options: { timeoutMs?: number } = {}) {
  const timeoutMs = options.timeoutMs ?? TIMEOUT_MS;

  /** One bounded exchange; transport trouble is a retryable unavailable source. */
  async function call(config: MemoryConfig, request: Record<string, unknown>): Promise<Reply> {
    let owner = config.uid;
    if (owner === null) {
      try { owner = (await lstat(config.socket)).uid; } catch { throw new HubError('source_unavailable'); }
    }
    try { return unwrap(await exchange({ socket: config.socket, uid: owner } satisfies QuotaEndpoint, { version: 1, ...request }, timeoutMs)); }
    catch (error) {
      if (error instanceof QuotaRedeemError) throw new HubError('source_unavailable');
      throw error;
    }
  }

  /** The full status page of one workspace, following continuation cursors. */
  async function status(config: MemoryConfig, workspace: string | null): Promise<MemoryWorkspace> {
    let text = '';
    let cursor: string | null = null;
    for (let page = 0; page < STATUS_PAGES; page++) {
      const reply = await call(config, { selection: workspace === null ? {} : { workspace }, ...(cursor ? { cursor } : {}), method: 'status' });
      text += reply.text;
      if (!reply.cursor) return parseMemoryStatus(text);
      cursor = reply.cursor;
    }
    return parseMemoryStatus(text);
  }

  /** Whether a failed notes call means the resident has no note methods: it still answers status, or says so itself. */
  async function withoutNotes(config: MemoryConfig, workspace: string, error: unknown): Promise<boolean> {
    if (error instanceof MemoryError) return error.code === 'notes_unavailable';
    if (!(error instanceof HubError) || error.code !== 'source_unavailable') return false;
    try { await status(config, workspace); return true; } catch { return false; }
  }

  return {
    /** Status of every configured workspace, or of the one workspace a single-workspace resident serves. */
    async overview(): Promise<MemoryOverview> {
      const config = await resolve();
      if (!config) throw new HubError('source_unavailable');
      const names: (string | null)[] = config.workspaces.length ? config.workspaces : [null];
      const entries = await Promise.all(names.map(async name => {
        try {
          const workspace = await status(config, name);
          return { name: workspace.name, code: null, workspace };
        } catch (error) {
          if (error instanceof HubError && error.code === 'source_unavailable') throw error;
          // A resident that serves several projects cannot answer without a name: the list is simply not configured.
          if (name === null && error instanceof MemoryError && error.code === 'missing_selection') return null;
          return { name: name ?? 'workspace', code: error instanceof MemoryError ? error.code : 'invalid', workspace: null };
        }
      }));
      const listed = entries.filter(entry => entry !== null);
      // A resident that no entry can read the same way is a protocol problem, not a list of per-workspace refusals.
      for (const code of ['incompatible', 'invalid']) if (listed.length && listed.every(entry => entry.code === code)) throw new MemoryError(code);
      return { configured: config.workspaces.length > 0, workspaces: listed };
    },

    /**
     * One filtered page of notes with the detail of each note. A resident that reads status but does not answer note
     * methods yields `unsupported` instead of an error, so an older resident shows a notice rather than a failure.
     */
    async notes(query: NotesQuery): Promise<MemoryNotesPage> {
      const config = await resolve();
      if (!config) throw new HubError('source_unavailable');
      const args: Record<string, unknown> = { state: query.state, limit: query.limit };
      for (const key of ['category', 'label', 'status', 'assignee'] as const) if (query[key] !== null) args[key] = query[key];
      let reply: Reply;
      try {
        reply = await call(config, { selection: { workspace: query.workspace }, ...(query.after ? { cursor: query.after } : {}), method: 'note_list', arguments: args });
      } catch (error) {
        if (!await withoutNotes(config, query.workspace, error)) throw error;
        return { workspace: query.workspace, support: 'unsupported', state: query.state, category: query.category, total: 0, items: [], next: null };
      }
      refused(reply.data);
      const page = parseNoteList(query.workspace, query, reply.data);
      page.items = await mapLimited(page.items, SHOW_CONCURRENCY, async item => {
        try {
          const shown = await call(config, { selection: { workspace: query.workspace }, method: 'show', arguments: { reference: item.id } });
          return { ...item, detail: parseNoteShow(shown.text) };
        } catch { return item; }
      });
      return page;
    },

    /**
     * The resident's review digest of the unverified queue. It is requested only when the queue is not empty: the
     * resident answers the method through its note writer, which would otherwise create an empty notes store.
     * `ack` is never sent, so no notice is recorded.
     */
    async digest(workspace: string): Promise<MemoryNotesDigest> {
      const config = await resolve();
      if (!config) throw new HubError('source_unavailable');
      const queue = await call(config, { selection: { workspace }, method: 'note_list', arguments: { state: 'unverified', limit: 1 } });
      refused(queue.data);
      if ((whole(queue.data.total) ?? 0) === 0) return { workspace, unverified: 0, oldestAt: null, batch: null, sample: [], notify: false, why: null };
      const reply = await call(config, { selection: { workspace }, method: 'review_digest', arguments: {} });
      refused(reply.data);
      return parseDigest(workspace, reply.data);
    },

    /** One compact search; the resident's own error code is returned for an empty or refused query. */
    async search(workspace: string, query: string, k: number): Promise<MemorySearch> {
      const config = await resolve();
      if (!config) throw new HubError('source_unavailable');
      const reply = await call(config, { selection: { workspace }, method: 'search', arguments: { query, k, graph: false } });
      return parseMemorySearch(workspace, query, reply.text, reply.cursor !== null);
    },
  };
}

/** Memory capability injected into the HTTP handler. */
export type MemoryService = ReturnType<typeof createMemoryService>;

/** The memory routes. */
type Query = Extract<NonNullable<ApiRequest>, { route: 'memory' | 'memorySearch' | 'memoryNotes' | 'memoryNotesDigest' }>;
/** A normalized notes list request. */
type NotesQuery = Extract<NonNullable<ApiRequest>, { route: 'memoryNotes' }>;

/** Projects one read with its source observation; a missing socket or refusal never leaks producer detail. */
export async function readMemory(service: MemoryService | undefined, query: Query) {
  const now = Date.now();
  const observation = (outcome: Observation['outcome'], issue?: string): Observation =>
    ({ source: 'memory', outcome, producerAtMs: null, observedAtMs: now, ...(issue ? { issue: { code: issue } } : {}) });
  if (!service) return { data: null, observations: [observation('unavailable')] };
  try {
    if (query.route === 'memory') {
      const data = await service.overview();
      const failed = data.workspaces.filter(entry => entry.workspace === null);
      if (failed.length === data.workspaces.length && failed.length) return { data, observations: [observation('unavailable', failed[0].code ?? undefined)] };
      return { data, observations: [observation(failed.length ? 'partial' : data.workspaces.length ? 'ok' : 'missing')] };
    }
    if (query.route === 'memoryNotes') {
      const data = await service.notes(query);
      return { data, observations: [observation(data.support === 'unsupported' ? 'incompatible' : 'ok')] };
    }
    if (query.route === 'memoryNotesDigest') {
      const data = await service.digest(query.workspace);
      return { data, observations: [observation(data.unverified ? 'ok' : 'missing')] };
    }
    const data = await service.search(query.workspace, query.q, query.k);
    return { data, observations: [observation(data.hits.length ? 'ok' : 'missing')] };
  } catch (error) {
    if (error instanceof MemoryError) {
      const outcome = error.code === 'incompatible' ? 'incompatible' : error.code === 'invalid' ? 'invalid' : 'unavailable';
      return { data: null, observations: [observation(outcome, outcome === 'unavailable' ? error.code : undefined)] };
    }
    return { data: null, observations: [observation('unavailable')] };
  }
}
