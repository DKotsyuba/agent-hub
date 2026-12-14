/**
 * A fake Agent Memory resident that speaks the 0.8.2 note methods over a Unix socket, for server tests and screenshots.
 *
 * It renders the canary notes of the Hub fixtures in the resident's own wire shapes: the `Notes:` status line, the
 * structured `note_list` page (`data.items`), the `show note-N` text and the `review_digest` data. Every request is
 * recorded so a test can assert which methods Hub sent: reads, and `note_update` only from the task priority route. `older` models a resident that predates the note
 * methods: it still answers status, and closes the connection on anything else, as serde rejection does.
 */
import { createServer, type Server } from 'node:net';
import { chmod, mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { canaryNotes, notesSummary } from '../../packages/client/fixtures/memory-notes.ts';
import { NOTE_PRIORITIES, type NoteItem } from '../../packages/domain/src/index.ts';

/** The fixture clock the canary notes are dated against. */
export const CLOCK = 1_800_000_000_000;

/**
 * The resident's `Notes:` status line for a set of notes. Like the 0.8.18 resident it counts every live category,
 * documents included, in `live` and in the category list; the open task counts come from the notes summary.
 */
export function notesLine(notes: readonly NoteItem[]): string {
  const summary = notesSummary(notes);
  const live = notes.filter(item => item.state === 'active' || item.state === 'unverified');
  const names = [...new Set(live.map(item => item.category))];
  const per = names.map(name => ({ name, count: live.filter(item => item.category === name).length })).sort((a, b) => b.count - a.count || a.name.localeCompare(b.name))
    .map(item => item.name + ' ' + item.count).join(', ');
  const unverified = live.filter(item => item.state === 'unverified');
  const oldest = unverified.map(item => item.updated).sort()[0] ?? null;
  const stale = live.filter(item => item.stale !== null).length;
  return 'Notes: ' + live.length + ' live' + (per ? ' (' + per + ')' : '') + ' · ' + unverified.length + ' unverified'
    + (oldest ? ' (oldest ' + oldest + ')' : '') + ' · ' + stale + ' stale · ' + summary.openTasks + ' open tasks' + (summary.backlogTasks ? ' · ' + summary.backlogTasks + ' backlog tasks' : '');
}

/** `show note-N` exactly as `agent_memory_core::notes::read::show` prints it. */
export function renderShow(item: NoteItem, workspace: string): string {
  const info = item.detail!;
  const out = [`${item.id} · ${item.category} · ${item.state} · rev ${info.revision ?? 1} · ${workspace}`, `title: ${item.title}`];
  out.push(`by ${item.author} (${info.authorKind ?? 'run'}, ${info.verified ? 'verified' : 'unverified attribution'}${info.client ? ', client ' + info.client : ''}) · created ${info.createdAt} · updated ${info.updatedAt}`);
  if (info.repo) out.push(`repo: ${info.repo}`);
  if (info.unverifiedReason) out.push(`unverified: ${info.unverifiedReason}`);
  if (info.staleReason) out.push(`STALE ${info.staleReason}${info.staleSince ? ' since ' + info.staleSince : ''}; re-anchor with memory_note_update add_links or forget the note`);
  const fields: [string, string][] = [...info.fields.map(field => [field.name, field.value] as [string, string])];
  if (item.status) fields.push(['status', item.status]);
  if (info.priority) fields.push(['priority', info.priority]);
  if (info.assignee) fields.push(['assignee', info.assignee]);
  if (info.parent) fields.push(['parent', info.parent]);
  for (const [name, value] of fields.sort((a, b) => a[0].localeCompare(b[0]))) out.push(`${name}: ${value}`);
  if (item.labels.length) out.push(`labels: ${item.labels.join(', ')}`);
  out.push('', info.body, '');
  if (info.anchors.length) {
    out.push('Links');
    for (const anchor of info.anchors) {
      out.push(`  ${anchor.kind} ${anchor.target} (${anchor.status})${anchor.symbol ? ' symbol ' + anchor.symbol : ''}`);
      for (const line of anchor.excerpt) out.push(`    | ${line}`);
    }
  }
  if (info.revisions.length) out.push('Revisions: ' + info.revisions.join(' · '));
  if (info.supersededBy) out.push(`Superseded by ${info.supersededBy}`);
  if (info.supersedes.length) out.push('Supersedes ' + info.supersedes.join(', '));
  return out.join('\n') + '\n';
}

/** Options of the fake resident. */
export interface NotesResidentOptions {
  /** Notes served; defaults to the canary set. An empty list models a workspace without a notes store. */
  notes?: NoteItem[];
  /** Notes of a workspace by name, overriding `notes`; a listed workspace without an entry has no notes store. */
  byWorkspace?: Record<string, NoteItem[]>;
  /** Predates the note methods: status works, every other method closes the connection. A list limits that to those workspaces. */
  older?: boolean | string[];
  workspaces?: string[];
  /** Refuse `note_list` with this safe error code. */
  refuse?: string;
  /** Models a resident that predates documents: `note_list` with `category: "document"` is refused as an invalid category. */
  withoutDocuments?: boolean;
  /** Refuse `note_update` with this safe error code, as `result.data.error.code`. */
  refuseUpdate?: string;
}

/** The request handler: a reply object, or `'close'` to drop the connection. */
export function notesResident(options: NotesResidentOptions = {}) {
  const workspaces = options.workspaces ?? ['canary-main'];
  return (request: Record<string, any>): unknown => {
    const name = request.selection?.workspace;
    if (name !== undefined && !workspaces.includes(name)) return { version: 1, error: 'invalid_workspace' };
    const notes = options.byWorkspace ? options.byWorkspace[name ?? workspaces[0]] ?? [] : options.notes ?? canaryNotes(CLOCK);
    const older = Array.isArray(options.older) ? options.older.includes(name ?? workspaces[0]) : options.older === true;
    const method: string = request.method;
    if (method === 'status') {
      const lines = [`Workspace ${name ?? workspaces[0]}`, 'Service incremental refresh, 48210 chunks', 'Progress ' + JSON.stringify({ v: 1, running: false, phase: 'idle', percent: 0, failed: false, last: 'incremental refresh, 48210 chunks' }),
        ...JSON.stringify({ built_at_unix: Math.floor(CLOCK / 1000) - 420, mode: 'incremental', seconds: 18.4, chunks: 48_210, files: 3_912, database_bytes: 641_000_000, sources: { code: 41_300 }, revisions: { 'canary-api': ['a'.repeat(40)] }, bases: { 'canary-api': 'origin/main' } }, null, 2).split('\n')];
      if (!older && notes.length) lines.push(notesLine(notes));
      return { version: 1, result: { text: lines.join('\n') + '\n', cursor: null } };
    }
    if (older) return 'close';
    if (method === 'note_list') {
      if (options.refuse) return { version: 1, error: options.refuse };
      const args = request.arguments ?? {};
      if (options.withoutDocuments && args.category === 'document') return { version: 1, error: 'request_unavailable' };
      const state: string = args.state ?? 'active';
      // Like the resident's default task order: priority first (`p0` before `p1`, unset last), which holds across pages.
      const rank = (item: NoteItem) => { const index = NOTE_PRIORITIES.findIndex(priority => priority === item.detail?.priority); return index < 0 ? NOTE_PRIORITIES.length : index; };
      const order = args.category === 'task' ? (a: NoteItem, b: NoteItem) => rank(a) - rank(b) || b.updated.localeCompare(a.updated) || Number(b.id.slice(5)) - Number(a.id.slice(5))
        : (a: NoteItem, b: NoteItem) => b.updated.localeCompare(a.updated) || Number(b.id.slice(5)) - Number(a.id.slice(5));
      const matching = notes.filter(item => (!args.category || item.category === args.category) && (state === 'all' || (state === 'stale' ? item.stale !== null : item.state === state))
        && (!args.label || item.labels.includes(args.label)) && (!args.status || item.status === args.status) && (!args.assignee || item.detail?.assignee === args.assignee))
        .sort(order);
      const offset = request.cursor ? Number(String(request.cursor).slice(1)) : 0;
      const limit: number = args.limit ?? 10;
      const items = matching.slice(offset, offset + limit).map(({ detail: _detail, ...item }) => item);
      const end = offset + items.length;
      const data: Record<string, unknown> = { items, total: matching.length };
      if (end < matching.length) data.cursor = 'o' + end;
      return { version: 1, result: { text: `Notes · ${state} · ${matching.length}\n`, cursor: data.cursor ?? null, data } };
    }
    if (method === 'show') {
      const item = notes.find(candidate => candidate.id === request.arguments?.reference);
      return item ? { version: 1, result: { text: renderShow(item, name ?? workspaces[0]), cursor: null } } : { version: 1, error: 'invalid_reference' };
    }
    if (method === 'review_digest') {
      const queue = notes.filter(item => item.state === 'unverified').sort((a, b) => a.updated.localeCompare(b.updated) || Number(a.id.slice(5)) - Number(b.id.slice(5)));
      const data = {
        kind: 'agent-memory/notes-review', workspace: name, unverified: queue.length, oldest_at: queue.length ? queue[0].updated + 'T03:41:00Z' : undefined,
        sample: queue.slice(0, 3).map(item => ({ id: item.id, category: item.category, title: item.title, reason: item.detail?.unverifiedReason ?? undefined })),
        batch: 'b-canary-03', digest: 'sha256:canary', next: 'memory_note_list {"state":"unverified"}', notify: queue.length > 0, why: `${queue.length} notes need review`, notice: '',
      };
      return { version: 1, result: { text: `${queue.length} unverified notes; notify: true\n`, cursor: null, data } };
    }
    if (method === 'note_update') {
      const args = request.arguments ?? {};
      const item = notes.find(candidate => candidate.id === args.id);
      if (options.refuseUpdate) return noteRefused(options.refuseUpdate);
      if (!item) return noteRefused('note_conflict');
      if (item.detail!.revision !== args.expect_revision) return noteRefused('note_conflict');
      const unchanged = (item.detail!.priority ?? null) === (args.fields?.priority ?? null);
      item.detail = { ...item.detail!, revision: item.detail!.revision! + (unchanged ? 0 : 1), priority: args.fields?.priority ?? null };
      // The resident's success data: the note's number, its category and its revision.
      return { version: 1, result: { text: `${item.id} ${unchanged ? 'unchanged' : 'updated'}\n`, cursor: null,
        data: { action: unchanged ? 'unchanged' : 'updated', id: Number(item.id.slice('note-'.length)), category: item.category, revision: item.detail.revision } } };
    }
    return { version: 1, error: 'request_unavailable' };
  };
}

/** A note refusal as the resident sends it: a well-formed envelope whose `result.data.error.code` names the refusal. */
export function noteRefused(code: string) {
  return { version: 1, result: { text: `${code}\n`, cursor: null, data: { error: { code, message: 'Private diagnostic' } } } };
}

/** A listening fake resident socket owned by the current user, with every received request recorded. */
export async function serveResident(behavior: (request: Record<string, any>) => unknown, at?: string) {
  const directory = at ? null : await mkdtemp(join(tmpdir(), 'hub-notes-'));
  if (directory) await chmod(directory, 0o750);
  const path = at ?? join(directory!, 'memory.sock');
  const requests: Record<string, any>[] = [];
  const server: Server = createServer(socket => {
    let buffer = '';
    socket.on('error', () => {});
    socket.on('data', chunk => {
      buffer += chunk.toString();
      const end = buffer.indexOf('\n');
      if (end < 0) return;
      const request = JSON.parse(buffer.slice(0, end));
      requests.push(request);
      const reply = behavior(request);
      if (reply === 'close') socket.destroy(); else socket.end(JSON.stringify(reply) + '\n');
    });
  });
  await new Promise<void>(resolve => server.listen(path, resolve));
  await chmod(path, 0o660);
  return { path, requests, async close() { server.close(); if (directory) await rm(directory, { recursive: true, force: true }); } };
}
