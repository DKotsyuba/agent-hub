/** Subagent tree reads: fences, older Run, truncated and untracked trees, and child transcripts. */
import assert from 'node:assert/strict';
import test from 'node:test';
import { API_RESPONSES, apiError, type ApiResponse } from '@agent-hub/domain';
import { createHttp } from '../src/http.ts';
import type { NativeResponse, ObservationClient, ObserverResource } from '../src/observer.ts';

const mount = '/api/v1';
const now = 1_730_000_000_000;
const id = 'ag-20260101-010101-0123456789';
const store = 'store_' + '1'.repeat(32);
const ref = 'ex1_' + 'a'.repeat(64);
const child = 'sa-0123456789abcdef';

/** Wraps a deterministic fake payload in the native protocol. */
function envelope(resource: ObserverResource, data: unknown, outcome: NativeResponse['outcome'] = 'ok', code = 'synthetic'): NativeResponse {
  return { schema_version: 1, source: resource.split('.')[0], resource, observed_at_ms: now, data, outcome,
    error: ['ok', 'partial'].includes(outcome) ? null : { code, message: 'private fixture details' } };
}

/** One native tree row with the fields Run 0.39.6 documents. */
const row = (extra: Record<string, unknown> = {}) => ({
  subagent_id: child, parent_subagent_id: null, depth: 1, kind: 'spawn', label: 'probe child', role: 'general-purpose',
  model: 'claude-haiku-5-5', effort: null, history: 'unknown', fork_turns: null, background: true, status: 'completed',
  status_reason: null, started_at: 1796953079.7, finished_at: null, duration_seconds: 5.3, active_seconds: 5.3, turn_count: 1,
  task: 'List the files.', task_complete: true, final_answer: 'Done.', final_answer_complete: true,
  usage: { input_tokens: 6, output_tokens: 6, cache_read_tokens: 9919, cache_write_tokens: 5866, reasoning_tokens: 0, total_tokens: 15797, complete: true },
  context: null, transcript_rows: 7, transcript_complete: true, continues_subagent_id: null, ...extra,
});

/** Builds one fake broker whose subagents answer is configurable per test. */
function broker(state: { tree: () => NativeResponse | Record<string, unknown>; reads: Record<string, unknown>[]; transcripts: Record<string, unknown>[]; summary?: unknown }) {
  const fact = { sequence: 2, raw_status: 'running', execution_ref: ref };
  return createHttp({
    async close() {},
    async read(resource, params = {}) {
      const agent = { agent_id: id, sequence: 2, status: 'running', observed_at: now / 1000, ...(state.summary === undefined ? {} : { subagents: state.summary }) };
      switch (resource) {
        case 'run.agents': return envelope(resource, { items: [agent], offset: 0, limit: 200, total: 1, next_offset: null, complete: true, revision: 1, observed_at: agent.observed_at });
        case 'run.status': {
          const [selector] = params.targets as Record<string, unknown>[];
          const match = selector.execution_ref ? 'verified' : 'unverified';
          return envelope(resource, { version: 1, store_id: store, observed_at: agent.observed_at,
            items: [{ selector, canonical_agent_id: id, match, pin_id: null, pin_state: 'missing', selected: fact, retained_latest: fact,
              coverage: 'unknown', restart_resume: 'unknown', lineage_terminal: null, terminal_outcome: null, success_commit: 'unknown',
              cleanup: { scope: 'lineage', state: 'unknown' } }],
            view: { selector_index: 0, match, status_scope: 'selected_execution_raw', sampled_at: agent.observed_at, agent } });
        }
        case 'run.subagents': {
          state.reads.push(params);
          const result = state.tree();
          return 'schema_version' in result ? result as NativeResponse : envelope(resource, result);
        }
        case 'run.transcript': {
          state.transcripts.push(params);
          return envelope(resource, { agent_id: id, view: 'blocks', complete: true, previous_cursor: null, resume_cursor: 1,
            messages: [{ seq: 1, first_seq: 1, last_seq: 1, role: 'user', content: 'List the files.', content_complete: true, at: 1 }] });
        }
        default: throw new Error('unexpected observation: ' + resource);
      }
    },
  }, { localHost: 'localhost', publicOrigin: 'https://hub.example', release: 'test', webRoot: '/does-not-exist' });
}

/** Constructs a request with the Host that the Unix HTTP transport sends. */
const request = (path: string) => new Request('http://localhost' + path, { headers: { Host: 'localhost' } });

/** Decodes one successful response from the actual route. */
async function get<K extends keyof typeof API_RESPONSES>(http: ReturnType<typeof broker>, route: K, path: string) {
  const response = await http.fetch(request(mount + path));
  const body = await response.json();
  assert.equal(response.status, 200, JSON.stringify(body));
  return API_RESPONSES[route](body) as ApiResponse<K>;
}

const tree = (items: unknown[], extra: Record<string, unknown> = {}) =>
  ({ version: 1, agent_id: id, sequence: 2, tracking: 'claude_v1', truncated: false, root: { context: null }, items, ...extra });
const path = '/sessions/' + id + '?view=subagents&sequence=2';

test('the tree is read for the selected execution and projected without native identity or hidden fields', async () => {
  const state = { reads: [] as Record<string, unknown>[], transcripts: [], tree: () => tree([row(), row({ subagent_id: 'sa-2', parent_subagent_id: child, depth: 2, status: 'future_status', usage: null })]) };
  const http = broker(state);
  try {
    const result = await get(http, 'sessionSubagents', path);
    assert.deepEqual(state.reads, [{ agent_id: id, sequence: 2, limit: 256 }]);
    assert.equal(result.data.tracking, 'claude_v1');
    assert.deepEqual(result.data.items.map(item => [item.id, item.parentId, item.status]), [[child, null, 'completed'], ['sa-2', child, 'unknown']]);
    const first = result.data.items[0];
    assert.equal(first.startedAtMs, 1796953079700);
    assert.equal(first.durationMs, 5300);
    assert.equal(first.usage?.totalTokens, 15797);
    assert.equal(result.data.items[1].usage, null);
    assert.equal(result.observations[0].coverage?.state, 'complete');
    assert.equal(JSON.stringify(result).includes(store), false);
    // The selected historical execution is passed through the same fence as the other views.
    await get(http, 'sessionSubagents', path + '&execution=' + ref);
    assert.equal(state.reads.length, 2);
  } finally { await http.close(); }
});

test('untracked and truncated trees are reported as partial instead of as complete empty lists', async () => {
  let answer = tree([], { tracking: 'unavailable' });
  const http = broker({ reads: [], transcripts: [], tree: () => answer });
  try {
    const untracked = await get(http, 'sessionSubagents', path);
    assert.deepEqual([untracked.data.tracking, untracked.data.items.length, untracked.observations[0].coverage?.state], ['unavailable', 0, 'partial']);
    answer = tree([], { tracking: 'codex_v1' });
    const empty = await get(http, 'sessionSubagents', path);
    assert.deepEqual([empty.data.tracking, empty.observations[0].coverage?.state], ['codex_v1', 'complete']);
    answer = tree([row()], { truncated: true });
    assert.equal((await get(http, 'sessionSubagents', path)).observations[0].coverage?.state, 'partial');
    answer = tree([], { tracking: 'something_new' });
    assert.equal((await get(http, 'sessionSubagents', path)).data.tracking, 'unavailable');
  } finally { await http.close(); }
});

test('an older Run, a fence mismatch and malformed rows are distinct, bounded failures', async () => {
  let answer: NativeResponse | Record<string, unknown> = envelope('run.subagents', null, 'incompatible', 'run_method_unavailable');
  const http = broker({ reads: [], transcripts: [], tree: () => answer });
  try {
    const older = await http.fetch(request(mount + path));
    assert.equal(apiError(await older.json()).error.code, 'unsupported_capability');
    answer = tree([row()], { sequence: 3 });
    assert.equal((await http.fetch(request(mount + path))).status, 409);
    answer = tree([row()], { agent_id: 'ag-20260101-010101-9999999999' });
    assert.equal((await http.fetch(request(mount + path))).status, 409);
    answer = tree([row(), row()]);
    assert.equal((await http.fetch(request(mount + path))).status, 502);
    answer = tree(Array.from({ length: 257 }, (_, index) => row({ subagent_id: 'sa-' + index })));
    assert.equal((await http.fetch(request(mount + path))).status, 502);
    assert.equal((await http.fetch(request(mount + '/sessions/' + id + '?view=subagents'))).status, 400);
    assert.equal((await http.fetch(request(mount + path + '&include_hidden=true'))).status, 400);
    assert.equal((await http.fetch(request(mount + path.replace('sequence=2', 'sequence=3')))).status, 409);
  } finally { await http.close(); }
});

test('Run inventory rows carry the optional subagent summary and ignore a malformed one', async () => {
  const summary = { total: 2, active: 1, orphaned: 0, max_depth: 2, truncated: false, tracking: 'claude_v1',
    usage: { input_tokens: 6, output_tokens: 6, cache_read_tokens: 9919, cache_write_tokens: 5866, reasoning_tokens: 0, total_tokens: 15797, complete: false } };
  const state = { reads: [], transcripts: [], tree: () => tree([]), summary: summary as unknown };
  const http = broker(state);
  try {
    const first = (await get(http, 'sessions', '/sessions')).data.items[0];
    assert.deepEqual([first.subagents?.total, first.subagents?.active, first.subagents?.maxDepth, first.subagents?.usage?.complete],
      [2, 1, 2, false]);
    state.summary = { total: 'many' };
    assert.equal((await get(http, 'sessions', '/sessions')).data.items[0].subagents, undefined);
  } finally { await http.close(); }
});

test('a child transcript uses the native subagent selector and its own continuation fence', async () => {
  const state = { reads: [], transcripts: [] as Record<string, unknown>[], tree: () => tree([]) };
  const http = broker(state);
  try {
    const root = await get(http, 'sessionHistory', '/sessions/' + id + '/history?edge=tail');
    const nested = await get(http, 'sessionHistory', '/sessions/' + id + '/history?edge=tail&subagent=' + child);
    assert.equal(root.data.entries.length, 1);
    assert.equal(nested.data.entries[0].head.text, 'List the files.');
    assert.equal(Object.hasOwn(state.transcripts[0], 'subagent_id'), false);
    assert.equal(state.transcripts[1].subagent_id, child);
    assert.equal((await http.fetch(request(mount + '/sessions/' + id + '/history?subagent=*'))).status, 400);
    assert.equal((await http.fetch(request(mount + '/sessions/' + id + '/history?subagent=' + child + '&subagent=sa-2'))).status, 400);
  } finally { await http.close(); }
});
