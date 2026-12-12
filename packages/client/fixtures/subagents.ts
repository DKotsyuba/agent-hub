/**
 * Synthetic subagent trees of the populated fixture sessions. Run builds before 0.39.6 do not answer the read, so a
 * session without an entry here stands for such a build: the fixture route reports `unsupported_capability` for it.
 */
import { type SessionHistory, type SessionSubagents, sessionHistory, sessionSubagents } from '../../domain/src/index.ts';

/** Fixture clock base of the populated scenario. */
const START = 1794010400000;

/** A complete usage object with a consistent total. */
const usage = (input: number, output: number, cacheRead: number, cacheWrite: number, complete = true) => ({
  inputTokens: input, outputTokens: output, cacheReadTokens: cacheRead, cacheWriteTokens: cacheWrite, reasoningTokens: 0,
  totalTokens: input + output + cacheRead + cacheWrite, complete,
});

/** Shared defaults of a child row. */
const child = {
  parentId: null, kind: 'spawn', label: null, role: null, model: 'model-beta', effort: null, background: false, statusReason: null,
  startedAtMs: START, finishedAtMs: null, durationMs: null, activeMs: null, turnCount: null, task: null, taskComplete: true,
  finalAnswer: null, finalAnswerComplete: true, usage: null, transcriptRows: null, transcriptComplete: true, continuesId: null,
} as const;

/** A tracked tree of one live execution: nested, running, idle, failed and orphaned children. */
const inspect: SessionSubagents = sessionSubagents({
  tracking: 'codex_v1', truncated: false,
  items: [
    { ...child, id: 'sa-fixture-map', depth: 1, label: 'Map session history', role: 'explorer', effort: 'medium', background: true,
      status: 'running', startedAtMs: START + 5000, durationMs: 42000, activeMs: 38000, turnCount: 3,
      task: 'List the retained executions of the session and report their sequence numbers.\nDo not change files.',
      usage: usage(120, 340, 9919, 5866, false), transcriptRows: 7 },
    { ...child, id: 'sa-fixture-read', parentId: 'sa-fixture-map', depth: 2, label: 'Read tool outputs', role: 'worker', effort: 'low',
      status: 'completed', startedAtMs: START + 12000, finishedAtMs: START + 30000, durationMs: 18000, activeMs: 17000, turnCount: 2,
      task: 'Open the three newest tool results and summarize them.', finalAnswer: 'Three tool results were read: two succeeded and one timed out.',
      usage: usage(80, 120, 2000, 900), transcriptRows: 4 },
    { ...child, id: 'sa-fixture-wait', depth: 1, label: 'Check retention window', role: 'reviewer', effort: 'high',
      status: 'idle', startedAtMs: START + 8000, durationMs: 30000, activeMs: 9000, turnCount: 1,
      task: 'Compare the retention window with the history that is shown.', usage: usage(50, 20, 1200, 0), transcriptRows: 2 },
    { ...child, id: 'sa-fixture-fail', depth: 1, label: 'Probe stale cursor', role: 'worker', status: 'errored', statusReason: null,
      startedAtMs: START + 9000, finishedAtMs: START + 20000, durationMs: 11000, activeMs: 11000, turnCount: 1,
      task: 'Request a history page with an outdated cursor.', finalAnswer: 'The read failed with stale_boundary.', usage: usage(30, 10, 0, 0),
      transcriptRows: 3 },
    { ...child, id: 'sa-fixture-lost', depth: 1, role: 'worker', status: 'orphaned', statusReason: 'supervisor_lost', model: null,
      startedAtMs: START + 10000, task: 'The prompt was shortened by the source.', taskComplete: false, transcriptRows: 0, transcriptComplete: false },
  ],
});

/** A tracked execution in which no subagent was started: an empty tree that may say so. */
const none: SessionSubagents = sessionSubagents({ tracking: 'claude_v1', truncated: false, items: [] });

/** An execution whose harness is not followed: an empty tree proves nothing. */
const untracked: SessionSubagents = sessionSubagents({ tracking: 'unavailable', truncated: false, items: [] });

/** Trees by fixture session id; every other session behaves like an older Run. */
export const fixtureSubagents: Readonly<Record<string, SessionSubagents>> = {
  'demo-inspect': inspect, 'demo-index': none, 'demo-finished': untracked,
};

/** Retained rows of one fixture subagent, shown through the same history route as the root. */
export function fixtureSubagentHistory(subagentId: string): SessionHistory | null {
  const item = Object.values(fixtureSubagents).flatMap(tree => tree.items).find(row => row.id === subagentId);
  if (!item) return null;
  const fragment = (position: number, role: 'user' | 'assistant', text: string) => ({
    id: `${subagentId}-${position}`, position: String(position), role, name: null, sourceRef: null, text, atMs: START + 1000 * position,
    error: null, complete: true,
  });
  const entries = [item.task && fragment(1, 'user', item.task), item.finalAnswer && fragment(2, 'assistant', item.finalAnswer)]
    .filter((head): head is NonNullable<typeof head> => !!head)
    .map(head => ({ head, calls: [], results: [], partialBefore: false, partialAfter: false }));
  return sessionHistory({
    sessionId: 'demo-inspect', execution: 'exec-inspect', format: 'grouped', attribution: 'retained_lineage', entries,
    coverage: { scope: 'execution', state: 'complete', boundary: 'subagent-' + subagentId },
  });
}
