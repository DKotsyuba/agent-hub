/** Agent Memory document read contracts shared by the server and web client. */
import { dependencyWarnings } from './memory-dependency-warnings.ts';
import { array, count, matching, object, oneOf, optional, text } from './schema.ts';

export const documentKinds = ['plan', 'research', 'analysis', 'review', 'spec'] as const;
export const documentStatuses = ['draft', 'current', 'superseded'] as const;
export const documentId = matching(/^note-[1-9][0-9]{0,18}$/, 'document ID');

/** Metadata shared by document list rows and current revision reads. */
const metadata = {
  id: documentId, title: text, kind: oneOf(...documentKinds), status: oneOf(...documentStatuses),
  summary: text, labels: array(text), revision: count, updated_at: count, dependency_warnings: dependencyWarnings,
};

/** One filtered page, with the resident's continuation preserved. */
export const memoryDocuments = object({
  items: array(object(metadata)), total: count, cursor: optional(text),
});

/** Text and navigation metadata for the current document revision. */
export const memoryDocument = object({
  ...metadata, markdown: text,
  outline: array(object({ level: count, title: text, slug: text, line: count })),
  backlinks: array(object({ id: documentId, category: text, title: text })),
  revisions: array(object({ revision: count, at: count, title: text })),
});

/** Readable fields from one stored revision. */
export const memoryDocumentRevision = object({
  id: documentId, revision: count, markdown: text, title: text, dependency_warnings: dependencyWarnings,
});
