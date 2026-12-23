/**
 * Agent Memory notes: projections of the resident's `note_list` data, `show note-N` text and `review_digest`.
 *
 * These are read projections. The reader sends `note_list`, `show` for `note-N` references and `review_digest` without
 * `ack`, nothing else; the one note write, a task's `priority` field, lives in `taskPriority`. A resident older than 0.8.0 closes the connection on the unknown note methods while its
 * status still reads; that combination is reported as `unsupported`, never as an empty list.
 */
import { dependencyWarning, memoryNotesSummary, noteDetail, type MemoryNotesDigest, type MemoryNotesPage, type MemoryNotesSummary, type NoteAnchor, type NoteDetail, type NoteItem } from '@agent-hub/domain';
import { HubError } from './errors.ts';
import { block, clean, code, record, str, whole } from './memory-text.ts';

/** A note body is at most 4000 bytes in the resident; fields, anchors and excerpts are bounded here. */
const BODY_LIMIT = 4000;
const FIELD_LIMIT = 600;
const ANCHORS = 12;
const EXCERPT_LINES = 5;
const REVISIONS = 8;
/** Notes shown in detail at once, so one list page costs a bounded number of `show` reads. */
export const SHOW_CONCURRENCY = 5;

/** Category fields the resident prints (alphabetically, `status` included, which the list row already carries) as `name: value` lines in `show`; any other `name:` line belongs to the body. */
const FIELD_NAMES = ['source_hint', 'status', 'decided_by', 'decided_at', 'rationale', 'alternatives', 'strength', 'severity', 'symptom', 'trigger',
  'workaround', 'command', 'verified_at', 'verified_by', 'prereqs', 'priority', 'assignee', 'parent'];
const FIELD_LINE = new RegExp('^(' + FIELD_NAMES.join('|') + '): ?(.*)$');
// Experiment fields are recognized only in experiment headers to preserve other note categories.
const EXPERIMENT_FIELD_LINE = /^(subject|hypothesis|code_version|dataset_id|dataset_version|period_start|period_end|methodology|parameters|metrics|limitations|verdict|market_regime|cost_model): ?(.*)$/;
const DATE = /^\d{4}-\d{2}-\d{2}$/;

/** One-line history entries the resident prints after the links. */
const TRAILER = /^(?:Revisions: |Superseded by |Supersedes |Similar: |Journal: )/;

/** A date as `YYYY-MM-DD`, or null. */
function day(value: string | undefined): string | null {
  return value !== undefined && DATE.test(value) ? value : null;
}

/** Projects the text and category fields of `show note-N`; returns null when the page is not a note page. */
export function parseNoteShow(page: string): NoteDetail | null {
  const lines = page.split('\n');
  const head = /^note-(\d+) · ([^·]+) · ([^·]+) · rev (\d+)/.exec(lines[0] ?? '');
  if (!head) return null;
  let at = 1;
  const detail: NoteDetail = {
    revision: whole(Number(head[4])), createdAt: null, updatedAt: null, authorKind: null, verified: null, client: null, repo: null,
    unverifiedReason: null, staleReason: null, staleSince: null, priority: null, assignee: null, parent: null, fields: [],
    body: '', anchors: [], revisions: [], supersededBy: null, supersedes: [],
  };
  // The header block runs to the first blank line; a multi-line field value continues until the next recognized line.
  let open: { name: string; value: string[] } | null = null;
  const fields: { name: string; value: string[] }[] = [];
  for (; at < lines.length && lines[at] !== ''; at++) {
    const line = lines[at];
    const by = /^by .* \(([^,)]+), (verified|unverified attribution)(?:, client ([^)]*))?\) · created (\S+) · updated (\S+)$/.exec(line);
    if (by) { detail.authorKind = clean(by[1], 20); detail.verified = by[2] === 'verified'; detail.client = by[3] ? clean(by[3], 80) : null; detail.createdAt = day(by[4]); detail.updatedAt = day(by[5]); open = null; continue; }
    if (line.startsWith('title: ') || line.startsWith('labels: ')) { open = null; continue; }
    if (line.startsWith('repo: ')) { detail.repo = clean(line.slice(6), 80); open = null; continue; }
    if (line.startsWith('unverified: ')) { detail.unverifiedReason = clean(line.slice(12)); open = null; continue; }
    const stale = /^STALE (\S+)(?: since (\d{4}-\d{2}-\d{2}))?(?:;|$)/.exec(line);
    if (stale) { detail.staleReason = clean(stale[1], 80); detail.staleSince = stale[2] ?? null; open = null; continue; }
    const field = FIELD_LINE.exec(line) ?? (head[2].trim() === 'experiment' ? EXPERIMENT_FIELD_LINE.exec(line) : null);
    if (field) { open = { name: field[1], value: [field[2]] }; fields.push(open); continue; }
    open?.value.push(line);
  }
  for (const { name, value } of fields) {
    const joined = clean(value.join('\n'), FIELD_LIMIT);
    if (name === 'priority') detail.priority = joined || null;
    else if (name === 'assignee') detail.assignee = joined || null;
    else if (name === 'parent') detail.parent = joined || null;
    else if (name !== 'status' && joined) detail.fields.push({ name, value: joined });
  }
  // The body ends where the trailer begins: the last `Links` block, then the one-line history entries.
  let end = lines.length;
  while (end > at && (lines[end - 1] === '' || TRAILER.test(lines[end - 1]))) end--;
  let linksAt = -1;
  for (let index = end - 1; index > at; index--) {
    if (lines[index] === 'Links' && lines[index - 1] === '') { linksAt = index; break; }
    if (!/^ {2,}/.test(lines[index])) break;
  }
  const bodyEnd = linksAt >= 0 ? linksAt : end;
  detail.body = block(lines.slice(at + 1, bodyEnd).join('\n'), BODY_LIMIT);
  if (linksAt >= 0) {
    let anchor: NoteAnchor | null = null;
    for (const line of lines.slice(linksAt + 1, end)) {
      const link = /^ {2}(\S+) (\S+) \(([^)]+)\)(?: symbol (\S+))?$/.exec(line);
      if (link) {
        if (detail.anchors.length >= ANCHORS) break;
        anchor = { kind: clean(link[1], 40), target: clean(link[2], 400), status: clean(link[3], 20), symbol: link[4] ? clean(link[4], 200) : null, excerpt: [] };
        detail.anchors.push(anchor);
      } else if (anchor && line.startsWith('    | ') && anchor.excerpt.length < EXCERPT_LINES) anchor.excerpt.push(code(line.slice(6)));
    }
  }
  for (const line of lines.slice(end)) {
    const revisions = /^Revisions: (.*)$/.exec(line);
    if (revisions) detail.revisions = revisions[1].split(' · ').slice(0, REVISIONS).map(item => clean(item, 80));
    const by = /^Superseded by (note-\d+)$/.exec(line);
    if (by) detail.supersededBy = by[1];
    const older = /^Supersedes (.*)$/.exec(line);
    if (older) detail.supersedes = older[1].split(', ').filter(id => /^note-\d+$/.test(id)).slice(0, 12);
  }
  return detail;
}

/** The resident's category of long-form documents; Hub lists them only in the Documents view, never as notes. */
export const DOCUMENT_CATEGORY = 'document';

/** Projects a `note_list` row, keeping valid warnings and their traces. Returns null without a usable `note-N` id. */
export function parseNoteRow(raw: unknown): NoteItem | null {
  const row = record(raw);
  const id = str(row.id);
  if (!id || !/^note-\d+$/.test(id)) return null;
  const labels = Array.isArray(row.labels) ? row.labels.filter((label): label is string => typeof label === 'string').slice(0, 12).map(label => clean(label, 40)) : [];
  const warnings = Array.isArray(row.dependency_warnings) ? row.dependency_warnings.flatMap(rawWarning => {
    try { return [dependencyWarning(rawWarning)]; }
    catch (error) {
      if (!(error instanceof TypeError)) throw error;
      return [];
    }
  }) : undefined;
  return {
    ...(warnings === undefined ? {} : { dependency_warnings: warnings }),
    id, category: str(row.category) ?? 'unknown', state: str(row.state) ?? 'active', title: str(row.title) ?? '', updated: str(row.updated) ?? '',
    author: str(row.author) ?? '', labels, status: str(row.status), stale: str(row.stale), detail: null,
  };
}

/** The raw rows of one `note_list` page, at most the resident's page maximum. */
export function noteRows(data: Record<string, unknown>): unknown[] {
  return Array.isArray(data.items) ? data.items.slice(0, 20) : [];
}

/** Whether a raw `note_list` row is a document, which the notes list never shows. */
export function isDocumentRow(raw: unknown): boolean {
  return record(raw).category === DOCUMENT_CATEGORY;
}

/** Projects the resident's notes-only counters, keeping the absence of a store explicit. */
export function parseNotesSummary(value: unknown): MemoryNotesSummary | null {
  if (value === null) return null;
  let summary: MemoryNotesSummary;
  try { summary = memoryNotesSummary(value); }
  catch { throw new HubError('invalid_projection'); }
  if (summary.categories.some(category => category.name === DOCUMENT_CATEGORY)) throw new HubError('invalid_projection');
  return { ...summary, oldest: day(summary.oldest ?? undefined),
    categories: summary.categories.map(category => ({ ...category, name: clean(category.name, 40) })) };
}

/** Cleans the structured note body and its metadata for display, with the same bounds as legacy notes. */
function parseStructuredDetail(value: unknown): NoteDetail | null {
  if (value === null) return null;
  const detail = noteDetail(value);
  return {
    ...detail,
    createdAt: day(detail.createdAt ?? undefined), updatedAt: day(detail.updatedAt ?? undefined),
    authorKind: detail.authorKind === null ? null : clean(detail.authorKind, 20),
    client: detail.client === null ? null : clean(detail.client, 80),
    repo: detail.repo === null ? null : clean(detail.repo, 80),
    unverifiedReason: str(detail.unverifiedReason),
    staleReason: detail.staleReason === null ? null : clean(detail.staleReason, 80),
    staleSince: day(detail.staleSince ?? undefined),
    priority: detail.priority === null ? null : clean(detail.priority, FIELD_LIMIT),
    assignee: detail.assignee === null ? null : clean(detail.assignee, FIELD_LIMIT),
    parent: detail.parent === null ? null : clean(detail.parent, FIELD_LIMIT),
    fields: detail.fields.map(({ name, value }) => ({ name: clean(name, 80), value: clean(value, FIELD_LIMIT) })),
    body: block(detail.body, BODY_LIMIT),
    anchors: detail.anchors.slice(0, ANCHORS).map(anchor => ({
      kind: clean(anchor.kind, 40), target: clean(anchor.target, 400), status: clean(anchor.status, 20),
      symbol: anchor.symbol === null ? null : clean(anchor.symbol, 200),
      excerpt: anchor.excerpt.slice(0, EXCERPT_LINES).map(code),
    })),
    revisions: detail.revisions.slice(0, REVISIONS).map(value => clean(value, 80)),
    supersededBy: detail.supersededBy && /^note-\d+$/.test(detail.supersededBy) ? detail.supersededBy : null,
    supersedes: detail.supersedes.filter(id => /^note-\d+$/.test(id)).slice(0, 12),
  };
}

/** Projects an exact notes-only page and preserves the resident's opaque continuation. */
export function parseNoteList(workspace: string, query: { state: string; category: string | null; after: string | null; limit: number },
  data: Record<string, unknown>): MemoryNotesPage {
  const { cursor = null, items: rows } = data;
  const total = whole(data.total);
  if (!Array.isArray(rows) || rows.length > query.limit || total === null || rows.length > total
    || cursor !== null && (typeof cursor !== 'string' || !cursor || cursor === query.after)) {
    throw new HubError('invalid_projection');
  }
  const items = rows.map(raw => {
    const item = parseNoteRow(raw);
    if (!item || item.category === DOCUMENT_CATEGORY) throw new HubError('invalid_projection');
    try { return { ...item, detail: parseStructuredDetail(record(raw).detail) }; }
    catch { throw new HubError('invalid_projection'); }
  });
  return { workspace, support: 'ok', state: query.state, category: query.category, total, items, next: cursor };
}

/**
 * The notes counters without documents. `documents` carries their live count from the category list and, when it could be
 * read, how many of them are unverified or stale (stale: live ones only); an unreadable unverified count leaves the resident's number, an unreadable stale count withholds it. The oldest
 * unverified date is dropped when a document may hold it.
 */
export function dropDocuments(summary: MemoryNotesSummary, documents: { live: number; unverified: number | null; stale: number | null }): MemoryNotesSummary {
  const minus = (value: number | null, removed: number | null) => value === null || removed === null ? value : Math.max(0, value - removed);
  const unverified = minus(summary.unverified, documents.unverified) ?? 0;
  return {
    // A stale count that could not be taken exactly is not guessed: the stale figure is withheld.
    ...summary, live: minus(summary.live, documents.live) ?? 0, unverified, stale: documents.stale === null ? null : minus(summary.stale, documents.stale),
    oldest: unverified === 0 || (documents.unverified ?? 0) > 0 ? null : summary.oldest,
    categories: summary.categories.filter(item => item.name !== DOCUMENT_CATEGORY),
  };
}

/** Projects the `review_digest` data; the notice text and its delivery decision stay in the resident. */
export function parseDigest(workspace: string, data: Record<string, unknown>): MemoryNotesDigest {
  const sample = (Array.isArray(data.sample) ? data.sample : []).slice(0, 3).flatMap(raw => {
    const row = record(raw);
    const id = str(row.id);
    return id && /^note-\d+$/.test(id) ? [{ id, category: str(row.category) ?? 'unknown', title: str(row.title) ?? '', reason: str(row.reason) }] : [];
  });
  return {
    workspace, unverified: whole(data.unverified) ?? sample.length, oldestAt: str(data.oldest_at), batch: str(data.batch),
    sample, notify: data.notify === true, why: str(data.why),
  };
}

/** Runs `work` over `items` with at most `limit` in flight, keeping the input order of the results. */
export async function mapLimited<T, R>(items: readonly T[], limit: number, work: (item: T) => Promise<R>): Promise<R[]> {
  const results: R[] = new Array(items.length);
  let next = 0;
  const lanes = Array.from({ length: Math.min(limit, items.length) }, async () => {
    while (next < items.length) { const index = next++; results[index] = await work(items[index]); }
  });
  await Promise.all(lanes);
  return results;
}
