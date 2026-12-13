/** Duplicates check client: the read with older-Hub normalization and the single guarded start request, with synthetic data only. */
import assert from 'node:assert/strict';
import test from 'node:test';
import { fixtureMemoryDuplicates } from '../fixtures/memory-duplicates.ts';
import { HubHttpError } from '../src/index.ts';
import { DUPLICATE_CHECK_START_HEADER, DUPLICATE_CHECK_START_HEADER_VALUE, DUPLICATE_CHECK_START_PATH } from '../../domain/src/index.ts';
import { createDuplicatesClient, decodeDuplicateCheckRead, normalizeDuplicateCheck } from '../src/duplicates.ts';

const now = 1_800_000_000_000;
const base = 'http://hub.test';
const read = () => fixtureMemoryDuplicates({ route: 'memoryDuplicateCheck', workspace: 'canary-main', label: null, after: null }, 'populated', now);
/** The fixture's check read as JSON, with the given fields replaced or (when `undefined`) removed. */
const envelope = (over: Record<string, unknown> = {}) => {
  const fixture = read();
  const data: Record<string, unknown> = { ...fixture.data, ...over };
  for (const [key, value] of Object.entries(over)) if (value === undefined) delete data[key];
  return { data, observations: fixture.observations };
};
const started = (corpus: 'code' | 'docs' | 'all' = 'code', status = 'starting') => ({ workspace: 'canary-main', corpus, check: { ...(read().data as { check: object }).check, corpus, status, finishedAtMs: null } });

test('the check read keeps canStart and lastCompleted, and a Hub that omits them reads as read-only', () => {
  const fromGateway = decodeDuplicateCheckRead(envelope());
  assert.equal(fromGateway.data?.canStart, true);
  assert.equal(fromGateway.data?.lastCompleted?.status, 'done');
  assert.equal(decodeDuplicateCheckRead(envelope({ canStart: false, lastCompleted: null })).data?.lastCompleted, null);
  const older = decodeDuplicateCheckRead(envelope({ canStart: undefined, lastCompleted: undefined }));
  assert.equal(older.data?.canStart, false);
  assert.equal(older.data?.lastCompleted, null);
  assert.equal(older.data?.check?.status, 'done', 'the shared fields are untouched');
  assert.equal(decodeDuplicateCheckRead(envelope({ canStart: undefined })).data?.lastCompleted?.status, 'done', 'each field is normalized on its own');
  assert.equal(decodeDuplicateCheckRead({ data: null, observations: [] }).data, null);
});

test('explicit malformed canStart or lastCompleted is rejected, never defaulted', () => {
  for (const over of [{ canStart: 'yes' }, { canStart: null }, { canStart: 1 }, { lastCompleted: 'done' }, { lastCompleted: { corpus: 'code', status: 'paused' } }, { lastCompleted: [] }]) {
    assert.throws(() => decodeDuplicateCheckRead(envelope(over)), TypeError, JSON.stringify(over));
  }
  assert.deepEqual(normalizeDuplicateCheck('x'), 'x');
  assert.deepEqual(normalizeDuplicateCheck({ data: [], observations: [] }), { data: [], observations: [] });
});

test('the read goes to the check route and maps transport failures to network_unavailable', async () => {
  const seen: URL[] = [];
  const client = createDuplicatesClient({ baseUrl: base, fetch: async input => { seen.push(new URL(String(input))); return Response.json(envelope({ canStart: undefined })); } });
  const result = await client.check({ workspace: 'canary-main' });
  assert.equal(result.data?.canStart, false);
  assert.equal(seen[0].pathname, '/api/v1/memory/duplicates/check');
  assert.equal(seen[0].searchParams.get('workspace'), 'canary-main');
  const down = createDuplicatesClient({ baseUrl: base, fetch: async () => { throw new TypeError('offline'); } });
  await assert.rejects(down.check({ workspace: 'canary-main' }), (error: unknown) => error instanceof HubHttpError && error.code === 'network_unavailable');
  const refused = createDuplicatesClient({ baseUrl: base, fetch: async () => Response.json({ error: { code: 'forbidden', message: 'no', retryable: false, requestId: 'r1' } }, { status: 403 }) });
  await assert.rejects(refused.check({ workspace: 'canary-main' }), (error: unknown) => error instanceof HubHttpError && error.code === 'forbidden' && error.status === 403);
});

test('start sends one same-origin POST with the proof header and returns the accepted 202 check', async () => {
  const calls: { url: URL; init: RequestInit }[] = [];
  const client = createDuplicatesClient({ baseUrl: base, fetch: async (input, init) => { calls.push({ url: new URL(String(input)), init: init! }); return Response.json(started('docs'), { status: 202 }); } });
  const accepted = await client.start('canary-main', 'docs');
  assert.deepEqual([accepted.workspace, accepted.corpus, accepted.check.status, accepted.check.corpus], ['canary-main', 'docs', 'starting', 'docs']);
  assert.equal(calls.length, 1);
  assert.equal(calls[0].url.pathname, DUPLICATE_CHECK_START_PATH);
  assert.equal(DUPLICATE_CHECK_START_PATH, '/api/v1/memory/duplicates/check/start');
  assert.equal(calls[0].init.method, 'POST');
  assert.equal(calls[0].init.credentials, 'same-origin');
  assert.equal(calls[0].init.redirect, 'error');
  assert.equal((calls[0].init.headers as Record<string, string>)[DUPLICATE_CHECK_START_HEADER], DUPLICATE_CHECK_START_HEADER_VALUE);
  assert.equal(DUPLICATE_CHECK_START_HEADER, 'X-Agent-Hub-Duplicates');
  assert.deepEqual(JSON.parse(String(calls[0].init.body)), { workspace: 'canary-main', corpus: 'docs' });
});

test('combined support is optional on reads and a combined start uses one POST', async () => {
  const metadata = { supportsCombined: true, completedByCorpus: { code: null, docs: null } };
  const empty = decodeDuplicateCheckRead(envelope({ ...metadata, check: null, lastCompleted: null, total: 0, results: [] }));
  assert.equal(empty.data?.supportsCombined, true);
  assert.deepEqual(empty.data?.completedByCorpus, metadata.completedByCorpus);
  assert.equal(decodeDuplicateCheckRead(envelope({ supportsCombined: undefined })).data?.supportsCombined, undefined);
  assert.throws(() => decodeDuplicateCheckRead(envelope({ ...metadata, completedByCorpus: { code: null } })), TypeError);
  const bodies: unknown[] = [];
  const client = createDuplicatesClient({ baseUrl: base, fetch: async (_input, init) => {
    bodies.push(JSON.parse(String(init?.body)));
    return Response.json(started('all'), { status: 202 });
  } });
  assert.equal((await client.start('canary-main', 'all')).check.corpus, 'all');
  assert.deepEqual(bodies, [{ workspace: 'canary-main', corpus: 'all' }]);
});

test('an accepted reply that does not decode is an unknown outcome for the caller, not a refusal', async () => {
  for (const body of [null, {}, { status: 'starting' }, { workspace: 'canary-main', corpus: 'code', check: null }]) {
    const client = createDuplicatesClient({ baseUrl: base, fetch: async () => new Response(body === null ? null : JSON.stringify(body), { status: 202 }) });
    await assert.rejects(client.start('canary-main', 'code'), (error: unknown) => !(error instanceof HubHttpError), JSON.stringify(body));
  }
});

test('every gateway refusal keeps its machine code and status; a lost transport is left to the caller', async () => {
  const codes = { check_busy: 409, check_disabled: 403, check_unavailable: 503, check_no_candidates: 422, check_not_startable: 403, outcome_unknown: 502 } as const;
  for (const [code, status] of Object.entries(codes)) {
    const client = createDuplicatesClient({ baseUrl: base, fetch: async () => Response.json({ error: { code, message: 'x', retryable: false, requestId: 'r1' } }, { status }) });
    await assert.rejects(client.start('canary-main', 'code'), (error: unknown) => error instanceof HubHttpError && error.code === code && error.status === status, code);
  }
  const odd = createDuplicatesClient({ baseUrl: base, fetch: async () => new Response('nope', { status: 500 }) });
  await assert.rejects(odd.start('canary-main', 'code'), (error: unknown) => error instanceof HubHttpError && error.code === 'http_error');
  const down = createDuplicatesClient({ baseUrl: base, fetch: async () => { throw new TypeError('offline'); } });
  await assert.rejects(down.start('canary-main', 'code'), (error: unknown) => error instanceof TypeError);
});

test('the fixture transport serves canStart and lastCompleted itself and a synthetic start that changes nothing', async () => {
  const { createFixtureFetch } = await import('../fixtures/index.ts');
  const fetcher = createFixtureFetch('populated');
  const client = createDuplicatesClient({ baseUrl: base, fetch: fetcher });
  const result = await client.check({ workspace: 'canary-main' });
  assert.equal(result.data?.canStart, true);
  assert.equal(result.data?.lastCompleted?.status, 'done');
  assert.equal((await client.check({ workspace: 'canary-lab' })).data?.canStart, false);
  const accepted = await client.start('canary-main', 'docs');
  assert.deepEqual([accepted.corpus, accepted.check.status, accepted.check.corpus], ['docs', 'starting', 'docs']);
  assert.equal((await client.check({ workspace: 'canary-main' })).data?.check?.status, 'done', 'the synthetic start did not create a check');
  assert.equal((await fetcher(base + '/api/v1/memory/duplicates/check/start', { method: 'POST' })).status, 403, 'the proof header is required');
  const bad = await fetcher(base + '/api/v1/memory/duplicates/check/start', { method: 'POST', headers: { [DUPLICATE_CHECK_START_HEADER]: DUPLICATE_CHECK_START_HEADER_VALUE }, body: '{"workspace":"canary-main"}' });
  assert.equal(bad.status, 400);
});
