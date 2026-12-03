/** Read-only Agent Stats task statistics behind the Hub HTTP route. */
import { taskStats, type ApiRequest, type Observation } from '@agent-hub/domain';
import { exchange } from './model-speed.ts';

/** The task summary is the only task operation Hub originates. */
type Query = Extract<NonNullable<ApiRequest>, { route: 'tasks' }>;

/** Projects producer outcomes without leaking socket or upstream error details. */
export async function readTasks(query: Query, signal: AbortSignal, path = '/run/agent-stats/read.sock') {
  const observation: Observation = { source: 'stats', outcome: 'ok', producerAtMs: null, observedAtMs: Date.now() };
  /** A failure keeps the typed outcome and, for an Agent Stats release without the operation, a safe issue code. */
  const failed = (outcome: Observation['outcome'], issue?: Observation['issue']) =>
    ({ data: null, observations: [issue ? { ...observation, outcome, issue } : { ...observation, outcome }] });
  let reply: unknown;
  try {
    reply = await exchange(path, { version: 1, op: 'task_stats', window: query.window, group_by: query.group_by }, signal);
  } catch {
    return failed('unavailable');
  }
  try {
    if (typeof reply !== 'object' || reply === null || !('version' in reply)) throw new Error('Malformed reply');
    if (reply.version !== 1) return failed('incompatible');
    if ('ok' in reply && reply.ok === false && 'error' in reply && typeof reply.error === 'string') {
      return failed(reply.error === 'query_too_large' ? 'partial' : 'unavailable', reply.error === 'unsupported_method' ? { code: 'unsupported-method' } : undefined);
    }
    if (!('ok' in reply) || reply.ok !== true || !('data' in reply)) throw new Error('Malformed reply');
    const data = taskStats(reply.data);
    if (data.window !== query.window || data.group_by !== query.group_by) throw new Error('Echo mismatch');
    return { data, observations: [{ ...observation, outcome: data.groups.length ? 'ok' : 'missing' }] };
  } catch {
    return failed('invalid');
  }
}
