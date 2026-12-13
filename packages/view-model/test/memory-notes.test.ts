/** Memory notes presentation model: counters, tones, task ordering, ages and anchor references. */
import assert from 'node:assert/strict';
import test from 'node:test';
import type { NoteItem } from '../../domain/src/index.ts';
import {
  anchorTone, anchorsNeedFix, knownNoteCategory, noteAgeDays, noteCategoryCounts, notePriorityTone, noteStateTone, noteStatusTone, noteStatuses, notesNoticeKey, sortTasks, splitAnchorTarget,
} from '../src/index.ts';

test('every known category is counted, zero when absent, and an unknown category follows', () => {
  const counts = noteCategoryCounts({ categories: [{ name: 'gotcha', count: 88 }, { name: 'task', count: 4 }, { name: 'lesson', count: 2 }] });
  assert.deepEqual(counts.map(item => item.name), ['fact', 'decision', 'convention', 'gotcha', 'howto', 'todo', 'task', 'experiment', 'lesson']);
  assert.deepEqual(counts.filter(item => item.count > 0).map(item => [item.name, item.count, item.known]), [['gotcha', 88, true], ['task', 4, true], ['lesson', 2, false]]);
  assert.equal(noteCategoryCounts(null).every(item => item.count === 0 && item.known), true);
  assert.equal(knownNoteCategory('howto'), true);
  assert.equal(knownNoteCategory('lesson'), false);
});

test('state, anchor, status and priority tones separate what needs attention', () => {
  assert.deepEqual(['active', 'unverified', 'superseded'].map(noteStateTone), ['good', 'warning', 'neutral']);
  assert.deepEqual(['fresh', 'moved', 'stale', 'gone', 'other'].map(anchorTone), ['good', 'active', 'warning', 'error', 'neutral']);
  assert.deepEqual(['in_progress', 'blocked', 'open', 'done', 'cancelled'].map(noteStatusTone), ['active', 'error', 'warning', 'good', 'neutral']);
  assert.deepEqual(['p0', 'p1', 'p2', 'p3'].map(notePriorityTone), ['error', 'warning', 'neutral', 'neutral']);
  assert.equal(anchorsNeedFix(['fresh', 'moved']), false);
  assert.equal(anchorsNeedFix(['fresh', 'gone']), true);
});

test('only decisions, todos and tasks offer a status filter', () => {
  assert.deepEqual(noteStatuses('task'), ['open', 'in_progress', 'blocked', 'backlog', 'done', 'cancelled']);
  assert.deepEqual(noteStatuses('todo'), ['open', 'done']);
  assert.deepEqual(noteStatuses('fact'), []);
  assert.deepEqual(noteStatuses(null), []);
});

/** A minimal listed task. */
const task = (id: string, status: string, priority: string | null): NoteItem => ({
  id, category: 'task', state: 'active', title: id, updated: '2026-12-01', author: '', labels: [], status, stale: null,
  detail: priority === null ? null : { revision: 1, createdAt: null, updatedAt: null, authorKind: null, verified: null, client: null, repo: null, unverifiedReason: null, staleReason: null,
    staleSince: null, priority, assignee: null, parent: null, fields: [], body: '', anchors: [], revisions: [], supersededBy: null, supersedes: [] },
});

test('tasks sort by status then priority and keep the resident order among equals', () => {
  const sorted = sortTasks([task('a', 'done', 'p0'), task('b', 'open', 'p2'), task('c', 'in_progress', 'p3'), task('d', 'open', 'p0'), task('e', 'blocked', 'p1'), task('f', 'open', null), task('g', 'open', null), task('h', 'weird', 'p0')]);
  assert.deepEqual(sorted.map(item => item.id), ['c', 'e', 'd', 'b', 'f', 'g', 'a', 'h']);
});

test('note ages count whole days from a date and reject other text', () => {
  const now = Date.parse('2026-12-10T15:00:00Z');
  assert.deepEqual([noteAgeDays('2026-12-10', now), noteAgeDays('2026-12-07', now), noteAgeDays('2026-12-11', now), noteAgeDays('2026-12-07T03:41:00Z', now)], [0, 3, 0, 3]);
  assert.deepEqual([noteAgeDays(null, now), noteAgeDays('yesterday', now), noteAgeDays('', now)], [null, null, null]);
});

test('anchor targets split into repository, revision, path and range, other kinds stay whole', () => {
  assert.deepEqual(splitAnchorTarget('canary-api@origin/main:src/resident.rs:1663-1665'), { repo: 'canary-api', revision: 'origin/main', path: 'src/resident.rs', range: '1663-1665' });
  assert.deepEqual(splitAnchorTarget('canary-api@origin/main:xtask/src/main.rs'), { repo: 'canary-api', revision: 'origin/main', path: 'xtask/src/main.rs', range: null });
  for (const raw of ['symbol:rust:search::route', 'canary-api@' + 'a'.repeat(40), 'canary-api:src/handlers/**', 'ag-canary-1', 'note-12']) assert.deepEqual(splitAnchorTarget(raw), { raw });
});

test('a notes notice names an unsupported resident, a missing workspace or a plain failure', () => {
  assert.equal(notesNoticeKey('unsupported', undefined), 'Notes unsupported');
  assert.equal(notesNoticeKey(undefined, 'invalid_workspace'), 'Memory code invalid_workspace');
  assert.equal(notesNoticeKey(undefined, 'request_failed'), 'Notes unavailable');
  assert.equal(notesNoticeKey('ok', undefined), 'Notes unavailable');
});

test('a document category reported by the resident never becomes a notes category chip', () => {
  const counts = noteCategoryCounts({ categories: [{ name: 'document', count: 9 }, { name: 'fact', count: 3 }, { name: 'lesson', count: 1 }] });
  assert.deepEqual(counts.map(item => item.name), ['fact', 'decision', 'convention', 'gotcha', 'howto', 'todo', 'task', 'experiment', 'lesson']);
  assert.equal(knownNoteCategory('document'), false);
});
