/**
 * Agent Memory duplicate reads and the manual check start: wire projection, cursors, older residents, refusals, the start guard
 * and its refusal mapping, against a fake resident socket. No test starts a real check: the fake only records the request.
 */
import assert from 'node:assert/strict';
import test from 'node:test';
import { chmod, chown, mkdtemp, rm } from 'node:fs/promises';
import { request as httpRequest } from 'node:http';
import { createServer as tcpServer, type AddressInfo } from 'node:net';
import { join } from 'node:path';
import { API_RESPONSES, duplicateCheckStarted } from '@agent-hub/domain';
import { createHttp, type Transport } from '../src/http.ts';
import { listen } from '../src/main.ts';
import { createMemoryService } from '../src/memory.ts';
import type { NativeResponse, ObservationClient } from '../src/observer.ts';
import { notesResident, serveResident } from './notes-resident.ts';

/** A read-only observer that memory routes must never touch. */
const observer: ObservationClient = {
  async read(resource): Promise<NativeResponse> { throw new Error('observer must not be used: ' + resource); },
  async close() {},
};

/** Calls a memory route through the real HTTP handler. */
async function route(service: ReturnType<typeof createMemoryService>, path: string, init: RequestInit = {}) {
  const http = createHttp(observer, { localHost: '127.0.0.1:4173', release: '0.0.0', webRoot: '/nonexistent', memory: service });
  const response = await http.fetch(new Request('http://127.0.0.1:4173' + path, { ...init, headers: { host: '127.0.0.1:4173', ...(init.headers as object) } }));
  await http.close();
  return { status: response.status, body: await response.json() as any };
}

const counts = (exact: number, renamed: number, near: number) => ({ exact, renamed, near });
const side = (name: string, repo: string | null = 'canary-api') => ({ reference: repo ? `${repo}@origin/main:src/${name}.rs:1-20` : name, ...(repo ? { repo, path: `src/${name}.rs` } : {}), name, lines: 20 });
const KEY = '9f3a6c1e5b7d2a40';

/** The resident's duplicate methods in their wire shapes (agent-memory after 0.8.18); `mode` and cursors are echoed so a test can assert them. */
function duplicateResident(options: { empty?: boolean } = {}) {
  const status = notesResident({ notes: [] });
  return (request: Record<string, any>): unknown => {
    const page = (text: string, data: unknown, cursor: string | null = null) => ({ version: 1, result: { text, cursor, data } });
    switch (request.method) {
      case 'duplicate_summary':
        return options.empty ? page('No duplicate summary yet.\n', { workspace: 'canary-main', summary: null, history: [] }) : page('Duplicates of workspace canary-main\n', {
          workspace: 'canary-main',
          summary: { total: counts(74, 312, 286), cross_repo: counts(9, 41, 17), repos: { 'canary-web': counts(28, 150, 109), 'canary-api': counts(52, 221, 198) }, files: 3912,
            min_lines: 6, near_min_lines: 8, similarity: 85, computed_at: 1_800_000_000, checked_at: 1_800_000_420, seconds: 1.84 },
          history: [{ computed_at: 1_800_000_000, ...counts(74, 312, 286), cross_repo: counts(9, 41, 17) }, { computed_at: 1_799_913_600, ...counts(80, 300, 290), cross_repo: counts(9, 40, 17) }, { computed_at: 'bad' }],
        });
      case 'duplicates': return page('groups\n', {
        groups: [
          { copies: Array.from({ length: 10 }, (_, index) => ({ reference: `canary-api@origin/main:src/h${index}.rs:3-20`, repo: 'canary-api', lines: 18 })), total: 180, cross_repo: false, similarity: 0.912, differing: 6 },
          { copies: [], total: 0, cross_repo: false },
        ],
        cross_repo: 0, min_lines: 8, mode: request.arguments.mode, cross_only: request.arguments.cross_repo, files: 3912, boilerplate: 0, more: true,
      }, request.cursor ? null : `4096:${KEY}`);
      case 'duplicate_candidates': return page('pairs\n', {
        workspace: 'canary-main', corpus: request.arguments.corpus, model: 'text-embedding-canary-1', threshold: 0.85, top_k: 5, units: 6599, found: 142, total: 2, offset: 0, more: false,
        pairs: [{ rank: 1, similarity: 0.957, cross_repo: false, a: side('settle'), b: side('Settlement rules', null) }, { rank: 2, similarity: 'x', a: side('a'), b: side('b') }],
      });
      case 'duplicate_check': return page('check\n', {
        workspace: 'canary-main', total: 1, offset: 0, more: false,
        check: { id: 3, corpus: 'code', status: 'done', started_at: 1_799_000_000, finished_at: 1_799_000_900, models: ['opencode-go/deepseek-v4.1-flash:max'], pairs: 142, batches: 2, labelled: 142,
          counts: { same_logic_rewrite: 21, near_copy: 24, template_fork: 38, wrapper_or_stub: 17, same_topic_only: 42 }, precision: 0.317,
          agents: [{ agent_id: 'ag-1', batch: 1, pairs: 75, model: 'opencode-go/deepseek-v4.1-flash:max', status: 'done', error: null }], refusals: ['glm/glm-5.4:low: quota_exhausted'], error: null },
        results: [{ rank: 1, similarity: 0.957, cross_repo: false, a: side('settle'), b: side('refund'), label: request.arguments.label ?? 'near_copy', confidence: 3, reason: 'same steps' }],
      });
      default: return status(request);
    }
  };
}

test('the four duplicate routes project the resident pages and send only read methods', async () => {
  const fake = await serveResident(duplicateResident());
  try {
    const service = createMemoryService(async () => ({ socket: fake.path, uid: null, workspaces: ['canary-main'] }));
    const summary = API_RESPONSES.memoryDuplicates((await route(service, '/api/v1/memory/duplicates?workspace=canary-main&history=5')).body);
    assert.equal(summary.observations[0].outcome, 'ok');
    assert.deepEqual(summary.data?.summary?.total, counts(74, 312, 286));
    assert.equal(summary.data?.summary?.computedAtMs, 1_800_000_000_000);
    assert.equal(summary.data?.summary?.checkedAtMs, 1_800_000_420_000);
    assert.deepEqual(summary.data?.summary?.repos.map(repo => repo.name), ['canary-api', 'canary-web']);
    assert.equal(summary.data?.history.length, 2, 'an unreadable trend entry is dropped, not zeroed');
    assert.equal(summary.data?.history[1].exact, 80);

    const groups = API_RESPONSES.memoryDuplicateGroups((await route(service, `/api/v1/memory/duplicates/groups?workspace=canary-main&mode=near&cross=true`)).body);
    assert.equal(groups.data?.mode, 'near');
    assert.equal(groups.data?.crossOnly, true);
    assert.equal(groups.data?.groups.length, 1, 'a group without copies is dropped');
    assert.equal(groups.data?.groups[0].copies.length, 8);
    assert.equal(groups.data?.groups[0].copiesTotal, 10);
    assert.equal(groups.data?.groups[0].similarity, 91.2);
    assert.equal(groups.data?.next, `4096:${KEY}`);
    const next = API_RESPONSES.memoryDuplicateGroups((await route(service, `/api/v1/memory/duplicates/groups?workspace=canary-main&after=4096:${KEY}`)).body);
    assert.equal(next.data?.next, null);

    const candidates = API_RESPONSES.memoryDuplicateCandidates((await route(service, '/api/v1/memory/duplicates/candidates?workspace=canary-main&corpus=docs')).body);
    assert.equal(candidates.data?.corpus, 'docs');
    assert.equal(candidates.data?.pairs.length, 1, 'a pair without a cosine is dropped');
    assert.deepEqual([candidates.data?.pairs[0].b.repo, candidates.data?.pairs[0].b.path], [null, null]);
    assert.equal(candidates.data?.found, 142);

    const check = API_RESPONSES.memoryDuplicateCheck((await route(service, '/api/v1/memory/duplicates/check?workspace=canary-main&label=template_fork')).body);
    assert.equal(check.data?.check?.status, 'done');
    assert.equal(check.data?.check?.startedAtMs, 1_799_000_000_000);
    assert.deepEqual(check.data?.check?.counts.map(item => item.label), ['same_logic_rewrite', 'near_copy', 'template_fork', 'wrapper_or_stub', 'same_topic_only']);
    assert.equal(check.data?.results[0].label, 'template_fork');
    assert.deepEqual([check.data?.canStart, check.data?.lastCompleted], [false, null], 'a resident without can_start stays read-only');

    const sent = fake.requests.map(request => [request.method, request.arguments, request.cursor]);
    assert.deepEqual(sent, [
      ['duplicate_summary', { history: 5 }, undefined],
      ['duplicates', { mode: 'near', cross_repo: true }, undefined],
      ['duplicates', { mode: 'exact', cross_repo: false }, `4096:${KEY}`],
      ['duplicate_candidates', { corpus: 'docs', limit: 300 }, undefined],
      ['duplicate_check', { label: 'template_fork' }, undefined],
    ]);
    assert.ok(fake.requests.every(request => request.version === 1 && request.selection.workspace === 'canary-main'));
    assert.ok(!fake.requests.some(request => String(request.method).includes('check_start')), 'Hub never starts a check');
  } finally { await fake.close(); }
});

test('reads never start a check, and only the exact start path accepts a POST', async () => {
  const fake = await serveResident(duplicateResident());
  try {
    const service = createMemoryService(async () => ({ socket: fake.path, uid: null, workspaces: ['canary-main'] }));
    for (const [method, path] of [['POST', '/api/v1/memory/duplicates/check'], ['POST', '/api/v1/memory/duplicates/start'], ['PUT', '/api/v1/memory/duplicates/check']]) {
      const { status } = await route(service, path + '?workspace=canary-main', { method, headers: { origin: 'http://127.0.0.1:4173', 'content-type': 'application/json', 'x-agent-hub-duplicates': '1' }, body: '{}' });
      assert.ok(status === 404 || status === 405, method + ' ' + path + ' → ' + status);
    }
    assert.deepEqual(fake.requests, []);
  } finally { await fake.close(); }
});

test('before the first computation the summary is null and reads as missing, not as zero', async () => {
  const fake = await serveResident(duplicateResident({ empty: true }));
  try {
    const service = createMemoryService(async () => ({ socket: fake.path, uid: null, workspaces: ['canary-main'] }));
    const { body } = await route(service, '/api/v1/memory/duplicates?workspace=canary-main');
    assert.deepEqual([body.data.summary, body.data.history, body.observations[0].outcome], [null, [], 'missing']);
  } finally { await fake.close(); }
});

test('a resident without the duplicate methods yields unsupported pages instead of an error', async () => {
  const fake = await serveResident(request => String(request.method).startsWith('duplicate') ? 'close' : notesResident({ notes: [] })(request));
  try {
    const service = createMemoryService(async () => ({ socket: fake.path, uid: null, workspaces: ['canary-main'] }));
    for (const path of ['', '/groups', '/candidates', '/check']) {
      const { status, body } = await route(service, '/api/v1/memory/duplicates' + path + '?workspace=canary-main');
      assert.equal(status, 200, path);
      assert.equal(body.data.support, 'unsupported', path);
      assert.equal(body.observations[0].outcome, 'incompatible', path);
    }
    // A resident that is down entirely is a source failure, not an older resident.
    const down = createMemoryService(async () => ({ socket: '/nonexistent/memory.sock', uid: null, workspaces: [] }));
    const { body } = await route(down, '/api/v1/memory/duplicates?workspace=canary-main');
    assert.deepEqual([body.data, body.observations[0].outcome], [null, 'unavailable']);
  } finally { await fake.close(); }
});

test('a refusal keeps its safe code and an unreadable summary is invalid', async () => {
  const refusing = await serveResident(() => ({ version: 1, error: 'index_building' }));
  try {
    const { body } = await route(createMemoryService(async () => ({ socket: refusing.path, uid: null, workspaces: [] })), '/api/v1/memory/duplicates/candidates?workspace=w');
    assert.equal(body.data, null);
    assert.deepEqual([body.observations[0].outcome, body.observations[0].issue.code], ['unavailable', 'index_building']);
  } finally { await refusing.close(); }
  const broken = await serveResident(() => ({ version: 1, result: { text: 'x', cursor: null, data: { summary: { total: counts(1, 2, 3) }, history: [] } } }));
  try {
    const { body } = await route(createMemoryService(async () => ({ socket: broken.path, uid: null, workspaces: [] })), '/api/v1/memory/duplicates?workspace=w');
    assert.equal(body.data, null);
    assert.equal(body.observations[0].outcome, 'invalid');
  } finally { await broken.close(); }
});

test('producer text is cleaned before it leaves the server', async () => {
  const fake = await serveResident(request => request.method === 'duplicate_check' ? { version: 1, result: { text: '', cursor: null, data: {
    total: 1, check: { corpus: 'code', status: 'failed', pairs: 1, batches: 1, labelled: 0, counts: {}, precision: null, models: [], agents: [], refusals: [], error: 'boom\u0007 https://user:secret@host.test/x' },
    results: [{ rank: 1, similarity: 0.9, cross_repo: false, a: side('a'), b: side('b'), label: 'near_copy', confidence: 9, reason: 'line\u0000break' }] } } } : { version: 1, error: 'request_unavailable' });
  try {
    const { body } = await route(createMemoryService(async () => ({ socket: fake.path, uid: null, workspaces: [] })), '/api/v1/memory/duplicates/check?workspace=w');
    assert.doesNotMatch(JSON.stringify(body), /secret|user:|\\u0007|\\u0000/);
    assert.equal(body.data.results[0].confidence, null, 'a confidence outside 1 to 3 is dropped');
    assert.equal(body.data.check.precision, null);
  } finally { await fake.close(); }
});

/** A synthetic check view in the resident's wire shape. */
const wireCheck = (status: string, corpus = 'code') => ({ id: 7, corpus, status, started_at: 1_799_100_000, finished_at: status === 'done' || status === 'failed' ? 1_799_100_600 : null,
  models: ['canary/model-a'], pairs: 12, batches: 1, labelled: status === 'done' ? 12 : 0, counts: status === 'done' ? { near_copy: 4, same_topic_only: 8 } : {},
  precision: status === 'done' ? 0.333 : null, agents: [{ agent_id: 'ag-canary', batch: 1, pairs: 12, model: 'canary/model-a', status, error: null }], refusals: [], error: null });

/**
 * A synthetic resident that can advertise combined support and start eligibility, and can return a canned start reply.
 */
function startResident(options: { canStart?: boolean | 'absent'; active?: string | null; supportsCombined?: boolean; start?: unknown } = {}) {
  return (request: Record<string, any>): unknown => {
    const page = (data: unknown) => ({ version: 1, result: { text: 'x\n', cursor: null, data } });
    if (request.method === 'duplicate_check') {
      return page({ workspace: 'canary-main', total: 0, results: [], check: options.active ? wireCheck(options.active) : null, last_completed: wireCheck('done'),
        ...(options.canStart === 'absent' ? {} : { can_start: options.canStart ?? true }),
        ...(options.supportsCombined === undefined ? {} : { supports_combined: options.supportsCombined }) });
    }
    if (request.method === 'duplicate_check_start') return options.start ?? page({ check: wireCheck('starting', request.arguments.corpus) });
    return { version: 1, error: 'unsupported_method' };
  };
}

const LOOPBACK = 'http://127.0.0.1:4173';
/** The guarded start request as the web client sends it. */
const startInit = (body: unknown = { workspace: 'canary-main', corpus: 'docs' }, headers: Record<string, string> = {}): RequestInit => ({
  method: 'POST', body: typeof body === 'string' ? body : JSON.stringify(body),
  headers: { origin: LOOPBACK, 'sec-fetch-site': 'same-origin', 'content-type': 'application/json', 'x-agent-hub-duplicates': '1', ...headers },
});
const START = '/api/v1/memory/duplicates/check/start';
const methods = (fake: { requests: Record<string, any>[] }) => fake.requests.map(request => request.method);

test('the check read projects can_start and the last completed check', async () => {
  const fake = await serveResident(startResident({ active: 'running' }));
  try {
    const service = createMemoryService(async () => ({ socket: fake.path, uid: null, workspaces: ['canary-main'] }));
    const check = API_RESPONSES.memoryDuplicateCheck((await route(service, '/api/v1/memory/duplicates/check?workspace=canary-main')).body);
    assert.equal(check.data?.canStart, true);
    assert.equal(check.data?.check?.status, 'running');
    assert.deepEqual([check.data?.lastCompleted?.status, check.data?.lastCompleted?.precision, check.data?.lastCompleted?.finishedAtMs], ['done', 0.333, 1_799_100_600_000]);
    assert.doesNotMatch(JSON.stringify(check), /ag-canary/, 'agent ids never leave the server');
    assert.deepEqual(methods(fake), ['duplicate_check']);
  } finally { await fake.close(); }
  const broken = await serveResident(() => ({ version: 1, result: { text: '', cursor: null, data: { check: null, last_completed: { status: 'paused' }, can_start: 'yes', results: [] } } }));
  try {
    const { body } = await route(createMemoryService(async () => ({ socket: broken.path, uid: null, workspaces: [] })), '/api/v1/memory/duplicates/check?workspace=w');
    assert.deepEqual([body.data, body.observations[0].outcome], [null, 'invalid'], 'an unreadable last check is a protocol problem, not a missing one');
  } finally { await broken.close(); }
});

test('an explicit guarded POST starts one check after a fresh can_start read', async () => {
  const fake = await serveResident(startResident());
  try {
    const service = createMemoryService(async () => ({ socket: fake.path, uid: null, workspaces: ['canary-main'] }));
    const { status, body } = await route(service, START, startInit());
    assert.equal(status, 202);
    const started = duplicateCheckStarted(body);
    assert.deepEqual([started.workspace, started.corpus, started.check.status], ['canary-main', 'docs', 'starting']);
    assert.deepEqual(fake.requests.map(request => [request.method, request.arguments, request.selection]), [
      ['duplicate_check', {}, { workspace: 'canary-main' }],
      ['duplicate_check_start', { corpus: 'docs' }, { workspace: 'canary-main' }],
    ]);
  } finally { await fake.close(); }
});

test('combined history, aliases and result corpus are projected from the read without starting a job', async () => {
  const aggregate = wireCheck('done', 'all');
  const emptyCode = { ...wireCheck('done'), pairs: 0, batches: 0, labelled: 0, counts: {}, precision: null, agents: [] };
  const fake = await serveResident(() => ({ version: 1, result: { text: '', cursor: null, data: {
    supports_combined: true, can_start: true, check: aggregate, last_completed: aggregate,
    completed_by_corpus: { code: emptyCode, docs: wireCheck('done', 'docs') },
    results: [{ rank: 1, corpus: 'docs', similarity: 0.9, a: side('a'), b: side('b'), label: 'near_copy' }],
  } } }));
  try {
    const service = createMemoryService(async () => ({ socket: fake.path, uid: null, workspaces: ['canary-main'] }));
    const { data } = API_RESPONSES.memoryDuplicateCheck((await route(service, '/api/v1/memory/duplicates/check?workspace=canary-main')).body);
    assert.deepEqual([data?.supportsCombined, data?.check?.corpus, data?.lastCompleted?.corpus], [true, 'all', 'all']);
    assert.deepEqual([data?.completedByCorpus?.code?.status, data?.completedByCorpus?.code?.pairs, data?.completedByCorpus?.docs?.corpus], ['done', 0, 'docs']);
    assert.equal(data?.results[0]?.corpus, 'docs');
    assert.deepEqual(methods(fake), ['duplicate_check']);
  } finally { await fake.close(); }
});

test('one combined start requires fresh resident support even before the first check', async () => {
  for (const supportsCombined of [undefined, false, true]) {
    const fake = await serveResident(startResident(supportsCombined === undefined ? {} : { supportsCombined }));
    try {
      const service = createMemoryService(async () => ({ socket: fake.path, uid: null, workspaces: ['canary-main'] }));
      const { status, body } = await route(service, START, startInit({ workspace: 'canary-main', corpus: 'all' }));
      if (supportsCombined) {
        assert.equal(status, 202);
        assert.equal(duplicateCheckStarted(body).check.corpus, 'all');
        assert.deepEqual(methods(fake), ['duplicate_check', 'duplicate_check_start']);
        assert.deepEqual(fake.requests[1].arguments, { corpus: 'all' });
      } else {
        assert.deepEqual([status, body.error.code], [422, 'unsupported_capability']);
        assert.deepEqual(methods(fake), ['duplicate_check']);
      }
    } finally { await fake.close(); }
  }
});

test('a combined start with no candidates returns the resident refusal without resending', async () => {
  const fake = await serveResident(startResident({ supportsCombined: true, start: {
    version: 1, result: { text: '', cursor: null, data: { error: 'no_candidates' } },
  } }));
  try {
    const service = createMemoryService(async () => ({ socket: fake.path, uid: null, workspaces: ['canary-main'] }));
    const { status, body } = await route(service, START, startInit({ workspace: 'canary-main', corpus: 'all' }));
    assert.deepEqual([status, body.error.code, body.error.retryable], [422, 'check_no_candidates', false]);
    assert.deepEqual(methods(fake), ['duplicate_check', 'duplicate_check_start']);
  } finally { await fake.close(); }
});

test('the start guard refuses before contacting the resident', async () => {
  const fake = await serveResident(startResident());
  try {
    const service = createMemoryService(async () => ({ socket: fake.path, uid: null, workspaces: ['canary-main'] }));
    const without = (name: string) => { const init = startInit(); const headers = { ...(init.headers as Record<string, string>) }; delete headers[name]; return { ...init, headers }; };
    const cases: [string, RequestInit, number, string, string?][] = [
      ['no Origin', without('origin'), 403, 'forbidden'],
      ['cross-site fetch', startInit(undefined, { 'sec-fetch-site': 'cross-site' }), 403, 'forbidden'],
      ['foreign Origin', startInit(undefined, { origin: 'https://evil.example' }), 403, 'forbidden'],
      ['no action header', without('x-agent-hub-duplicates'), 403, 'forbidden'],
      ['wrong header value', startInit(undefined, { 'x-agent-hub-duplicates': 'true' }), 403, 'forbidden'],
      ['form content type', startInit(undefined, { 'content-type': 'text/plain' }), 400, 'invalid_request'],
      ['extra field', startInit({ workspace: 'canary-main', corpus: 'code', limit: 600 }), 400, 'invalid_request'],
      ['missing corpus', startInit({ workspace: 'canary-main' }), 400, 'invalid_request'],
      ['unknown corpus', startInit({ workspace: 'canary-main', corpus: 'notes' }), 400, 'invalid_request'],
      ['bad workspace', startInit({ workspace: '../x', corpus: 'code' }), 400, 'invalid_request'],
      ['not JSON', startInit('{'), 400, 'invalid_request'],
      ['oversized body', startInit({ workspace: 'canary-main', corpus: 'code', pad: 'x'.repeat(2000) }), 400, 'invalid_request'],
      ['query string', startInit(), 400, 'invalid_request', '?workspace=canary-main'],
      ['unconfigured workspace', startInit({ workspace: 'other', corpus: 'code' }), 404, 'not_found'],
      ['GET', { method: 'GET' }, 405, 'method_not_allowed'],
    ];
    for (const [name, init, status, code, query] of cases) {
      const response = await route(service, START + (query ?? ''), init);
      assert.deepEqual([response.status, response.body.error?.code], [status, code], name);
    }
    assert.deepEqual(fake.requests, [], 'no refused request reaches the resident');
    const http = createHttp(observer, { localHost: '127.0.0.1:4173', release: '0.0.0', webRoot: '/nonexistent' });
    const response = await http.fetch(new Request('http://127.0.0.1:4173' + START, { ...startInit(), headers: { host: '127.0.0.1:4173', ...(startInit().headers as object) } }));
    await http.close();
    assert.deepEqual([response.status, (await response.json() as any).error.code], [422, 'unsupported_capability'], 'a server without Memory has no start capability');
  } finally { await fake.close(); }
});

test('over the private listener the start needs the public Origin of the same Host', async () => {
  const fake = await serveResident(startResident());
  try {
    const service = createMemoryService(async () => ({ socket: fake.path, uid: null, workspaces: ['canary-main'] }));
    const publicOrigin = 'https://hub.canary.ts.net';
    const http = createHttp(observer, { localHost: 'localhost', publicOrigin, release: '0.0.0', webRoot: '/nonexistent', memory: service });
    const send = async (host: string, origin: string) => {
      const init = startInit(undefined, { origin });
      const response = await http.fetch(new Request('http://' + host + START, { ...init, headers: { ...(init.headers as object), host } }));
      return [response.status, (await response.json() as any).error?.code ?? null];
    };
    assert.deepEqual(await send('localhost', publicOrigin), [403, 'forbidden'], 'a local client cannot borrow the public Origin');
    assert.deepEqual(await send('hub.canary.ts.net', 'http://localhost'), [403, 'forbidden']);
    assert.deepEqual(fake.requests, []);
    assert.deepEqual(await send('hub.canary.ts.net', publicOrigin), [202, null]);
    await http.close();
    assert.deepEqual(methods(fake), ['duplicate_check', 'duplicate_check_start']);
  } finally { await fake.close(); }
});

test('the production gateway pairing starts only with Unix provenance, the exact public Origin and the full guard', async () => {
  const fake = await serveResident(startResident());
  try {
    const service = createMemoryService(async () => ({ socket: fake.path, uid: null, workspaces: ['canary-main'] }));
    const publicOrigin = 'https://hub.canary.ts.net';
    const http = createHttp(observer, { localHost: 'localhost', publicOrigin, release: '0.0.0', webRoot: '/nonexistent', memory: service });
    const send = async (transport: Transport | undefined, init: RequestInit, host = 'localhost') => {
      const response = await http.fetch(new Request('http://' + host + START, { ...init, headers: { ...(init.headers as object), host } }), undefined, transport);
      return [response.status, (await response.json() as any).error?.code ?? null];
    };
    const gateway = (headers: Record<string, string> = {}, body?: unknown) => startInit(body, { origin: publicOrigin, ...headers });
    const without = (name: string) => { const init = gateway(); const headers = { ...(init.headers as Record<string, string>) }; delete headers[name]; return { ...init, headers }; };
    const refused: [string, Transport | undefined, RequestInit, number, string][] = [
      ['no transport provenance', undefined, gateway(), 403, 'forbidden'],
      ['loopback TCP claiming the gateway Host', 'loopback', gateway(), 403, 'forbidden'],
      ['foreign Origin', 'unix', gateway({ origin: 'https://evil.example' }), 403, 'forbidden'],
      ['public Origin over plain HTTP', 'unix', gateway({ origin: 'http://hub.canary.ts.net' }), 403, 'forbidden'],
      ['local Origin', 'unix', gateway({ origin: 'http://localhost' }), 403, 'forbidden'],
      ['no Origin', 'unix', without('origin'), 403, 'forbidden'],
      ['cross-site fetch', 'unix', gateway({ 'sec-fetch-site': 'cross-site' }), 403, 'forbidden'],
      ['no action header', 'unix', without('x-agent-hub-duplicates'), 403, 'forbidden'],
      ['wrong header value', 'unix', gateway({ 'x-agent-hub-duplicates': 'true' }), 403, 'forbidden'],
      ['form content type', 'unix', gateway({ 'content-type': 'text/plain' }), 400, 'invalid_request'],
      ['empty body', 'unix', gateway(undefined, {}), 400, 'invalid_request'],
    ];
    for (const [name, transport, init, status, code] of refused) assert.deepEqual(await send(transport, init), [status, code], name);
    assert.deepEqual(await send('unix', gateway(), 'other.example'), [400, 'invalid_request'], 'an unknown Host stays refused');
    assert.deepEqual(fake.requests, [], 'no refused request reaches the resident');
    assert.deepEqual(await send('unix', gateway()), [202, null], 'the gateway rewrites Host to the local name');
    assert.deepEqual(await send('unix', gateway(), 'hub.canary.ts.net'), [202, null], 'an unchanged public Host still works');
    await http.close();
    assert.deepEqual(methods(fake), ['duplicate_check', 'duplicate_check_start', 'duplicate_check', 'duplicate_check_start']);
  } finally { await fake.close(); }
});

/** Sends one raw HTTP request with an explicit Host over a Unix socket or a loopback port. */
function raw(target: { socketPath: string } | { port: number }, host: string, headers: Record<string, string>, body: string) {
  return new Promise<[number, string | null]>((resolve, reject) => {
    const request = httpRequest({ ...target, ...('port' in target ? { host: '127.0.0.1' } : {}), method: 'POST', path: START,
      headers: { ...headers, host, 'content-length': String(Buffer.byteLength(body)) } }, response => {
      let text = '';
      response.setEncoding('utf8');
      response.on('data', chunk => { text += chunk; });
      response.on('end', () => resolve([response.statusCode ?? 0, (JSON.parse(text) as any).error?.code ?? null]));
    });
    request.once('error', reject);
    request.end(body);
  });
}

/** Reserves a free loopback port for a listener that does not report its own. */
async function freePort(): Promise<number> {
  const server = tcpServer();
  await new Promise<void>((resolve, reject) => server.once('error', reject).listen(0, '127.0.0.1', resolve));
  const { port } = server.address() as AddressInfo;
  await new Promise<void>(resolve => server.close(() => resolve()));
  return port;
}

test('the real Unix listener admits the gateway pairing and the loopback listener refuses the same request', async () => {
  const fake = await serveResident(startResident());
  const directory = await mkdtemp(join(process.env.TMPDIR!, 'u-'));
  await chown(directory, process.getuid!(), process.getgid!());
  await chmod(directory, 0o750);
  const publicOrigin = 'https://hub.canary.ts.net';
  const headers = { origin: publicOrigin, 'sec-fetch-site': 'same-origin', 'content-type': 'application/json', 'x-agent-hub-duplicates': '1' };
  const body = JSON.stringify({ workspace: 'canary-main', corpus: 'docs' });
  const create = () => createHttp(observer, { localHost: 'localhost', publicOrigin, release: '0.0.0', webRoot: directory,
    memory: createMemoryService(async () => ({ socket: fake.path, uid: null, workspaces: ['canary-main'] })) });
  try {
    const socketPath = join(directory, 'http.sock');
    const unix = await listen(create(), { unix: socketPath });
    try {
      assert.deepEqual(await raw({ socketPath }, 'localhost', headers, '{}'), [400, 'invalid_request'], 'the guard passes and the empty body is refused');
      assert.deepEqual(await raw({ socketPath }, 'localhost', { ...headers, origin: 'https://evil.example' }, body), [403, 'forbidden']);
      assert.deepEqual(await raw({ socketPath }, 'localhost', { ...headers, 'x-agent-hub-duplicates': '0' }, body), [403, 'forbidden']);
      assert.deepEqual(fake.requests, []);
      assert.deepEqual(await raw({ socketPath }, 'localhost', headers, body), [202, null]);
    } finally { await unix.stop(); }
    assert.deepEqual(methods(fake), ['duplicate_check', 'duplicate_check_start']);
    fake.requests.length = 0;
    const port = await freePort();
    const tcp = await listen(create(), { port });
    try {
      assert.deepEqual(await raw({ port }, 'localhost', headers, body), [403, 'forbidden'], 'a TCP request cannot pose as the Unix gateway');
      assert.deepEqual(await raw({ port }, 'localhost', headers, '{}'), [403, 'forbidden']);
    } finally { await tcp.stop(); }
    assert.deepEqual(fake.requests, [], 'nothing reaches the resident over TCP');
  } finally { await fake.close(); await rm(directory, { recursive: true, force: true }); }
});

test('without a resident can_start true nothing is sent to start', async () => {
  const cases: [Parameters<typeof startResident>[0], number, string][] = [
    [{ canStart: 'absent' }, 422, 'unsupported_capability'],
    [{ canStart: false, active: 'running' }, 409, 'check_busy'],
    [{ canStart: false, active: 'done' }, 403, 'check_not_startable'],
    [{ canStart: false }, 403, 'check_not_startable'],
  ];
  for (const [options, status, code] of cases) {
    const fake = await serveResident(startResident(options));
    try {
      const { status: got, body } = await route(createMemoryService(async () => ({ socket: fake.path, uid: null, workspaces: [] })), START, startInit());
      assert.deepEqual([got, body.error.code, body.error.retryable], [status, code, false], JSON.stringify(options));
      assert.deepEqual(methods(fake), ['duplicate_check']);
    } finally { await fake.close(); }
  }
  const denied = await serveResident(() => ({ version: 1, error: 'forbidden' }));
  try {
    const { status, body } = await route(createMemoryService(async () => ({ socket: denied.path, uid: null, workspaces: [] })), START, startInit());
    assert.deepEqual([status, body.error.code], [403, 'forbidden'], 'a socket caller the resident does not allow cannot start');
    assert.deepEqual(methods(denied), ['duplicate_check']);
  } finally { await denied.close(); }
  const down = createMemoryService(async () => ({ socket: '/nonexistent/memory.sock', uid: null, workspaces: [] }));
  const { status, body } = await route(down, START, startInit());
  assert.deepEqual([status, body.error.code, body.error.retryable], [503, 'source_unavailable', true]);
});

test('resident start refusals keep honest codes and a lost reply is never resent', async () => {
  const refusal = (code: string) => ({ version: 1, result: { text: 'not started\n', cursor: null, data: { error: code, message: 'secret detail /home/x', check: code === 'busy' ? wireCheck('running') : null } } });
  const cases: [unknown, number, string][] = [
    [refusal('busy'), 409, 'check_busy'], [refusal('disabled'), 403, 'check_disabled'], [refusal('unavailable'), 503, 'check_unavailable'],
    [refusal('no_candidates'), 422, 'check_no_candidates'], [refusal('something_new'), 403, 'check_not_startable'],
    ['close', 502, 'outcome_unknown'], [{ version: 2, result: {} }, 502, 'outcome_unknown'],
    [{ version: 1, result: { text: 'started\n', cursor: null, data: { check: { status: 'odd' } } } }, 502, 'outcome_unknown'],
    [{ version: 1, error: 'permission_denied' }, 403, 'forbidden'],
  ];
  for (const [start, status, code] of cases) {
    const fake = await serveResident(startResident({ start }));
    try {
      const { status: got, body } = await route(createMemoryService(async () => ({ socket: fake.path, uid: null, workspaces: [] })), START, startInit());
      assert.deepEqual([got, body.error.code], [status, code], code);
      assert.doesNotMatch(JSON.stringify(body), /secret|\/home/);
      assert.deepEqual(methods(fake), ['duplicate_check', 'duplicate_check_start'], 'the start is sent exactly once: ' + code);
    } finally { await fake.close(); }
  }
});
