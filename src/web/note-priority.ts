/** Task priority write through Hub: one explicit action, never retried, with only recognized outcomes shown. */
import { NOTE_PRIORITY_HEADER, NOTE_PRIORITY_HEADER_VALUE, NOTE_PRIORITY_PATH, notePriorityApplied } from '@agent-hub/domain';
import type { NotePriority, NotePriorityApplied } from '@agent-hub/domain';

export type { NotePriority } from '@agent-hub/domain';

/** A recognized outcome of one priority write; `unknown` means the change may have been saved. */
export type PriorityOutcome = 'quota' | 'not_sent' | 'refused' | 'conflict' | 'forbidden' | 'unknown';

const knownFailures: Record<string, [number, PriorityOutcome]> = {
  priority_not_sent: [503, 'not_sent'], priority_conflict: [409, 'conflict'], priority_quota: [429, 'quota'], priority_refused: [503, 'refused'], invalid_request: [400, 'refused'],
  not_found: [404, 'refused'], unsupported_capability: [422, 'refused'], source_unavailable: [503, 'refused'], forbidden: [403, 'forbidden'],
};

/** Carries a recognized write outcome and omits remote diagnostic text. */
export class NotePriorityError extends Error {
  constructor(readonly outcome: PriorityOutcome) { super('Task priority request failed'); }
}

/** Sends one priority change; `expect_revision` is the revision of the task as the page last read it. */
export async function requestNotePriority(input: { workspace: string; id: string; expect_revision: number; priority: NotePriority | null }, signal: AbortSignal): Promise<NotePriorityApplied> {
  const response = await fetch(NOTE_PRIORITY_PATH, {
    method: 'POST', mode: 'same-origin', credentials: 'same-origin', redirect: 'error', cache: 'no-store',
    headers: { 'Content-Type': 'application/json', [NOTE_PRIORITY_HEADER]: NOTE_PRIORITY_HEADER_VALUE },
    body: JSON.stringify(input), signal: AbortSignal.any([signal, AbortSignal.timeout(15_000)]),
  });
  if (!response.ok) {
    const body = await response.json().catch(() => null);
    const code = body?.error?.code;
    const known = typeof code === 'string' && Object.hasOwn(knownFailures, code) ? knownFailures[code] : null;
    throw new NotePriorityError(known && known[0] === response.status ? known[1] : 'unknown');
  }
  const applied = notePriorityApplied(await response.json());
  if (applied.id !== input.id || applied.priority !== input.priority) throw new NotePriorityError('unknown');
  return applied;
}
