/** Agent Memory notes projections (read-only): workspace counters, one filtered list page and the unverified review digest. */
import { dependencyWarnings } from './memory-dependency-warnings.ts';
import { resourceId } from './common.ts';
import { array, bool, count, nullable, object, oneOf, text, type Decoded } from './schema.ts';

/** The categories supported by the Hub notes filter; the page filters by these and shows any other name as received. */
export const NOTE_CATEGORIES = ['fact', 'decision', 'convention', 'gotcha', 'howto', 'todo', 'task', 'experiment'] as const;
/** One note category of the resident's registry. */
export type NoteCategory = (typeof NOTE_CATEGORIES)[number];

/** States the list filter offers; `stale` is a flag set by a refresh, not a stored state, and `forgotten` notes are never shown. */
export const NOTE_STATES = ['active', 'unverified', 'stale', 'superseded'] as const;
/** One state filter value of the notes list. */
export type NoteStateFilter = (typeof NOTE_STATES)[number];

/** Page size bounds of one notes list; the resident accepts 1 through 20. */
export const NOTE_LIMITS = { default: 10, max: 20 } as const;

/** Counters of the resident's `Notes:` status line; absent when the workspace has no notes store or the resident is older than 0.8.0. */
export const memoryNotesSummary = object({
  live: count, unverified: count,
  /** Date of the oldest unverified note, `YYYY-MM-DD`. */
  oldest: nullable(text),
  /** Stale live notes; null when documents hold stale rows that cannot be told apart from notes within a bounded read. */
  stale: nullable(count), openTasks: nullable(count),
  /** Task notes in `backlog` (recorded wishes, not open work); null when the resident predates the count. */
  backlogTasks: nullable(count), pending: nullable(count),
  categories: array(object({ name: text, count })),
});
export type MemoryNotesSummary = Decoded<typeof memoryNotesSummary>;

/** One anchor of a note: its link kind, the pinned target and the live status of the check against the index. */
export const noteAnchor = object({
  kind: text, target: text, status: text, symbol: nullable(text), excerpt: array(text),
});
export type NoteAnchor = Decoded<typeof noteAnchor>;

/** Detail the resident's `show note-N` adds to a list row: authorship, dates, fields, body, anchors and history. */
export const noteDetail = object({
  revision: nullable(count), createdAt: nullable(text), updatedAt: nullable(text),
  authorKind: nullable(text), verified: nullable(bool), client: nullable(text), repo: nullable(text),
  unverifiedReason: nullable(text), staleReason: nullable(text), staleSince: nullable(text),
  priority: nullable(text), assignee: nullable(text), parent: nullable(text),
  /** Remaining category fields such as severity, strength or rationale, in the resident's order. */
  fields: array(object({ name: text, value: text })),
  body: text, anchors: array(noteAnchor),
  revisions: array(text), supersededBy: nullable(text), supersedes: array(text),
});
export type NoteDetail = Decoded<typeof noteDetail>;

/** One listed note; `detail` is null when the resident could not show it (it was forgotten meanwhile, or a read failed). */
export const noteItem = object({
  id: text, category: text, state: text, title: text,
  /** Last change date, `YYYY-MM-DD`. */
  updated: text,
  /** The resident's short author display: agent or session id tail and model. */
  author: text,
  labels: array(text), status: nullable(text), stale: nullable(text), detail: nullable(noteDetail),
  dependency_warnings: dependencyWarnings,
});
export type NoteItem = Decoded<typeof noteItem>;

/** Whether the resident answers notes methods; an older one closes the connection while its status still reads. */
export const noteSupport = oneOf('ok', 'unsupported');

/** One page of notes for the requested filters; documents belong to the Documents view and never appear here, in totals or in counters. */
export const memoryNotesPage = object({
  workspace: resourceId,
  support: noteSupport,
  state: text, category: nullable(text),
  /** Notes matching the filters, documents excluded; null when the resident cannot separate them from documents, so no total is claimed. */
  total: nullable(count), items: array(noteItem),
  /** Continuation for the next page, passed back as `after`; null on the last page. */
  next: nullable(text),
});
export type MemoryNotesPage = Decoded<typeof memoryNotesPage>;

/** One of the oldest unverified notes with the reason it needs review. */
export const noteSample = object({ id: text, category: text, title: text, reason: nullable(text) });
export type NoteSample = Decoded<typeof noteSample>;

/** The resident's `review_digest` of the unverified queue: size, age, the oldest items and its own notice decision. */
export const memoryNotesDigest = object({
  workspace: resourceId, unverified: count, oldestAt: nullable(text), batch: nullable(text),
  sample: array(noteSample), notify: bool, why: nullable(text),
});
export type MemoryNotesDigest = Decoded<typeof memoryNotesDigest>;
