/** The task priority write contract shared by the Hub server and browser. */
import assert from 'node:assert/strict';
import test from 'node:test';
import { notePriorityApplied, notePriorityWriteRequest } from '../src/index.ts';

const write = { workspace: 'canary', id: 'note-12', expect_revision: 3, priority: 'p2' };

test('a priority write carries exactly a workspace, a note id, the expected revision and one priority or null', () => {
  assert.deepEqual(notePriorityWriteRequest(write), write);
  assert.deepEqual(notePriorityWriteRequest({ ...write, priority: null }), { ...write, priority: null });
  for (const priority of ['p0', 'p1', 'p2', 'p3']) assert.deepEqual(notePriorityWriteRequest({ ...write, priority }).priority, priority);
  assert.deepEqual(notePriorityWriteRequest({ ...write, priority: 'p1', id: 'note-7', workspace: 'a.b_c-d', expect_revision: 0 }),
    { workspace: 'a.b_c-d', id: 'note-7', expect_revision: 0, priority: 'p1' });
});

test('unknown fields, another field of the note, another priority and a malformed id or revision are refused', () => {
  for (const invalid of [
    null, [], 'x', {}, { ...write, priority: 'p4' }, { ...write, priority: 'P0' }, { ...write, priority: 1 }, { ...write, priority: '' },
    { ...write, id: 'note-' }, { ...write, id: 'note-x' }, { ...write, id: 'note-1 ' }, { ...write, id: 'note-1234567890' },
    { ...write, expect_revision: -1 }, { ...write, expect_revision: 1.5 }, { ...write, expect_revision: '3' }, { ...write, expect_revision: 2 ** 53 },
    { ...write, workspace: '../other' }, { ...write, workspace: '' },
    // A general note edit never passes: no other field, no body, no links.
    { ...write, fields: { priority: 'p1' } }, { ...write, body: 'text' }, { ...write, status: 'done' }, { ...write, extra: null },
  ]) assert.throws(() => notePriorityWriteRequest(invalid), TypeError, JSON.stringify(invalid));
  const { priority: _omit, ...partial } = write;
  assert.throws(() => notePriorityWriteRequest(partial), TypeError);
});

test('the applied result names the note and its new priority, or null after a clear', () => {
  assert.deepEqual(notePriorityApplied({ workspace: 'canary', id: 'note-12', priority: null }), { workspace: 'canary', id: 'note-12', priority: null });
  assert.throws(() => notePriorityApplied({ workspace: 'canary', id: 'note-12', priority: 'p9' }), TypeError);
  assert.throws(() => notePriorityApplied({ workspace: 'canary', id: '12', priority: 'p1' }), TypeError);
});
