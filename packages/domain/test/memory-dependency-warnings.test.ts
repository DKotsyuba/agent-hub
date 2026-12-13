/** Dependency warnings are additive and retain the issue trace across Memory read contracts. */
import assert from 'node:assert/strict';
import test from 'node:test';
import { memoryDocument, memoryDocumentRevision, memoryDocuments, noteItem } from '../src/index.ts';

test('notes, document list rows, current documents and archived revisions decode dependency warnings', () => {
  const warning = { issue: 12, possible: true, reason: 'Version may be affected', target: 'dataset:v7', trace: [
    { source: 'note-201@2', kind: 'source', target: 'note-31@1' },
    { source: 'note-31@1', kind: 'source', target: 'dataset:v7' },
  ] };
  const doc = { id: 'note-201', title: 'Run report', kind: 'research', status: 'current', summary: '', labels: [], revision: 2, updated_at: 1 };
  const note = { id: 'note-31', title: 'Run', category: 'experiment', state: 'unverified', updated: '', author: '', labels: [], status: null, stale: null, detail: null };
  const fields = { dependency_warnings: [warning] };
  assert.deepEqual(noteItem({ ...note, ...fields }).dependency_warnings, [warning]);
  assert.deepEqual(memoryDocuments({ items: [{ ...doc, ...fields }], total: 1 }).items[0].dependency_warnings, [warning]);
  assert.deepEqual(memoryDocument({ ...doc, ...fields, markdown: '', outline: [], backlinks: [], revisions: [] }).dependency_warnings, [warning]);
  assert.deepEqual(memoryDocumentRevision({ id: doc.id, title: doc.title, revision: 1, markdown: '', ...fields }).dependency_warnings, [warning]);

  assert.deepEqual(memoryDocuments({ items: [doc], total: 1 }).items[0], doc);
  assert.throws(() => noteItem({ ...note, dependency_warnings: [{ ...warning, possible: 'true' }] }), TypeError);
});
