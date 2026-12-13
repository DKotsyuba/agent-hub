/** Contract checks for the native subagent tree, its web projection and its route. */
import assert from 'node:assert/strict';
import test from 'node:test';
import { API_PREFIX, parseApiRequest, projectSubagents, projectSubagentSummary, runSubagents, session, sessionSubagents } from '../src/index.ts';

/** Resolves relative test inputs without using a network transport. */
function request(fragment: string) {
  return parseApiRequest(new URL(API_PREFIX + fragment, 'http://hub.test'));
}

const row = (extra: Record<string, unknown> = {}) => ({
  subagent_id: 'sa-1', parent_subagent_id: null, depth: 1, kind: 'spawn', label: 'probe child', role: 'general-purpose',
  model: 'claude-haiku-5-5', effort: null, background: true, status: 'completed', status_reason: null, started_at: 1796953079.7,
  finished_at: null, duration_seconds: 5.3, active_seconds: 5.3, turn_count: 1, task: 'List.', task_complete: true,
  final_answer: 'Done.', final_answer_complete: true, usage: { input_tokens: 6, output_tokens: 6, total_tokens: null, complete: false },
  transcript_rows: 7, transcript_complete: true, continues_subagent_id: null, history: 'unknown',
  context: { used_tokens: 1, compactions: 0, source: 'codex_turn', observed_at: 1796953079.7 }, ...extra,
});
const tree = (items: unknown[], extra: Record<string, unknown> = {}) =>
  ({ version: 1, agent_id: 'ag-1', sequence: 2, tracking: 'codex_v1', truncated: false, root: { context: null }, items, ...extra });

test('a native tree keeps unknown values unknown and converts clocks to milliseconds', () => {
  const projected = projectSubagents(runSubagents(tree([row(), row({ subagent_id: 'sa-2', parent_subagent_id: 'sa-1', depth: 2, status: 'brand_new', usage: null })])));
  assert.deepEqual(sessionSubagents(projected), projected);
  const [first, second] = projected.items;
  assert.equal(first.startedAtMs, 1796953079700);
  assert.equal(first.finishedAtMs, null);
  assert.equal(first.durationMs, 5300);
  assert.deepEqual(first.usage, { inputTokens: 6, outputTokens: 6, cacheReadTokens: null, cacheWriteTokens: null, reasoningTokens: null, totalTokens: null, complete: false });
  assert.deepEqual([second.status, second.parentId, second.usage], ['unknown', 'sa-1', null]);
});

test('an unrecognized tracking mode never claims that nothing was started', () => {
  assert.equal(projectSubagents(runSubagents(tree([], { tracking: 'codex_v2' }))).tracking, 'unavailable');
  assert.equal(projectSubagents(runSubagents(tree([], { tracking: 'claude_v1' }))).tracking, 'claude_v1');
});

test('ambiguous, oversized or malformed native trees are rejected', () => {
  assert.throws(() => runSubagents(tree([row(), row()])), /distinct subagent IDs/);
  assert.throws(() => runSubagents(tree(Array.from({ length: 257 }, (_, index) => row({ subagent_id: 'sa-' + index })))), /256/);
  assert.throws(() => runSubagents(tree([row({ subagent_id: '../etc' })])), /subagent ID/);
  assert.throws(() => runSubagents(tree([], { version: 2 })), /1/);
  assert.throws(() => runSubagents(tree([row({ depth: -1 })])), /nonnegative/);
});

test('the inventory summary is optional and a malformed one is unknown rather than an error', () => {
  const summary = { total: 2, active: 1, orphaned: 0, max_depth: 2, truncated: false, tracking: 'claude_v1', usage: null };
  assert.deepEqual(projectSubagentSummary(summary), { total: 2, active: 1, orphaned: 0, maxDepth: 2, truncated: false, tracking: 'claude_v1', usage: null });
  assert.equal(projectSubagentSummary({ total: 'x' }), undefined);
  assert.equal(projectSubagentSummary(undefined), undefined);
  assert.equal('subagents' in session({ id: 'one', execution: null, sequence: 1, status: 'running', name: null, summary: null, runtime: null, model: null,
    effort: null, profile: null, projectId: null, projectInferred: false, workdir: null, createdAtMs: null, finishedAtMs: null, observedAtMs: null,
    progressAtMs: null, elapsedMs: null, silenceMs: null, lastAction: null, phase: null, phaseStartedAtMs: null, idleMs: null,
    failureKind: null, failureText: null, answerAvailable: null }), false);
});

test('the subagent view shares the session path and fails closed on aliases and missing fences', () => {
  assert.deepEqual(request('/sessions/one?view=subagents&sequence=2&execution=ex1_a'), { route: 'sessionSubagents', id: 'one', execution: 'ex1_a', sequence: 2 });
  for (const input of [
    '/sessions/one?view=subagents', '/sessions/one?view=subagents&sequence=0', '/sessions/one?view=subagents&sequence=2&sequence=2',
    '/sessions/one?view=subagents&sequence=2&include_hidden=true', '/sessions/one?view=subagents&sequence=2&limit=1',
  ]) assert.throws(() => request(input), input);
});

test('a transcript can name one subagent and only by its opaque id', () => {
  assert.deepEqual(request('/sessions/one/history?edge=tail&subagent=sa-1'), {
    route: 'sessionHistory', id: 'one', execution: null, subagent: 'sa-1', edge: 'tail', direction: null, limit: 50, cursor: null,
  });
  assert.equal((request('/sessions/one/history') as { subagent: unknown }).subagent, null);
  for (const input of ['/sessions/one/history?subagent=*', '/sessions/one/history?subagent=1', '/sessions/one/history?subagent=sa-1&subagent=sa-2'])
    assert.throws(() => request(input), input);
});
