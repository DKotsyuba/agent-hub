/** Owner process observation through the existing session HTTP route. */
import { useCallback } from 'react';
import { ProcessViewer, type TailSubscribe } from './ProcessViewer';
import { pollProcess, PROCESS_LIST_MS, PROCESS_TAIL_MS, type ProcessRead, type Subscribe } from './process-poll';
import type { ProcessSnapshot } from '../../packages/domain/src/processes';
import { client, errorCode } from './data';

/** Maps sanitized HTTP failures into the shared viewer states. */
function failure(error: unknown): ProcessRead<never> {
  switch (errorCode(error)) {
    case 'unsupported_capability': return { error: 'unsupported' };
    case 'forbidden': return { error: 'denied' };
    case 'stale_boundary': return { error: 'stale' };
    default: return { error: 'unavailable' };
  }
}

/** Polls the active session and the selected output source on independent schedules. */
export function SessionProcesses({ id, execution, sequence }: { id: string; execution: string | null; sequence: number }) {
  const list = useCallback<Subscribe<ProcessSnapshot>>(accept => pollProcess(async signal => {
    try {
      const { data } = await client.get('sessionProcesses', { params: { id }, query: { execution, sequence }, signal });
      return { value: data };
    } catch (error) { return failure(error); }
  }, PROCESS_LIST_MS, accept), [id, execution, sequence]);
  const tail = useCallback<TailSubscribe>((boundary, process, source, lines, accept) => pollProcess(async signal => {
    try {
      const { data } = await client.get('sessionProcessOutput', { params: { id }, query: { execution, sequence, boundary, process, source, lines }, signal });
      if (data.process_id !== process || data.source_id !== source) return { error: 'stale' };
      return { value: data };
    } catch (error) { return failure(error); }
  }, PROCESS_TAIL_MS, accept), [id, execution, sequence]);
  return <ProcessViewer key={JSON.stringify([id, execution, sequence])} list={list} tail={tail} />;
}
