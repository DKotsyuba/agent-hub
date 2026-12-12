/** Synthetic document data for the Hub's explicit fixture mode. */
import type { ApiRequest, Observation } from '../../domain/src/index.ts';
import type { FixtureScenario } from './catalog.ts';

type Query = Extract<NonNullable<ApiRequest>, { route: 'memoryDocuments' | 'memoryDocument' | 'memoryDocumentRevision' }>;

/** Project documents using the same filters and cursor as a real resident. */
export function fixtureMemoryDocuments(query: Query, scenario: FixtureScenario, now: number) {
  const outcome: Observation['outcome'] = query.workspace === 'canary-old' ? 'incompatible'
    : query.workspace !== 'canary-main' || scenario === 'empty' ? 'missing' : 'ok';
  const observations: Observation[] = [{ source: 'memory', outcome, producerAtMs: null, observedAtMs: now }];
  const docs = outcome === 'ok' ? [
    { id: 'note-201', title: 'Release checklist', kind: 'plan' as const, status: 'current' as const, summary: 'Service checks before release.',
      labels: ['release'], revision: 2, updated_at: now, markdown: '## Checks\n\n- Verify the artifact.\n- Review the [rollback guide](mem:note-202#rollback).',
      outline: [{ title: 'Checks', slug: 'checks', level: 2, line: 1 }] },
    { id: 'note-202', title: 'Rollback guide', kind: 'spec' as const, status: 'draft' as const, summary: 'How to return to the last release.',
      labels: ['release'], revision: 1, updated_at: now, markdown: '## Rollback\n\nRestore from the verified backup.',
      outline: [{ title: 'Rollback', slug: 'rollback', level: 2, line: 1 }] },
  ] : [];
  if (query.route === 'memoryDocuments') {
    const filtered = docs.filter(doc => (!query.kind || query.kind === doc.kind)
      && (!query.status || query.status === doc.status) && (!query.label || doc.labels.includes(query.label)));
    const offset = Number(query.after?.slice(1)) || 0;
    const next = offset + query.limit;
    return { data: outcome === 'incompatible' ? null : { items: filtered.slice(offset, next), total: filtered.length,
      ...(next < filtered.length ? { cursor: 'o' + next } : {}) }, observations };
  }
  const doc = docs.find(item => item.id === query.id);
  if (query.route === 'memoryDocumentRevision') {
    return { data: doc && query.revision <= doc.revision ? { ...doc, revision: query.revision, markdown: 'Archived checklist.' } : null, observations };
  }
  return { data: doc ? { ...doc,
    backlinks: doc.id === 'note-202' ? [{ id: 'note-201', category: 'document', title: 'Release checklist' }] : [],
    revisions: Array.from({ length: doc.revision }, (_, index) => ({ revision: doc.revision - index, at: now - index * 1000, title: doc.title })),
  } : null, observations };
}
