/** Deterministic Agent Memory notes for explicit fixture mode and render tests; every value is synthetic canary data. */
import type { ApiRequest, MemoryNotesDigest, MemoryNotesPage, MemoryNotesSummary, NoteAnchor, NoteDetail, NoteItem, Observation } from '../../domain/src/index.ts';
import { NOTE_CATEGORIES, NOTE_PRIORITIES } from '../../domain/src/index.ts';
import type { FixtureScenario } from './catalog.ts';

type Notes = Extract<NonNullable<ApiRequest>, { route: 'memoryNotes' }>;
type Digest = Extract<NonNullable<ApiRequest>, { route: 'memoryNotesDigest' }>;

const DAY = 86_400_000;
/** `YYYY-MM-DD` of the instant `days` before the fixture clock, as the resident prints dates. */
const ago = (clockMs: number, days: number) => new Date(clockMs - days * DAY).toISOString().slice(0, 10);

/** The workspace that carries notes in the fixtures. Another listed workspace models an older resident or an empty store. */
export const NOTES_WORKSPACE = 'canary-main';
/** Workspaces whose resident predates the notes methods in the fixtures. */
export const NOTES_UNSUPPORTED = ['canary-old', 'canary-legacy'];

/** One canary anchor: a pinned code reference with its live status and an optional excerpt. */
const anchor = (kind: string, target: string, status: string, excerpt: string[] = [], symbol: string | null = null): NoteAnchor => ({ kind, target, status, symbol, excerpt });

/** Detail fields every note shares unless a note overrides them. */
function detail(clockMs: number, created: number, updated: number, body: string, more: Partial<NoteDetail> = {}): NoteDetail {
  return {
    revision: 1, createdAt: ago(clockMs, created), updatedAt: ago(clockMs, updated), authorKind: 'run', verified: true, client: 'claude-code/2.1', repo: null,
    unverifiedReason: null, staleReason: null, staleSince: null, priority: null, assignee: null, parent: null, fields: [], body, anchors: [],
    revisions: [], supersededBy: null, supersedes: [], ...more,
    // The resident prints category fields alphabetically.
    ...(more.fields ? { fields: [...more.fields].sort((a, b) => a.name.localeCompare(b.name)) } : {}),
  };
}

/** The canary notes of `canary-main`: every category, every state, stale anchors, the unverified queue and a task board. */
export function canaryNotes(clockMs: number): NoteItem[] {
  const note = (id: number, category: string, state: string, title: string, updated: number, author: string, labels: string[], status: string | null, stale: string | null, info: NoteDetail): NoteItem =>
    ({ id: 'note-' + id, category, state, title, updated: ago(clockMs, updated), author, labels, status, stale, detail: info });
  return [
    note(57, 'gotcha', 'active', 'Refresh over the socket is owner-only', 1, '…ag-canary-7f2 sonnet-5-5', ['socket', 'auth'], null, null, detail(clockMs, 2, 1,
      'A refresh request from a shared socket caller is refused with unauthorized; only the service owner may start a build.',
      { repo: 'canary-api', fields: [{ name: 'symptom', value: 'refresh returns unauthorized for a group member' }, { name: 'workaround', value: 'ask the owner to run refresh' }, { name: 'severity', value: 'high' }],
        anchors: [anchor('triggered_by', 'canary-api@origin/main:src/resident.rs:1663-1665', 'fresh', ['if uid != access.owner && matches!(request.method, Method::Refresh) {', '    return reply(&mut stream, None, Some("unauthorized")).await;'])],
        revisions: ['r2 ' + ago(clockMs, 1) + ' ag-canary-7f2', 'r1 ' + ago(clockMs, 2) + ' ag-canary-7f2'] })),
    note(31, 'gotcha', 'active', 'Pack clamps budgets above 8 KiB', 9, 'session …c01 opus-5-5', ['pack', 'budget'], null, 'lines-changed', detail(clockMs, 12, 9,
      'Pack budgets above 8 KiB are silently clamped; the continuation cursor carries the remainder.',
      { staleReason: 'lines-changed', staleSince: ago(clockMs, 3), authorKind: 'session', verified: false, fields: [{ name: 'severity', value: 'med' }],
        anchors: [anchor('triggered_by', 'canary-api@origin/main:src/pack.rs:88-96', 'stale', ['let budget = budget.min(MAX_TEXT);'])] })),
    note(8, 'howto', 'active', 'Rebuild the index after changing embedding settings', 40, 'owner', ['index'], null, 'unverified-age', detail(clockMs, 70, 40,
      'Run the build with --full after the provider or dimensions change, otherwise reused vectors keep the old size.',
      { authorKind: 'owner', verified: true, staleReason: 'unverified-age', staleSince: ago(clockMs, 10), fields: [{ name: 'command', value: 'agent-memory build --full' }, { name: 'verified_at', value: ago(clockMs, 100) }],
        anchors: [anchor('uses', 'canary-api@origin/main:xtask/src/main.rs:40-62', 'fresh')] })),
    note(72, 'decision', 'active', 'Ledger settles in integer cents', 5, 'owner', ['ledger', 'money'], 'accepted', null, detail(clockMs, 6, 5,
      'All ledger amounts are signed 64-bit cent counts. Decimal types stay at the API edge.',
      { authorKind: 'owner', fields: [{ name: 'decided_by', value: 'owner' }, { name: 'rationale', value: 'avoids rounding drift across settlement and export' }],
        anchors: [anchor('affects', 'canary-api@origin/main:src/ledger.rs:120-148', 'moved', ['pub fn settle(entry: &Entry) -> Result<Receipt> {'])] })),
    note(73, 'decision', 'active', 'Receipts are immutable once issued', 7, 'orchestrator-1 sonnet-5-5', ['ledger'], 'proposed', null, detail(clockMs, 7, 7,
      'A receipt is never edited. A correction is a new receipt that references the old one.', { fields: [{ name: 'decided_by', value: 'orchestrator' }] })),
    note(12, 'convention', 'active', 'Handlers return typed errors, never strings', 14, 'owner', ['style', 'errors'], null, null, detail(clockMs, 30, 14,
      'Every handler returns the crate error enum so the HTTP layer maps codes without parsing text.',
      { authorKind: 'owner', fields: [{ name: 'strength', value: 'must' }], anchors: [anchor('applies_to', 'canary-api:src/handlers/**', 'fresh'), anchor('example', 'canary-api@origin/main:src/handlers/ledger.rs:12-30', 'fresh')] })),
    note(90, 'fact', 'active', 'Settlement never writes a negative balance', 2, '…ag-canary-1a8 haiku-5-5', ['ledger'], null, null, detail(clockMs, 3, 2,
      'The settle function refuses an overdrawn entry before any write.', { anchors: [anchor('about', 'canary-api@origin/main:src/ledger.rs:120-148', 'fresh', [], 'rust:ledger::settle')] })),
    note(91, 'fact', 'active', 'Embeddings are optional; lexical search still works', 20, 'session …9d4 sonnet-5-5', ['index'], null, null, detail(clockMs, 21, 20,
      'A workspace without an embedding provider serves lexical results only.', { authorKind: 'session', verified: false })),
    note(41, 'todo', 'active', 'Retire the legacy ledger export', 4, '…ag-canary-7f2 sonnet-5-5', ['cleanup'], 'open', 'code-changed-maybe-done', detail(clockMs, 8, 4,
      'The CSV export duplicates the receipts API and has no callers left in the monorepo.',
      { staleReason: 'code-changed-maybe-done', staleSince: ago(clockMs, 2), anchors: [anchor('touches', 'canary-api@origin/main:src/export/csv.rs:1-80', 'gone')] })),
    note(42, 'todo', 'active', 'Document the fetch interval setting', 11, 'session …c01 opus-5-5', ['docs'], 'done', null, detail(clockMs, 15, 11, 'Documented in the member panel help.', { authorKind: 'session', verified: false })),
    note(101, 'task', 'active', 'Wire settlement receipts into the audit log', 1, 'orchestrator-1 sonnet-5-5', ['audit'], 'in_progress', null, detail(clockMs, 3, 1,
      'Emit one audit record per issued receipt with the entry id and actor.',
      { priority: 'p1', assignee: 'ag-canary-9c1', anchors: [anchor('touches', 'canary-api@origin/main:src/audit.rs:10-44', 'fresh')] })),
    note(102, 'task', 'active', 'Backfill historical receipts into the audit log', 1, 'orchestrator-1 sonnet-5-5', ['audit'], 'blocked', null, detail(clockMs, 3, 1,
      'Waits for the audit log wiring; run in batches of 500.', { priority: 'p0', assignee: 'owner', parent: 'note-101' })),
    note(103, 'task', 'active', 'Add pagination to the receipts endpoint', 6, 'session …c01 opus-5-5', ['api'], 'open', null, detail(clockMs, 6, 6, 'Cursor pagination, page size 50.', { authorKind: 'session', verified: false, priority: 'p2' })),
    note(104, 'task', 'active', 'Rename the settle entry point', 18, 'orchestrator-1 sonnet-5-5', [], 'done', null, detail(clockMs, 25, 18, 'Done in a single commit.', { priority: 'p3', assignee: 'ag-canary-1a8' })),
    note(120, 'gotcha', 'unverified', 'Embedding dimensions must match the index', 1, 'vacuum b-canary-03', ['index', 'embedding'], null, null, detail(clockMs, 1, 1,
      'A provider that returns another dimension count is rejected at publish time.',
      { authorKind: 'vacuum', verified: false, unverifiedReason: 'code contradicts: dimensions are now checked at build time', fields: [{ name: 'severity', value: 'med' }],
        anchors: [anchor('triggered_by', 'canary-api@origin/main:src/embed.rs:55-70', 'fresh')] })),
    note(121, 'fact', 'unverified', 'The resident answers status within five seconds', 2, 'session …77e haiku-5-5', ['status'], null, 'lines-changed', detail(clockMs, 2, 2,
      'The status read deadline is five seconds, after which clients retry.',
      { authorKind: 'session', verified: false, unverifiedReason: 'author unsure: not reproduced on the current build', staleReason: 'lines-changed', staleSince: ago(clockMs, 1),
        anchors: [anchor('about', 'canary-api@origin/main:src/resident.rs:310-318', 'stale')] })),
    note(122, 'decision', 'unverified', 'Use the vector index for every query', 3, 'vacuum b-canary-03', ['search'], 'proposed', 'symbol-changed', detail(clockMs, 9, 3,
      'Route all queries through the vector index.',
      { authorKind: 'vacuum', verified: false, unverifiedReason: 'wrong claim: lexical search is the default', staleReason: 'symbol-changed', staleSince: ago(clockMs, 3),
        anchors: [anchor('affects', 'symbol:rust:search::route', 'stale', [], 'rust:search::route')] })),
    note(123, 'howto', 'unverified', 'Clear the pack cache', 5, 'vacuum b-canary-03', ['pack'], null, null, detail(clockMs, 19, 5,
      'Delete the cache directory and restart the resident.',
      { authorKind: 'vacuum', verified: false, unverifiedReason: 'command failed on re-run', fields: [{ name: 'command', value: 'rm -r .agent-memory/cache' }] })),
    note(13, 'fact', 'superseded', 'Shared socket callers can refresh', 12, 'owner', ['socket'], null, null, detail(clockMs, 40, 12,
      'Replaced: refresh is owner-only.', { authorKind: 'owner', supersededBy: 'note-57' })),
  ];
}

/**
 * The canary documents as the resident lists them: rows of the same `note_list` page as the notes, category `document`, a
 * document status (`draft`, `current`) in the status column. Hub projects them out of the notes list, so these rows exist
 * only in resident-level fixtures; the long Markdown body is what a `show` of one would return, and no notes read may fetch it.
 */
export function canaryDocuments(clockMs: number): NoteItem[] {
  const body = '# Canary document\n\n' + 'Long-form text that only the Documents view fetches.\n'.repeat(40);
  const document = (id: number, state: string, title: string, updated: number, status: string, labels: string[]): NoteItem =>
    ({ id: 'note-' + id, category: 'document', state, title, updated: ago(clockMs, updated), author: 'session …d0c haiku-5-5', labels, status, stale: null,
      detail: detail(clockMs, updated + 5, updated, body, { authorKind: 'session', verified: false, fields: [{ name: 'doc_kind', value: 'plan' }, { name: 'summary', value: 'Canary document summary' }],
        ...(state === 'unverified' ? { unverifiedReason: 'author unsure: not reviewed' } : {}) }) });
  return [
    document(210, 'active', 'Release checklist', 0, 'current', ['release']),
    document(211, 'active', 'Operations runbook', 0, 'current', ['ops']),
    document(212, 'unverified', 'Draft migration plan', 0, 'draft', ['migration']),
    document(213, 'active', 'Ledger design notes', 3, 'draft', ['ledger']),
    document(214, 'active', 'Onboarding guide', 10, 'current', ['docs']),
    // The oldest unverified item of the mixed set is a document, ahead of every unverified note.
    document(215, 'unverified', 'Retention policy draft', 30, 'draft', ['policy']),
    document(216, 'superseded', 'Old release checklist', 12, 'current', ['release']),
  ];
}

/** The canary notes and documents together, as one resident lists them. */
export function canaryMixed(clockMs: number): NoteItem[] {
  return [...canaryNotes(clockMs), ...canaryDocuments(clockMs)];
}

/** Counters the resident's `Notes:` status line would carry for `notes`. */
export function notesSummary(notes: readonly NoteItem[]): MemoryNotesSummary {
  const live = notes.filter(item => item.state === 'active' || item.state === 'unverified');
  const unverified = live.filter(item => item.state === 'unverified');
  const oldest = unverified.map(item => item.updated).sort()[0] ?? null;
  const categories = NOTE_CATEGORIES.flatMap(name => {
    const count = live.filter(item => item.category === name).length;
    return count ? [{ name, count }] : [];
  });
  return {
    live: live.length, unverified: unverified.length, oldest, stale: live.filter(item => item.stale !== null).length,
    openTasks: live.filter(item => item.category === 'task' && ['open', 'in_progress', 'blocked'].includes(item.status ?? '')).length,
    backlogTasks: live.filter(item => item.category === 'task' && item.status === 'backlog').length, pending: null, categories,
  };
}

/** The task's place in the resident's default order: `p0` first, a priority it does not know or none last. */
function taskRank(item: NoteItem): number {
  const index = NOTE_PRIORITIES.findIndex(priority => priority === item.detail?.priority);
  return index < 0 ? NOTE_PRIORITIES.length : index;
}

/** The notes one request selects, newest change first, with the resident's `o<offset>` continuation. */
function select(notes: readonly NoteItem[], query: Notes): MemoryNotesPage {
  const matching = notes.filter(item => (query.category === null || item.category === query.category)
    && (query.state === 'stale' ? item.stale !== null : item.state === query.state)
    && (query.label === null || item.labels.includes(query.label)) && (query.status === null || item.status === query.status)
    && (query.assignee === null || item.detail?.assignee === query.assignee))
    .sort(query.category === 'task'
      // The resident's default task order: priority first, unset last; it holds across pages.
      ? (a, b) => taskRank(a) - taskRank(b) || b.updated.localeCompare(a.updated) || Number(b.id.slice(5)) - Number(a.id.slice(5))
      : (a, b) => b.updated.localeCompare(a.updated) || Number(b.id.slice(5)) - Number(a.id.slice(5)));
  const offset = query.after ? Number(query.after.slice(1)) : 0;
  const items = matching.slice(offset, offset + query.limit);
  const end = offset + items.length;
  return { workspace: query.workspace, support: 'ok', state: query.state, category: query.category, total: matching.length, items, next: end < matching.length ? 'o' + end : null };
}

/** Answers the notes list route: the canary notes for one workspace, an older resident for others, per scenario. */
export function fixtureMemoryNotes(query: Notes, scenario: FixtureScenario, clockMs: number): { data: MemoryNotesPage | null; observations: Observation[] } {
  const observation = (outcome: Observation['outcome']): Observation[] => [{ source: 'memory', outcome, producerAtMs: null, observedAtMs: clockMs }];
  if (scenario === 'unavailable') return { data: null, observations: observation('unavailable') };
  if (scenario === 'incompatible') return { data: null, observations: observation('incompatible') };
  if (NOTES_UNSUPPORTED.includes(query.workspace)) {
    return { data: { workspace: query.workspace, support: 'unsupported', state: query.state, category: query.category, total: 0, items: [], next: null }, observations: observation('incompatible') };
  }
  const notes = scenario === 'empty' || query.workspace !== NOTES_WORKSPACE ? [] : canaryNotes(clockMs);
  return { data: select(notes, query), observations: observation('ok') };
}

/** Answers the review digest route with the three oldest canary unverified notes. */
export function fixtureMemoryNotesDigest(query: Digest, scenario: FixtureScenario, clockMs: number): { data: MemoryNotesDigest | null; observations: Observation[] } {
  const observation = (outcome: Observation['outcome']): Observation[] => [{ source: 'memory', outcome, producerAtMs: null, observedAtMs: clockMs }];
  if (scenario === 'unavailable') return { data: null, observations: observation('unavailable') };
  if (scenario === 'incompatible') return { data: null, observations: observation('incompatible') };
  const queue = scenario === 'empty' || query.workspace !== NOTES_WORKSPACE ? [] : canaryNotes(clockMs).filter(item => item.state === 'unverified').sort((a, b) => a.updated.localeCompare(b.updated));
  const data: MemoryNotesDigest = {
    workspace: query.workspace, unverified: queue.length, oldestAt: queue.length ? queue[0].updated + 'T03:41:00Z' : null, batch: queue.length ? 'b-canary-03' : null,
    sample: queue.slice(0, 3).map(item => ({ id: item.id, category: item.category, title: item.title, reason: item.detail?.unverifiedReason ?? null })),
    notify: queue.length > 0, why: queue.length ? queue.length + ' notes need review' : null,
  };
  return { data, observations: observation(queue.length ? 'ok' : 'missing') };
}
