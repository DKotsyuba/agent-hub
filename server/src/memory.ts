/**
 * Agent Memory reads and private owner actions through the resident's Unix socket.
 *
 * The resident speaks one `{version:1, selection, method}` JSON line per connection and answers with a text page
 * (`{version:1, result:{text, cursor, data?}}` or `{version:1, error}`). Hub sends exactly these methods: `status`,
 * `search`, opt-in `workspace_list` when `memory.discover_workspaces === true` (falling back to the static
 * `memory.workspaces` list when the resident is unavailable or predates the method), for notes `note_list`, `show` of a
 * `note-N` reference and `review_digest` without `ack`, and for duplicates `duplicate_summary`, `duplicates`,
 * `duplicate_candidates` and `duplicate_check`. The guarded owner routes send `duplicate_check_start` after a fresh
 * `duplicate_check` read reported `can_start: true`. The `workspace_settings` method requires an explicitly eligible
 * workspace. The task priority route sends `note_update` with only the `priority` field, once, after a fresh `show`
 * confirmed a task at the expected revision. Hub has no Markdown migration route and never sends `markdown_migration`. Never `refresh`, `register`, `unregister` or any note write but that one priority field. Documents share the resident's note listing but belong to the
 * Documents view. A capable resident filters notes at the source, with bounded fallbacks for older releases.
 * The reply is projected into typed DTOs here. A resident older
 * than the `Progress {json}` status line, or one that omits a report field, still projects: every missing field
 * becomes null; the optional `data.vacuum` block of the first status page (notes cleanup) is projected by `parseMemoryVacuum`
 * and left out when absent; one without note methods closes the connection on them and the notes read reports `unsupported`.
 */
import { readFile, lstat } from 'node:fs/promises';
import { isAbsolute, join } from 'node:path';
import { DUPLICATE_CANDIDATE_LIMIT, MEMORY_SEARCH, type DuplicateCheckStartRequest, type DuplicateCheckStarted, memoryDocument, memoryDocumentRevision, memoryDocuments, type ApiRequest, type MemoryHit,
  type NoteDetail, type NotePriorityApplied, type NotePriorityWriteRequest, type MemoryNotesDigest, type MemoryNotesPage, type NoteItem, type MemoryNotesSummary, type MemoryOverview, type MemorySearch, type MemoryState, type MemoryVacuum, type MemoryVacuumRun, type MemoryWorkspace, type Observation, resourceId } from '@agent-hub/domain';
import { HubError } from './errors.ts';
import { LINE_LIMIT, clean, code, finite, record, str, whole } from './memory-text.ts';
import { DOCUMENT_CATEGORY, SHOW_CONCURRENCY, dropDocuments, isDocumentRow, mapLimited, noteRows, parseDigest, parseNoteList, parseNoteRow, parseNoteShow, parseNotesSummary } from './memory-notes.ts';
import { exchange, QuotaRedeemError, type QuotaEndpoint } from './redeem.ts';
import { DuplicateStartError, parseDuplicateCandidates, parseDuplicateCheck, parseDuplicateGroups, parseDuplicateStart, parseDuplicateSummary, unsupportedDuplicates } from './memory-duplicates.ts';
import { parseSettingsSnapshot, SettingsError, settingsRefusal, type SettingsRequest } from './settings.ts';
import { NotePriorityError } from './note-priority.ts';

/** The resident answers within its own read deadline; one status page is small. */
const TIMEOUT_MS = 5000;
/**
 * A start selects the candidates (computed once per index generation: seconds on a large workspace) and records the check
 * before it answers; the agents run afterwards. Bounded below the listener's 35 s idle timeout.
 */
const START_TIMEOUT_MS = 25_000;
/** Envelope errors meaning the resident does not allow this socket caller. */
const DENIED = new Set(['unauthorized', 'forbidden', 'permission_denied', 'peer_not_allowed', 'not_allowed']);
/** Full document and detailed note frames have a separate limit, plus the newline delimiter. */
const STRUCTURED_NOTE_REPLY_LIMIT = 256 * 1024 + 1;
/** A status report fits the 8 KiB page budget; a longer report continues through cursors. */
const STATUS_PAGES = 4;
/** Most workspaces the page lists, and most read at once. */
const WORKSPACE_LIMIT = 16;
/** Config files are tiny; the observer applies the same bound. */
const CONFIG_LIMIT = 64 * 1024;
/** The resident's largest `note_list` page. */
const NOTE_PAGE_MAX = 20;
/** Most `note_list` reads one notes page may spend skipping documents, so a run of documents cannot become an unbounded scan. */
const NOTE_SCAN_READS = 5;
/** Pages of stale documents read to count the live ones; beyond them the stale figure is withheld. */
const STALE_DOCUMENT_READS = 3;
/** Evidence lines kept per search hit. */
const LINES_PER_HIT = 4;

/** Default resident socket on Linux; the socket owner is trusted only when its directory has the same owner. */
const DEFAULT_SOCKET = '/run/agent-memory/memory.sock';

/**
 * Where the resident is and which workspaces Hub shows; `workspaces` is empty when the resident serves a single
 * workspace or relies solely on opt-in live discovery (`discoverWorkspaces`, from `memory.discover_workspaces`).
 */
export interface MemoryConfig { socket: string; uid: number | null; workspaces: string[]; discoverWorkspaces?: boolean }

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
      const discover = block.discover_workspaces === undefined ? false : block.discover_workspaces;
      if (typeof socket !== 'string' || !isAbsolute(socket) || (uid !== null && !(Number.isSafeInteger(uid) && (uid as number) >= 0))
        || !Array.isArray(names) || names.length > WORKSPACE_LIMIT || !names.every(name => typeof name === 'string' && isName(name))
        || typeof discover !== 'boolean') return null;
      return { socket, uid: uid as number | null, workspaces: [...new Set(names as string[])], ...(discover ? { discoverWorkspaces: true } : {}) };
    } catch { /* A malformed config disables the source rather than guessing another endpoint. */ }
    return null;
  }
  return fallback;
}

/** A workspace name Hub accepts in a URL. */
function isName(value: string): boolean {
  try { resourceId(value); return true; } catch { return false; }
}

/**
 * Extracts bounded, validated, deduplicated workspace names from a `workspace_list` reply's `data`,
 * or null when the resident refused or omitted the structured `data.workspaces` array.
 */
export function parseWorkspaceList(data: Record<string, unknown>): string[] | null {
  if (data.error !== undefined || !Array.isArray(data.workspaces)) return null;
  const seen = new Set<string>();
  const names: string[] = [];
  for (const item of data.workspaces) {
    if (typeof item !== 'string' || !isName(item) || seen.has(item)) continue;
    seen.add(item);
    names.push(item);
    if (names.length >= WORKSPACE_LIMIT) break;
  }
  return names;
}

/**
 * Merges static configured workspace names with discovered live names without mutating either input.
 * Invalid entries are dropped, static order is preserved first, duplicates are removed and the result is bounded to `WORKSPACE_LIMIT`.
 */
export function mergeWorkspaces(configured: readonly string[], discovered: readonly string[]): string[] {
  const seen = new Set<string>();
  const merged: string[] = [];
  for (const source of [configured, discovered]) {
    for (const name of source) {
      if (typeof name !== 'string' || !isName(name) || seen.has(name)) continue;
      seen.add(name);
      merged.push(name);
      if (merged.length >= WORKSPACE_LIMIT) return merged;
    }
  }
  return merged;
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

/** Longest model chain, operation list and operation name the cleanup card keeps from one reply. */
const VACUUM_LIMITS = { models: 8, actions: 16, name: 40 } as const;

/** One cleanup run object, or null when it is absent or has no usable state; every field is whitelisted and bounded. */
function vacuumRun(value: unknown): MemoryVacuumRun | null {
  if (value === null || typeof value !== 'object' || Array.isArray(value)) return null;
  const fields = value as Record<string, unknown>;
  const state = typeof fields.state === 'string' && /^[a-z][a-z0-9_-]{0,31}$/.test(fields.state) ? fields.state : null;
  if (state === null) return null;
  const counts = fields.by_action !== null && typeof fields.by_action === 'object' && !Array.isArray(fields.by_action) ? fields.by_action as Record<string, unknown> : null;
  const byAction = counts === null ? null : Object.entries(counts)
    .flatMap(([action, count]) => whole(count) === null || action.length > VACUUM_LIMITS.name || /[\u0000-\u001f\u007f]/.test(action) || !action.trim() ? [] : [{ action: action.trim(), count: whole(count)! }])
    .sort((a, b) => b.count - a.count || a.action.localeCompare(b.action)).slice(0, VACUUM_LIMITS.actions);
  const model = str(fields.model);
  return {
    state, model: model === null ? null : clean(model, 80), startedAtMs: whole(fields.started_at_ms), finishedAtMs: whole(fields.finished_at_ms),
    actions: whole(fields.actions), maxActions: whole(fields.max_actions), byAction,
  };
}

/**
 * The notes cleanup block of the first status page's `data`, or undefined when the resident does not publish it (or
 * publishes a malformed block), so the card can say the resident is older instead of guessing a state. Only the agreed
 * fields are projected: no agent ids, paths, error strings or configuration beyond the model names and the window.
 */
export function parseMemoryVacuum(data: Record<string, unknown>): MemoryVacuum | undefined {
  const raw = data.vacuum;
  if (raw === null || typeof raw !== 'object' || Array.isArray(raw)) return undefined;
  const fields = raw as Record<string, unknown>;
  if (typeof fields.enabled !== 'boolean') return undefined;
  return {
    enabled: fields.enabled,
    models: Array.isArray(fields.models) ? fields.models.flatMap(item => str(item) === null ? [] : [clean(str(item)!, 80)]).slice(0, VACUUM_LIMITS.models) : [],
    window: str(fields.window), nextAtMs: whole(fields.next_at_ms),
    lastRun: vacuumRun(fields.last_run), lastCompleted: vacuumRun(fields.last_completed),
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
export interface Reply { text: string; cursor: string | null; data: Record<string, unknown> }

/** Unwraps the versioned envelope. Structured methods with their own pagination can require an unpaged result. */
function unwrap(reply: unknown, unpaged = false): Reply {
  const fields = record(reply);
  if (fields.version !== 1) throw new MemoryError('incompatible');
  if (unpaged && 'error' in fields && (typeof fields.error !== 'string' || 'result' in fields)) throw new MemoryError('invalid');
  if (typeof fields.error === 'string') throw new MemoryError(/^[a-z][a-z0-9_]{0,63}$/.test(fields.error) ? fields.error : 'request_unavailable');
  const result = record(fields.result);
  if (typeof result.text !== 'string' || unpaged && result.cursor !== undefined && result.cursor !== null) throw new MemoryError('invalid');
  return { text: result.text, cursor: typeof result.cursor === 'string' ? result.cursor : null, data: record(result.data) };
}

/** The offset of a resident continuation such as `o20`; 0 without one, null for any other cursor. */
function offsetOf(cursor: string | null): number | null {
  if (cursor === null) return 0;
  const match = /^o(\d{1,9})$/.exec(cursor);
  return match ? Number(match[1]) : null;
}

/** One notes page assembled from resident pages: its rows, the continuation, the resident's total and whether a document was skipped. */
interface Scan { items: NoteItem[]; next: string | null; total: number; skipped: boolean }

/**
 * Fills one page of `limit` notes from the resident's listing, skipping document rows. `list` reads one resident page
 * at a cursor; `documents` is the matching document count (null when unknown). The continuation is the resident's own
 * offset cursor placed right after the last row used, and it is only set when a further note exists, unless the
 * bounded scan ran out first: then it points at the first row not read, so a page may come back short but the
 * remaining rows stay reachable. A continuation that is not an offset cannot be placed, so that page is taken whole.
 */
export async function scanNotes(list: (cursor: string | null, limit: number) => Promise<Reply>, after: string | null, limit: number, documents: number | null, first?: Reply): Promise<Scan> {
  const items: NoteItem[] = [];
  const documentsAhead = documents ?? 0;
  let base = offsetOf(after);
  let cursor = after;
  let total = 0;
  let skipped = false;
  for (let read = 0; read < NOTE_SCAN_READS; read++) {
    // Documents are the only rows to skip, so a first read that asks for them too usually fills the page in one call.
    const reply = read === 0 && first ? first : await list(cursor, read === 0 ? Math.min(NOTE_PAGE_MAX, limit + Math.min(documentsAhead, NOTE_PAGE_MAX)) : NOTE_PAGE_MAX);
    refused(reply.data);
    total = whole(reply.data.total) ?? total;
    const rows = noteRows(reply.data);
    const resident = str(reply.data.cursor);
    if (base === null || (resident !== null && resident !== 'o' + (base + rows.length))) {
      for (const raw of rows) {
        if (isDocumentRow(raw)) { skipped = true; continue; }
        const item = parseNoteRow(raw);
        if (item) items.push(item);
      }
      return { items, next: resident, total, skipped };
    }
    for (let at = 0; at < rows.length; at++) {
      const document = isDocumentRow(rows[at]);
      if (document) skipped = true;
      const item = document ? null : parseNoteRow(rows[at]);
      if (items.length < limit) {
        if (item) items.push(item);
        // Once the page is full, more rows than documents remain only if another note does: no look-ahead is needed.
        if (items.length === limit && total - (base + at + 1) > documentsAhead) return { items, next: 'o' + (base + at + 1), total, skipped };
      } else if (item) return { items, next: 'o' + (base + at), total, skipped };
    }
    base += rows.length;
    if (resident === null) return { items, next: null, total, skipped };
    cursor = resident;
  }
  return { items, next: cursor, total, skipped };
}

/** Creates the memory service. Endpoint configuration is resolved per call. */
export function createMemoryService(resolve: () => Promise<MemoryConfig | null> = () => resolveMemoryConfig(), options: { timeoutMs?: number; startTimeoutMs?: number } = {}) {
  const timeoutMs = options.timeoutMs ?? TIMEOUT_MS;
  const startTimeoutMs = options.startTimeoutMs ?? START_TIMEOUT_MS;

  /** The trusted resident endpoint: the configured server uid, or the socket owner (its directory owner check is in `exchange`). */
  async function endpoint(config: MemoryConfig): Promise<QuotaEndpoint> {
    if (config.uid !== null) return { socket: config.socket, uid: config.uid };
    try { return { socket: config.socket, uid: (await lstat(config.socket)).uid }; } catch { throw new HubError('source_unavailable'); }
  }

  /** One bounded exchange with optional rejection of continuation frames; transport trouble is a retryable unavailable source. */
  async function call(config: MemoryConfig, request: Record<string, unknown>, replyLimit?: number, unpaged = false): Promise<Reply> {
    const owner = await endpoint(config);
    try { return unwrap(await exchange(owner, { version: 1, ...request }, timeoutMs, replyLimit), unpaged); }
    catch (error) {
      if (error instanceof QuotaRedeemError) throw new HubError('source_unavailable');
      throw error;
    }
  }

  /** The full status page of one workspace, following continuation cursors, with its notes counters free of documents. */
  async function status(config: MemoryConfig, workspace: string | null): Promise<MemoryWorkspace> {
    let text = '';
    let cursor: string | null = null;
    let vacuum: MemoryVacuum | undefined;
    let notes: MemoryNotesSummary | null | undefined;
    for (let page = 0; page < STATUS_PAGES; page++) {
      const reply = await call(config, { selection: workspace === null ? {} : { workspace }, ...(cursor ? { cursor } : {}), method: 'status' });
      if (page === 0) {
        vacuum = parseMemoryVacuum(reply.data);
        if (Object.hasOwn(reply.data, 'notes_summary')) notes = parseNotesSummary(reply.data.notes_summary);
      }
      text += reply.text;
      cursor = reply.cursor;
      if (!cursor) break;
    }
    const report = parseMemoryStatus(text);
    const parsed = notes === undefined ? await withoutDocuments(config, workspace, report) : { ...report, notes };
    return vacuum ? { ...parsed, vacuum } : parsed;
  }

  /**
   * One `limit: 1` read of the documents that match the notes filters: their exact total, or null when the resident
   * refuses the document category (a resident that predates documents), so a caller never mistakes it for zero.
   */
  async function documentCount(config: MemoryConfig, selection: Record<string, unknown>, filters: Record<string, unknown>): Promise<number | null> {
    // Documents have no assignee field, so an assignee filter never matches one.
    if (filters.assignee !== undefined) return 0;
    try {
      const reply = await call(config, { selection, method: 'note_list', arguments: { ...filters, category: DOCUMENT_CATEGORY, limit: 1 } });
      refused(reply.data);
      return whole(reply.data.total);
    } catch (error) {
      if (error instanceof MemoryError && !['incompatible', 'invalid', 'notes_unavailable'].includes(error.code)) return null;
      throw error;
    }
  }

  /**
   * Stale documents that are live (active or unverified), the only ones the status line's stale count includes:
   * `state=stale` also lists superseded and forgotten rows, so its total cannot be subtracted. The stale documents are
   * read page by page and counted by their own state; more than a few pages, or an unreadable page, is null (unknown).
   */
  async function liveStaleDocuments(config: MemoryConfig, selection: Record<string, unknown>): Promise<number | null> {
    let cursor: string | null = null;
    let live = 0;
    for (let read = 0; read < STALE_DOCUMENT_READS; read++) {
      const reply = await call(config, { selection, ...(cursor ? { cursor } : {}), method: 'note_list', arguments: { state: 'stale', category: DOCUMENT_CATEGORY, limit: NOTE_PAGE_MAX } });
      refused(reply.data);
      for (const row of noteRows(reply.data)) { const state = record(row).state; if (state === 'active' || state === 'unverified') live++; }
      cursor = str(reply.data.cursor);
      if (!cursor) return live;
    }
    return null;
  }

  /**
   * Counters of the notes line without documents: they are listed in their own view. The resident's `live` and its
   * category list include them; the unverified and stale counts are corrected by reading the matching documents. An unverified
   * count that cannot be read keeps the resident's number; an unreadable stale count is withheld (null).
   */
  async function withoutDocuments(config: MemoryConfig, workspace: string | null, parsed: MemoryWorkspace): Promise<MemoryWorkspace> {
    const summary = parsed.notes;
    const live = summary?.categories.find(item => item.name === DOCUMENT_CATEGORY)?.count;
    if (!summary || live === undefined) return parsed;
    const selection = workspace === null ? {} : { workspace };
    const read = (state: string) => documentCount(config, selection, { state }).catch(() => null);
    const [unverified, stale] = await Promise.all([read('unverified'), liveStaleDocuments(config, selection).catch(() => null)]);
    return { ...parsed, notes: dropDocuments(summary, { live, unverified, stale }) };
  }

  /** Whether a failed notes call means the resident has no note methods: it still answers status, or says so itself. */
  async function withoutNotes(config: MemoryConfig, workspace: string, error: unknown): Promise<boolean> {
    if (error instanceof MemoryError) return error.code === 'notes_unavailable' || error.code === 'unsupported_method';
    if (!(error instanceof HubError) || error.code !== 'source_unavailable') return false;
    try { await status(config, workspace); return true; } catch { return false; }
  }

  /**
   * Resolves the effective workspace list for one request without mutating `config`.
   * Calls `workspace_list` only when opt-in discovery is enabled (`config.discoverWorkspaces === true`); unavailable,
   * legacy or malformed replies fall back to the static configured list.
   */
  async function workspacesOf(config: MemoryConfig): Promise<{ names: string[]; discovered: boolean }> {
    const configured = mergeWorkspaces(config.workspaces, []);
    if (config.discoverWorkspaces !== true) return { names: configured, discovered: false };
    try {
      const reply = await call(config, { method: 'workspace_list', selection: {} });
      const live = parseWorkspaceList(reply.data);
      if (live === null) return { names: configured, discovered: false };
      return { names: mergeWorkspaces(configured, live), discovered: true };
    } catch {
      // Unavailable or legacy resident without `workspace_list`: keep the static list.
      return { names: configured, discovered: false };
    }
  }

  /**
   * Whether `workspace` is permitted under the static and, when opted in, live-discovered workspace list.
   * Static entries pass without an extra discovery round-trip; when no static list is configured and discovery is
   * disabled or unavailable, the resident's own workspace selection stays authoritative.
   */
  async function isAllowedWorkspace(config: MemoryConfig, workspace: string): Promise<boolean> {
    if (!isName(workspace)) return false;
    const configured = mergeWorkspaces(config.workspaces, []);
    if (configured.includes(workspace)) return true;
    if (config.discoverWorkspaces !== true) return configured.length === 0;
    const { names, discovered } = await workspacesOf(config);
    return (!discovered && names.length === 0) || names.includes(workspace);
  }

  /** Management routes require a static allowlist entry or a fresh match from opt-in discovery. */
  async function explicitlyAllowedWorkspace(config: MemoryConfig, workspace: string): Promise<boolean> {
    return isName(workspace) && (mergeWorkspaces(config.workspaces, []).includes(workspace)
      || (await workspacesOf(config)).names.includes(workspace));
  }

  return {
    /** Status of every configured and, when opted in, freshly discovered workspace, or of the one workspace a single-workspace resident serves. */
    async overview(): Promise<MemoryOverview> {
      const config = await resolve();
      if (!config) throw new HubError('source_unavailable');
      const { names: known, discovered } = await workspacesOf(config);
      const names: (string | null)[] = known.length ? known : discovered ? [] : [null];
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
      return { configured: known.length > 0 || discovered, workspaces: listed };
    },

    /** Reads one producer-filtered page, filling from old resident pages only when the marker is absent. */
    async notes(query: NotesQuery): Promise<MemoryNotesPage> {
      const config = await resolve();
      if (!config) throw new HubError('source_unavailable');
      if (!await isAllowedWorkspace(config, query.workspace)) throw new MemoryError('unknown_workspace');
      const selection = { workspace: query.workspace };
      const unsupported: MemoryNotesPage = { workspace: query.workspace, support: 'unsupported', state: query.state, category: query.category, total: 0, items: [], next: null };
      const filters: Record<string, unknown> = { state: query.state };
      for (const key of ['category', 'label', 'status', 'assignee'] as const) if (query[key] !== null) filters[key] = query[key];
      const list = (cursor: string | null, limit: number, detailed = false) => call(config, {
        selection, ...(cursor ? { cursor } : {}), method: 'note_list',
        arguments: { ...filters, limit, ...(detailed ? { notes_only: true, include_detail: true } : {}) },
      }, detailed ? STRUCTURED_NOTE_REPLY_LIMIT : undefined);
      let documents: number | null = 0;
      let scan: Scan;
      try {
        const first = await list(query.after, query.limit, true);
        refused(first.data);
        if (first.data.notes_only === true) return parseNoteList(query.workspace, query, first.data);
        if (query.category === null) documents = await documentCount(config, selection, filters);
        const firstFits = !documents || query.limit === NOTE_PAGE_MAX;
        scan = await scanNotes(list, query.after, query.limit, documents, firstFits ? first : undefined);
      } catch (error) {
        if (!await withoutNotes(config, query.workspace, error)) throw error;
        return unsupported;
      }
      const items = await mapLimited(scan.items, SHOW_CONCURRENCY, async item => {
        try {
          const shown = await call(config, { selection, method: 'show', arguments: { reference: item.id } });
          return { ...item, detail: parseNoteShow(shown.text) };
        } catch { return item; }
      });
      // A resident that refused the document count may still have sent document rows, so the total is not claimed then.
      const total = documents !== null ? Math.max(0, scan.total - documents) : scan.skipped ? null : scan.total;
      return { workspace: query.workspace, support: 'ok', state: query.state, category: query.category, total, items, next: scan.next };
    },

    /** Reads the notes review digest without acknowledgement or opening an empty legacy note store. */
    async digest(workspace: string): Promise<MemoryNotesDigest> {
      const config = await resolve();
      if (!config) throw new HubError('source_unavailable');
      if (!await isAllowedWorkspace(config, workspace)) throw new MemoryError('unknown_workspace');
      const selection = { workspace };
      const empty: MemoryNotesDigest = { workspace, unverified: 0, oldestAt: null, batch: null, sample: [], notify: false, why: null };
      const queue = await call(config, { selection, method: 'note_list', arguments: { state: 'unverified', limit: 1, notes_only: true } });
      refused(queue.data);
      if (queue.data.notes_only === true) {
        if (whole(queue.data.total) === null) throw new HubError('invalid_projection');
        if (queue.data.total === 0) return empty;
        const reply = await call(config, { selection, method: 'review_digest', arguments: { notes_only: true } });
        refused(reply.data);
        const digest = parseDigest(workspace, reply.data);
        if (reply.data.notes_only !== true || whole(reply.data.unverified) === null
          || digest.sample.some(note => note.category === DOCUMENT_CATEGORY)) throw new HubError('invalid_projection');
        return digest;
      }
      // Older residents include unverified documents. Count those before requesting the digest.
      const documents = (await documentCount(config, selection, { state: 'unverified' })) ?? 0;
      const unverified = (whole(queue.data.total) ?? 0) - documents;
      if (unverified <= 0) return empty;
      const reply = await call(config, { selection, method: 'review_digest', arguments: {} });
      refused(reply.data);
      const digest = parseDigest(workspace, reply.data);
      const kept = digest.sample.filter(sample => sample.category !== DOCUMENT_CATEGORY);
      // The sample lists the oldest first: when a document leads it, the resident's oldest date is not a note's.
      const documentFirst = digest.sample.length > 0 && digest.sample[0].category === DOCUMENT_CATEGORY;
      return { ...digest, unverified, sample: kept, oldestAt: documentFirst || digest.sample.length === 0 ? null : digest.oldestAt, why: documents > 0 ? null : digest.why };
    },

    /** Read a page, current document, or archived revision using the matching resident method. */
    async documents(query: DocumentQuery) {
      const config = await resolve();
      if (!config) throw new HubError('source_unavailable');
      if (!await isAllowedWorkspace(config, query.workspace)) throw new MemoryError('unknown_workspace');
      const selection = { workspace: query.workspace };
      if (query.route === 'memoryDocuments') {
        const args: Record<string, unknown> = { limit: query.limit };
        for (const key of ['kind', 'status', 'label'] as const) if (query[key] !== null) args[key] = query[key];
        let reply: Reply;
        try {
          reply = await call(config, { selection, method: 'document_list', arguments: args, ...(query.after ? { cursor: query.after } : {}) });
        } catch (error) {
          if (await withoutNotes(config, query.workspace, error)) throw new MemoryError('incompatible');
          throw error;
        }
        refused(reply.data);
        return memoryDocuments(reply.data);
      }
      // Both resident detail methods return the entire source in one frame.
      const reply = query.route === 'memoryDocument'
        ? await call(config, { selection, method: 'document_get', arguments: { id: query.id } }, STRUCTURED_NOTE_REPLY_LIMIT, true)
        : await call(config, { selection, method: 'document_revision', arguments: { id: query.id, revision: query.revision } }, STRUCTURED_NOTE_REPLY_LIMIT, true);
      refused(reply.data);
      const document = query.route === 'memoryDocument' ? memoryDocument(reply.data) : memoryDocumentRevision(reply.data);
      if (document.id !== query.id || query.route === 'memoryDocumentRevision' && document.revision !== query.revision) {
        throw new MemoryError('invalid');
      }
      return document;
    },

    /**
     * One duplicate view: the cached summary with its trend, a page of groups of one mode, a page of semantic candidate pairs
     * or the latest semantic check with its labelled pairs. Hub sends only the four read methods `duplicate_summary`,
     * `duplicates`, `duplicate_candidates` and `duplicate_check`, never `duplicate_check_start`. A resident without them (it
     * closes the connection while its status still reads) yields `unsupported` instead of an error.
     */
    async duplicates(query: DuplicateQuery) {
      const config = await resolve();
      if (!config) throw new HubError('source_unavailable');
      if (!await isAllowedWorkspace(config, query.workspace)) throw new MemoryError('unknown_workspace');
      const selection = { workspace: query.workspace };
      const paged = (cursor: string | null) => cursor ? { cursor } : {};
      try {
        switch (query.route) {
          case 'memoryDuplicates': {
            const reply = await call(config, { selection, method: 'duplicate_summary', arguments: { history: query.history } });
            refused(reply.data);
            return parseDuplicateSummary(query.workspace, reply.data);
          }
          case 'memoryDuplicateGroups': {
            const reply = await call(config, { selection, ...paged(query.after), method: 'duplicates', arguments: { mode: query.mode, cross_repo: query.crossOnly } });
            refused(reply.data);
            return parseDuplicateGroups(query.workspace, query.mode, query.crossOnly, reply.data, reply.cursor);
          }
          case 'memoryDuplicateCandidates': {
            const reply = await call(config, { selection, ...paged(query.after), method: 'duplicate_candidates', arguments: { corpus: query.corpus, limit: DUPLICATE_CANDIDATE_LIMIT } });
            refused(reply.data);
            return parseDuplicateCandidates(query.workspace, query.corpus, reply.data, reply.cursor);
          }
          case 'memoryDuplicateCheck': {
            const reply = await call(config, { selection, ...paged(query.after), method: 'duplicate_check', arguments: query.label ? { label: query.label } : {} });
            refused(reply.data);
            return parseDuplicateCheck(query.workspace, reply.data, reply.cursor);
          }
        }
      } catch (error) {
        if (!await withoutNotes(config, query.workspace, error)) throw error;
        const empty = unsupportedDuplicates(query.workspace);
        switch (query.route) {
          case 'memoryDuplicates': return empty;
          case 'memoryDuplicateGroups': return { workspace: query.workspace, support: 'unsupported' as const, mode: query.mode, crossOnly: query.crossOnly, minLines: null, files: null, groups: [], next: null };
          case 'memoryDuplicateCandidates': return { workspace: query.workspace, support: 'unsupported' as const, corpus: query.corpus, model: null, threshold: null, topK: null, units: null, found: null, pairs: [], next: null };
          case 'memoryDuplicateCheck': return { workspace: query.workspace, support: 'unsupported' as const, check: null, lastCompleted: null, canStart: false, total: 0, results: [], next: null };
        }
      }
    },

    /**
     * Starts one semantic check on an explicit owner POST; the HTTP layer has already applied the mutation guard. A fresh
     * `duplicate_check` read must report `can_start: true` first, so a resident that predates the flag (or reports false) never
     * receives `duplicate_check_start`. A combined start also requires `supports_combined: true` on that read. The start is
     * sent once. A reply lost after sending is `outcome_unknown`.
     * Every refusal keeps a safe code; the resident's message and agent ids never leave the server.
     */
    async startCheck(input: DuplicateCheckStartRequest): Promise<DuplicateCheckStarted> {
      const config = await resolve();
      if (!config) throw new HubError('source_unavailable');
      if (!await isAllowedWorkspace(config, input.workspace)) throw new HubError('not_found');
      const selection = { workspace: input.workspace };
      let current: Reply;
      try {
        current = await call(config, { selection, method: 'duplicate_check', arguments: {} });
        refused(current.data);
      } catch (error) { throw memoryManagementError(error); }
      const view = parseDuplicateCheck(input.workspace, current.data, null);
      if (typeof current.data.can_start !== 'boolean' || (input.corpus === 'all' && view.supportsCombined !== true)) {
        throw new HubError('unsupported_capability');
      }
      if (!view.canStart) {
        const active = view.check?.status === 'starting' || view.check?.status === 'running';
        audit(input, active ? 'check_busy' : 'check_not_startable');
        throw new DuplicateStartError(active ? 'check_busy' : 'check_not_startable');
      }
      const owner = await endpoint(config);
      let raw: unknown;
      try {
        raw = await exchange(owner, { version: 1, selection, method: 'duplicate_check_start', arguments: { corpus: input.corpus } }, startTimeoutMs);
      } catch (error) {
        const unknown = error instanceof QuotaRedeemError && error.failure === 'uncertain';
        audit(input, unknown ? 'outcome_unknown' : 'not_sent');
        if (unknown) throw new DuplicateStartError('outcome_unknown');
        throw new HubError('source_unavailable');
      }
      let reply: Reply;
      try { reply = unwrap(raw); } catch (error) {
        const code = error instanceof MemoryError ? error.code : 'invalid';
        // An unreadable reply after sending may hide a started check; an envelope error means the resident did not act.
        const unknown = code === 'incompatible' || code === 'invalid';
        audit(input, unknown ? 'outcome_unknown' : 'refused:' + code);
        throw unknown ? new DuplicateStartError('outcome_unknown') : memoryManagementError(error);
      }
      try {
        const started = parseDuplicateStart(input.workspace, input.corpus, reply.data);
        audit(input, 'started');
        return started;
      } catch (error) {
        audit(input, error instanceof DuplicateStartError ? error.code : 'outcome_unknown');
        throw error instanceof DuplicateStartError ? error : new DuplicateStartError('outcome_unknown');
      }
    },

    /**
     * Changes only the `priority` field of one existing task on an explicit owner POST; the HTTP layer has already applied
     * the mutation guard. A fresh `show` must confirm a task at the client's expected revision before the single
     * `note_update` is sent, so another note is never written and a stale form never overwrites a newer change, and only
     * to an explicitly allowed workspace. The write is sent once: a reply lost, unreadable or not about this task after
     * sending is `outcome_unknown`. Refusals keep a safe code; producer text never leaves.
     */
    async taskPriority(input: NotePriorityWriteRequest, signal: AbortSignal): Promise<NotePriorityApplied> {
      const { workspace, id } = input;
      let owner: QuotaEndpoint;
      let active: MemoryConfig;
      try {
        const config = await resolve();
        if (!config || signal.aborted) throw new HubError('source_unavailable');
        // A write, like settings, needs a configured workspace or one that opt-in discovery lists now.
        if (!await explicitlyAllowedWorkspace(config, workspace)) throw new HubError('not_found');
        owner = await endpoint(config);
        active = config;
      } catch (error) {
        if (!(error instanceof HubError && error.code === 'not_found')) throw new NotePriorityError('priority_not_sent');
        throw error;
      }
      const selection = { workspace };
      let current: NoteDetail;
      try {
        const shown = await call(active, { selection, method: 'show', arguments: { reference: id } });
        // The page head is `note-N · category · state · rev N · workspace`.
        const head = shown.text.split('\n', 1)[0]?.split(' · ');
        if (!head || head[0] !== id || head[4] !== workspace) throw new HubError('invalid_projection');
        if (head[1] !== 'task') throw new HubError('invalid_request');
        const detail = parseNoteShow(shown.text);
        if (!detail) throw new HubError('invalid_projection');
        current = detail;
      } catch (error) {
        const code = error instanceof MemoryError ? error.code : null;
        if (code === 'invalid_reference' || code === 'not_found') throw new HubError('not_found');
        // A resident that closes on `show` (it predates the note methods) or does not answer is unavailable, nothing was sent.
        if (error instanceof QuotaRedeemError) throw new HubError('source_unavailable');
        throw memoryManagementError(error);
      }
      if (current.revision === null || current.revision !== input.expect_revision) throw new NotePriorityError('priority_conflict');
      auditNotePriority(workspace, id, 'attempted');
      let raw: unknown;
      try {
        raw = await exchange(owner, { version: 1, selection, method: 'note_update', arguments: { id, expect_revision: input.expect_revision, fields: { priority: input.priority } } }, timeoutMs, undefined, signal);
      } catch (error) {
        const outcome = error instanceof QuotaRedeemError && error.failure === 'uncertain' ? 'outcome_unknown'
          : error instanceof QuotaRedeemError && error.failure === 'not_sent' ? 'not_sent' : null;
        auditNotePriority(workspace, id, outcome ?? 'refused:transport');
        if (outcome === 'outcome_unknown') throw new NotePriorityError('outcome_unknown');
        if (outcome === 'not_sent') throw new NotePriorityError('priority_not_sent');
        if (error instanceof QuotaRedeemError && error.failure === 'forbidden') throw new HubError('forbidden');
        throw new HubError('source_unavailable');
      }
      let reply: Reply;
      try { reply = unwrap(raw, true); }
      catch (error) {
        const code = error instanceof MemoryError ? error.code : 'invalid';
        if (code === 'invalid' || code === 'incompatible') {
          auditNotePriority(workspace, id, 'outcome_unknown');
          throw new NotePriorityError('outcome_unknown');
        }
        auditNotePriority(workspace, id, 'refused:' + code);
        throw priorityRefusal(code);
      }
      // Only a well-formed refusal proves that a dispatched write was rejected.
      if ('error' in reply.data) {
        const code = record(reply.data.error).code;
        if (typeof code !== 'string' || !/^[a-z][a-z0-9_]{0,63}$/.test(code) || 'action' in reply.data) {
          auditNotePriority(workspace, id, 'outcome_unknown');
          throw new NotePriorityError('outcome_unknown');
        }
        auditNotePriority(workspace, id, 'refused:' + code);
        throw priorityRefusal(code, true);
      }
      // Only a complete success about this task counts as applied; anything else may hide a saved change.
      const applied = reply.cursor === null && (reply.data.action === 'updated' || reply.data.action === 'unchanged')
        && reply.data.category === 'task' && reply.data.id === Number(id.slice('note-'.length)) && whole(reply.data.revision) !== null;
      if (!applied) {
        auditNotePriority(workspace, id, 'outcome_unknown');
        throw new NotePriorityError('outcome_unknown');
      }
      auditNotePriority(workspace, id, 'applied');
      return { workspace, id, priority: input.priority };
    },

    /** Sends one settings action with a dispatch boundary, preserving uncertainty after a write. */
    async settings({ workspace, ...args }: SettingsRequest, signal: AbortSignal) {
      const mutating = args.action !== 'get';
      let owner: QuotaEndpoint;
      try {
        const config = await resolve();
        if (!config || signal.aborted) throw new HubError('source_unavailable');
        if (!await explicitlyAllowedWorkspace(config, workspace)) throw new HubError('not_found');
        owner = await endpoint(config);
      } catch (error) {
        if (mutating && !(error instanceof HubError && error.code === 'not_found')) throw new SettingsError('settings_not_sent');
        throw error;
      }

      try {
        const request = { version: 1, method: 'workspace_settings', selection: { workspace }, arguments: args };
        const reply = unwrap(await exchange(owner, request, timeoutMs, undefined, signal), true);
        return parseSettingsSnapshot(workspace, reply.data);
      } catch (error) {
        if (error instanceof QuotaRedeemError && (!mutating || error.failure !== 'uncertain')) {
          if (mutating && error.failure === 'not_sent') throw new SettingsError('settings_not_sent');
          throw new HubError(error.failure === 'forbidden' ? 'forbidden' : 'source_unavailable');
        }
        const refusal = error instanceof MemoryError ? settingsRefusal(error.code) : null;
        if (refusal && (!mutating || refusal.code !== 'settings_unavailable')) throw refusal;
        const mapped = memoryManagementError(error);
        // The resident can return settings_unavailable after an atomic rename but before the directory sync.
        if (mutating && (uncertainMemoryWrite(error)
          || mapped instanceof HubError && (mapped.code === 'source_unavailable' || mapped.code === 'invalid_projection'))) {
          throw new SettingsError('outcome_unknown');
        }
        throw mapped;
      }
    },

    /** One compact search; the resident's own error code is returned for an empty or refused query. */
    async search(workspace: string, query: string, k: number): Promise<MemorySearch> {
      const config = await resolve();
      if (!config) throw new HubError('source_unavailable');
      if (!await isAllowedWorkspace(config, workspace)) throw new MemoryError('unknown_workspace');
      const reply = await call(config, { selection: { workspace }, method: 'search', arguments: { query, k, graph: false } });
      return parseMemorySearch(workspace, query, reply.text, reply.cursor !== null);
    },
  };
}

/** An interrupted or unreadable reply can hide a completed one-shot Memory write. */
function uncertainMemoryWrite(error: unknown): boolean {
  return error instanceof QuotaRedeemError && error.failure === 'uncertain'
    || error instanceof MemoryError && (error.code === 'invalid' || error.code === 'incompatible')
    || error instanceof HubError && error.code === 'invalid_projection';
}

/**
 * A resident refusal of a task priority write, as a public code. `note_conflict`, `note_forbidden` and `note_quota` are
 * the resident's note refusals (`result.data.error.code`); the others are envelope codes. The resident's text is never forwarded.
 */
function priorityRefusal(code: string, fromData = false): Error {
  if (code === 'note_conflict' || /conflict|stale|revision/.test(code)) return new NotePriorityError('priority_conflict');
  if (code === 'note_forbidden') return new HubError('forbidden');
  if (code === 'note_quota') return new NotePriorityError('priority_quota');
  if (DENIED.has(code)) return new HubError('forbidden');
  if (code === 'unsupported_method') return new HubError('unsupported_capability');
  if (code === 'invalid_reference' || code === 'not_found') return new HubError('not_found');
  if (code === 'invalid_request' || code === 'invalid_query') return new HubError('invalid_request');
  // A note refusal Hub does not know still means the resident changed nothing: a plain refusal, never retried.
  if (fromData) return new NotePriorityError('priority_refused');
  // Any other envelope refusal (a closed store, an unknown code) is named by its safe code in the journal only.
  return new HubError('source_unavailable');
}

/** One safe journal line per priority attempt: the workspace and note id are names; no caller identity or producer text. */
function auditNotePriority(workspace: string, note: string, outcome: string): void {
  console.error(JSON.stringify({ event: 'memory_note_priority', workspace, note, outcome }));
}

/** Maps generic resident failures to public codes without forwarding producer text. */
function memoryManagementError(error: unknown): Error {
  if (!(error instanceof MemoryError)) return error instanceof HubError ? error : new HubError('invalid_projection');
  if (DENIED.has(error.code)) return new HubError('forbidden');
  if (error.code === 'unsupported_method' || error.code === 'incompatible') return new HubError('unsupported_capability');
  if (error.code === 'unknown_workspace' || error.code === 'missing_selection') return new HubError('not_found');
  if (error.code === 'invalid_request' || error.code === 'invalid_query') return new HubError('invalid_request');
  return error.code === 'invalid' ? new HubError('invalid_projection') : new HubError('source_unavailable');
}

/** One safe journal line per start attempt: workspace and corpus are configuration names; no caller identity or producer text. */
function audit(input: DuplicateCheckStartRequest, outcome: string): void {
  console.error(JSON.stringify({ event: 'memory_duplicate_check_start', workspace: input.workspace, corpus: input.corpus, outcome }));
}

/** Memory capability injected into the HTTP handler. */
export type MemoryService = ReturnType<typeof createMemoryService>;

/** The memory routes. */
type DocumentQuery = Extract<NonNullable<ApiRequest>, { route: 'memoryDocuments' | 'memoryDocument' | 'memoryDocumentRevision' }>;
type DuplicateQuery = Extract<NonNullable<ApiRequest>, { route: 'memoryDuplicates' | 'memoryDuplicateGroups' | 'memoryDuplicateCandidates' | 'memoryDuplicateCheck' }>;
type Query = Extract<NonNullable<ApiRequest>, { route: 'memory' | 'memorySearch' | 'memoryNotes' | 'memoryNotesDigest' }> | DocumentQuery | DuplicateQuery;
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
    if (query.route === 'memoryDocuments' || query.route === 'memoryDocument' || query.route === 'memoryDocumentRevision') {
      const data = await service.documents(query);
      return { data, observations: [observation('ok')] };
    }
    if (query.route === 'memoryDuplicates' || query.route === 'memoryDuplicateGroups' || query.route === 'memoryDuplicateCandidates' || query.route === 'memoryDuplicateCheck') {
      const data = await service.duplicates(query);
      const outcome = data.support === 'unsupported' ? 'incompatible'
        : 'summary' in data ? data.summary ? 'ok' : 'missing'
        : 'groups' in data ? data.groups.length ? 'ok' : 'missing'
        : 'pairs' in data ? data.pairs.length ? 'ok' : 'missing'
        : data.check ? 'ok' : 'missing';
      return { data, observations: [observation(outcome)] };
    }
    const data = await service.search(query.workspace, query.q, query.k);
    return { data, observations: [observation(data.hits.length ? 'ok' : 'missing')] };
  } catch (error) {
    if (error instanceof MemoryError) {
      const outcome = error.code === 'incompatible' ? 'incompatible' : error.code === 'invalid' ? 'invalid' : 'unavailable';
      return { data: null, observations: [observation(outcome, outcome === 'unavailable' ? error.code : undefined)] };
    }
    return { data: null, observations: [observation(error instanceof TypeError ? 'invalid' : 'unavailable')] };
  }
}
