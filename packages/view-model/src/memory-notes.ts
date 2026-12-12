/** Framework-free Memory notes model: category counters, state and anchor tones, task ordering and anchor references. */
import type { MemoryNotesSummary, NoteCategory, NoteItem } from '../../domain/src/index.ts';
import { NOTE_CATEGORIES } from '../../domain/src/index.ts';

/** Tone shared with the status badges. */
export type NoteTone = 'good' | 'active' | 'warning' | 'error' | 'neutral';

/** Tone of a stored note state: unverified asks for review, superseded is history. */
export function noteStateTone(state: string): NoteTone {
  return state === 'active' ? 'good' : state === 'unverified' ? 'warning' : 'neutral';
}

/** Tone of an anchor's live status: moved text is still found, stale or gone anchors need a fix. */
export function anchorTone(status: string): NoteTone {
  return status === 'fresh' ? 'good' : status === 'moved' ? 'active' : status === 'stale' ? 'warning' : status === 'gone' ? 'error' : 'neutral';
}

/** Tone of a task or decision status word. */
export function noteStatusTone(status: string): NoteTone {
  switch (status) {
    case 'in_progress': return 'active';
    case 'blocked': case 'rejected': return 'error';
    case 'open': case 'proposed': return 'warning';
    case 'done': case 'accepted': return 'good';
    default: return 'neutral';
  }
}

/** Tone of a task priority: `p0` is the most urgent. */
export function notePriorityTone(priority: string): NoteTone {
  return priority === 'p0' ? 'error' : priority === 'p1' ? 'warning' : 'neutral';
}

/** Status values the filter offers for a category; only decisions, todos and tasks have one. */
export function noteStatuses(category: string | null): readonly string[] {
  switch (category) {
    case 'decision': return ['accepted', 'proposed', 'rejected'];
    case 'todo': return ['open', 'done'];
    case 'task': return ['open', 'in_progress', 'blocked', 'backlog', 'done', 'cancelled'];
    default: return [];
  }
}

/** One category with its live count; categories the resident adds later follow the known ones in its order. */
export type NoteCategoryCount = { name: string; count: number; known: boolean };

/** Counters for every known category, zero when the resident lists none, then any unknown category it reports. Documents have their own view and never count as a notes category. */
export function noteCategoryCounts(summary: Pick<MemoryNotesSummary, 'categories'> | null | undefined): NoteCategoryCount[] {
  const reported = new Map((summary?.categories ?? []).map(item => [item.name, item.count]));
  const known = NOTE_CATEGORIES.map(name => ({ name: name as string, count: reported.get(name) ?? 0, known: true }));
  const extra = [...reported].filter(([name]) => name !== 'document' && !(NOTE_CATEGORIES as readonly string[]).includes(name)).map(([name, count]) => ({ name, count, known: false }));
  return [...known, ...extra];
}

/** Whether a category name is one the page has a localized label for. */
export function knownNoteCategory(name: string): name is NoteCategory {
  return (NOTE_CATEGORIES as readonly string[]).includes(name);
}

/** Whole days between a `YYYY-MM-DD` date and `now`; null for any other text. */
export function noteAgeDays(date: string | null | undefined, now: number): number | null {
  if (!date || !/^\d{4}-\d{2}-\d{2}/.test(date)) return null;
  const at = Date.parse(date.length === 10 ? date + 'T00:00:00Z' : date);
  return Number.isFinite(at) ? Math.max(0, Math.floor((now - at) / 86_400_000)) : null;
}

/** Task order on a board: work in flight first, blocked next, then waiting, undecided backlog, finished and dropped last, urgent before relaxed. */
const TASK_ORDER = ['in_progress', 'blocked', 'open', 'backlog', 'done', 'cancelled'];

/** Sorts one page of tasks by status then priority; other notes keep the resident's order. */
export function sortTasks(items: readonly NoteItem[]): NoteItem[] {
  const rank = (item: NoteItem) => { const index = TASK_ORDER.indexOf(item.status ?? ''); return index < 0 ? TASK_ORDER.length : index; };
  return items.map((item, index) => ({ item, index })).sort((a, b) =>
    rank(a.item) - rank(b.item) || (a.item.detail?.priority ?? 'p9').localeCompare(b.item.detail?.priority ?? 'p9') || a.index - b.index).map(entry => entry.item);
}

/** A note anchor target split into its parts; a target of another kind (symbol, commit, glob, report) is kept whole. */
export type NoteAnchorTarget = { repo: string; revision: string; path: string; range: string | null } | { raw: string };

/** Splits `repo@rev:path:A-B`; `symbol:…`, `repo@<sha>`, `repo:<glob>` and record ids stay as `raw`. */
export function splitAnchorTarget(target: string): NoteAnchorTarget {
  const match = /^([^@:\s/]+)@([^:\s]+):(.+?)(?::(\d+(?:-\d+)?))?$/.exec(target);
  return match ? { repo: match[1], revision: match[2], path: match[3], range: match[4] ?? null } : { raw: target };
}

/** Whether any anchor of a note needs attention. */
export function anchorsNeedFix(statuses: readonly string[]): boolean {
  return statuses.some(status => status === 'stale' || status === 'gone');
}

/** Localization key for the notice shown when the notes read gave no list: unsupported resident or a refusal code. */
export function notesNoticeKey(support: 'ok' | 'unsupported' | undefined, code: string | null | undefined): string {
  if (support === 'unsupported') return 'Notes unsupported';
  return code === 'invalid_workspace' ? 'Memory code invalid_workspace' : 'Notes unavailable';
}
