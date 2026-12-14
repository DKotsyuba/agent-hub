/** Contract of the owner task priority write: one Agent Memory `note_update` of the `priority` field of an existing task. */
import { matching, nullable, object, oneOf, type Decoded } from './schema.ts';
import { resourceId } from './common.ts';

/** Write route; served under the same guard as the other Agent Memory actions. */
export const NOTE_PRIORITY_PATH = '/api/memory/notes/priority';

/** Required on every priority POST, so a simple cross-site form cannot reach the write. */
export const NOTE_PRIORITY_HEADER = 'x-agent-hub-note-priority';
export const NOTE_PRIORITY_HEADER_VALUE = '1';

/** Priorities a task may carry; `null` clears the field. */
export const NOTE_PRIORITIES = ['p0', 'p1', 'p2', 'p3'] as const;
export type NotePriority = typeof NOTE_PRIORITIES[number];

/** Exact request body of the priority endpoint. */
export interface NotePriorityWriteRequest { workspace: string; id: string; expect_revision: number; priority: NotePriority | null }

/** A validated write; unknown fields, a malformed note id or another priority are refused. */
export function notePriorityWriteRequest(value: unknown): NotePriorityWriteRequest {
  if (!value || typeof value !== 'object' || Array.isArray(value)) throw new TypeError('Invalid task priority request.');
  const body = value as Record<string, unknown>;
  const keys = Object.keys(body);
  if (keys.length !== 4 || !['workspace', 'id', 'expect_revision', 'priority'].every(key => keys.includes(key))) throw new TypeError('Invalid task priority request.');
  const workspace = resourceId(body.workspace);
  const id = body.id;
  const revision = body.expect_revision;
  const priority = body.priority;
  if (typeof id !== 'string' || !/^note-\d{1,9}$/.test(id) || typeof revision !== 'number' || !Number.isSafeInteger(revision) || revision < 0
    || (priority !== null && !(NOTE_PRIORITIES as readonly unknown[]).includes(priority))) throw new TypeError('Invalid task priority request.');
  return { workspace, id, expect_revision: revision, priority: priority as NotePriority | null };
}

/** Result of the applied write; the note's new revision is read with its next `show`. */
export const notePriorityApplied = object({ workspace: resourceId, id: matching(/^note-\d{1,9}$/, 'note id'), priority: nullable(oneOf(...NOTE_PRIORITIES)) });
export type NotePriorityApplied = Decoded<typeof notePriorityApplied>;
