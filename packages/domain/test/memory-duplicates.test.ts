/** Agent Memory duplicates contract: route queries and the response decoders. */
import assert from 'node:assert/strict';
import test from 'node:test';
import { API_RESPONSES, DUPLICATE_CHECK_START_ERROR_STATUS, DUPLICATE_CHECK_START_PATH, DUPLICATE_HISTORY, duplicateCheckStartRequest, duplicateCheckStarted, parseApiRequest } from '../src/index.ts';

/** Parses a duplicates route. */
function query(path: string) {
  const request = parseApiRequest(new URL('http://hub.test/api/v1' + path));
  if (!request || !request.route.startsWith('memoryDuplicate')) throw new Error('not a duplicates request');
  return request;
}

const cursor = '2048:9f3a6c1e5b7d2a40';

test('the summary needs a workspace and bounds its history', () => {
  assert.deepEqual(query('/memory/duplicates?workspace=canary-main'), { route: 'memoryDuplicates', workspace: 'canary-main', history: DUPLICATE_HISTORY.default });
  assert.equal((query('/memory/duplicates?workspace=w&history=100') as { history: number }).history, 100);
  for (const bad of ['/memory/duplicates', '/memory/duplicates?workspace=w&history=0', '/memory/duplicates?workspace=w&history=101', '/memory/duplicates?workspace=../w',
    '/memory/duplicates?workspace=w&history=1&history=2', '/memory/duplicates?workspace=w&extra=1']) assert.throws(() => query(bad), TypeError, bad);
});

test('groups default to the exact mode and take a mode, a scope and an opaque continuation', () => {
  assert.deepEqual(query('/memory/duplicates/groups?workspace=w'), { route: 'memoryDuplicateGroups', workspace: 'w', mode: 'exact', crossOnly: false, after: null });
  assert.deepEqual(query(`/memory/duplicates/groups?workspace=w&mode=near&cross=true&after=${cursor}`),
    { route: 'memoryDuplicateGroups', workspace: 'w', mode: 'near', crossOnly: true, after: cursor });
  for (const bad of ['/memory/duplicates/groups', '/memory/duplicates/groups?workspace=w&mode=fuzzy', '/memory/duplicates/groups?workspace=w&cross=1',
    '/memory/duplicates/groups?workspace=w&after=o20', '/memory/duplicates/groups?workspace=w&after=12:xyz', '/memory/duplicates/groups?workspace=w&limit=5']) {
    assert.throws(() => query(bad), TypeError, bad);
  }
});

test('candidates and the check accept only the declared corpus, label and continuation', () => {
  assert.deepEqual(query('/memory/duplicates/candidates?workspace=w'), { route: 'memoryDuplicateCandidates', workspace: 'w', corpus: 'code', after: null });
  assert.equal((query(`/memory/duplicates/candidates?workspace=w&corpus=docs&after=${cursor}`) as { corpus: string }).corpus, 'docs');
  assert.deepEqual(query('/memory/duplicates/check?workspace=w&label=near_copy'), { route: 'memoryDuplicateCheck', workspace: 'w', label: 'near_copy', after: null });
  for (const bad of ['/memory/duplicates/candidates?workspace=w&corpus=notes', '/memory/duplicates/candidates?workspace=w&corpus=all', '/memory/duplicates/candidates?workspace=w&limit=600', '/memory/duplicates/check?workspace=w&label=other',
    '/memory/duplicates/check']) assert.throws(() => query(bad), TypeError, bad);
});

test('starting a check is no read route; its POST body is exactly workspace and corpus', () => {
  assert.equal(parseApiRequest(new URL('http://hub.test/api/v1/memory/duplicates/start?workspace=w')), null);
  assert.equal(parseApiRequest(new URL('http://hub.test' + DUPLICATE_CHECK_START_PATH)), null);
  assert.equal(DUPLICATE_CHECK_START_PATH, '/api/v1/memory/duplicates/check/start');
  assert.deepEqual(duplicateCheckStartRequest({ workspace: 'canary-main', corpus: 'docs' }), { workspace: 'canary-main', corpus: 'docs' });
  assert.deepEqual(duplicateCheckStartRequest({ workspace: 'w', corpus: 'all' }), { workspace: 'w', corpus: 'all' });
  for (const bad of [null, [], 'x', {}, { workspace: 'w' }, { corpus: 'code' }, { workspace: 'w', corpus: 'notes' }, { workspace: '../w', corpus: 'code' },
    { workspace: 'w', corpus: 'code', limit: 600 }, { workspace: 'w', corpus: 'code', can_start: true }]) {
    assert.throws(() => duplicateCheckStartRequest(bad), TypeError, JSON.stringify(bad));
  }
  assert.deepEqual(DUPLICATE_CHECK_START_ERROR_STATUS, { check_busy: 409, check_disabled: 403, check_unavailable: 503, check_no_candidates: 422, check_not_startable: 403, outcome_unknown: 502 });
});

const counts = { exact: 1, renamed: 2, near: 3 };
const side = { reference: 'a@origin/main:src/a.rs:1-9', repo: 'a', path: 'src/a.rs', name: 'run', lines: 9 };

test('the decoders accept an empty workspace, additive fields and reject a malformed list', () => {
  const empty = API_RESPONSES.memoryDuplicates({ data: { workspace: 'w', support: 'ok', summary: null, history: [], future: 1 }, observations: [] });
  assert.equal(empty.data?.summary, null);
  const filled = API_RESPONSES.memoryDuplicates({ data: { workspace: 'w', support: 'ok', history: [{ computedAtMs: 1, ...counts, crossRepo: counts }], summary: {
    computedAtMs: 2, checkedAtMs: 3, seconds: 1.5, files: 10, minLines: 6, nearMinLines: 8, similarity: 85, total: counts, crossRepo: counts, repos: [{ name: 'a', ...counts }] } }, observations: [] });
  assert.equal(filled.data?.summary?.total.near, 3);
  assert.throws(() => API_RESPONSES.memoryDuplicates({ data: { workspace: 'w', support: 'ok', summary: null, history: [{ computedAtMs: 1 }] }, observations: [] }), TypeError);
  assert.throws(() => API_RESPONSES.memoryDuplicates({ data: { workspace: 'w', support: 'maybe', summary: null, history: [] }, observations: [] }), TypeError);
  assert.equal(API_RESPONSES.memoryDuplicateGroups({ data: null, observations: [] }).data, null);
});

test('pairs, groups and the check decode with their optional ends', () => {
  const note = { reference: 'note-90', repo: null, path: null, name: 'Settlement rules', lines: 12 };
  const pairs = API_RESPONSES.memoryDuplicateCandidates({ data: { workspace: 'w', support: 'ok', corpus: 'docs', model: null, threshold: 0.85, topK: 5, units: 10, found: 1,
    pairs: [{ rank: 1, similarity: 0.9, crossRepo: false, a: side, b: note }], next: cursor }, observations: [] });
  assert.equal(pairs.data?.pairs[0].b.repo, null);
  const group = API_RESPONSES.memoryDuplicateGroups({ data: { workspace: 'w', support: 'ok', mode: 'near', crossOnly: false, minLines: 8, files: null,
    groups: [{ copies: [{ reference: side.reference, repo: 'a', lines: 9 }], copiesTotal: 4, total: 36, crossRepo: false, similarity: 91.2, differing: 2 }], next: null }, observations: [] });
  assert.equal(group.data?.groups[0].copiesTotal, 4);
  const running = { corpus: 'code', status: 'running', startedAtMs: 1, finishedAtMs: null, models: ['m'], pairs: 2, batches: 1, labelled: 1, counts: [{ label: 'near_copy', count: 1 }], precision: 1, agents: [], refusals: [], error: null };
  const done = { ...running, status: 'done', finishedAtMs: 2 };
  const check = API_RESPONSES.memoryDuplicateCheck({ data: { workspace: 'w', support: 'ok', total: 1, next: null, check: running, lastCompleted: done, canStart: false,
    results: [{ rank: 1, similarity: 0.9, crossRepo: true, a: side, b: side, label: 'near_copy', confidence: 3, reason: 'same' }] }, observations: [] });
  assert.equal(check.data?.check?.status, 'running');
  assert.deepEqual([check.data?.lastCompleted?.status, check.data?.canStart], ['done', false]);
  assert.throws(() => API_RESPONSES.memoryDuplicateCheck({ data: { workspace: 'w', support: 'ok', total: 0, next: null, check: { corpus: 'code', status: 'paused' }, lastCompleted: null, canStart: false, results: [] }, observations: [] }), TypeError);
  assert.throws(() => API_RESPONSES.memoryDuplicateCheck({ data: { workspace: 'w', support: 'ok', total: 0, next: null, check: null, results: [] }, observations: [] }), TypeError,
    'a check page always states whether a start is possible');
  assert.equal(duplicateCheckStarted({ workspace: 'w', corpus: 'code', check: { ...running, status: 'starting' } }).check.status, 'starting');
  assert.throws(() => duplicateCheckStarted({ workspace: 'w', corpus: 'code', check: null }), TypeError);
});
