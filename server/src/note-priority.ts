/** Safe HTTP classification for the task priority write. */
export { NOTE_PRIORITY_HEADER, NOTE_PRIORITY_PATH, type NotePriorityWriteRequest } from '@agent-hub/domain';

/** The stable priority refusal codes and their safe HTTP representation. */
const NOTE_PRIORITY_ERRORS = {
  priority_conflict: { status: 409, message: 'The task changed or is not a task. Reload the notes before trying again.' },
  priority_not_sent: { status: 503, message: 'The priority change was not sent.' },
  outcome_unknown: { status: 502, message: 'The priority change may have been saved. Reload the notes before taking another action.' },
  /** Agent Memory refused the change for a reason Hub does not name; nothing was changed. */
  priority_refused: { status: 503, message: 'Agent Memory refused the priority change.' },
  /** Agent Memory's note change quota for this author is used up; nothing was changed. */
  priority_quota: { status: 429, message: "Agent Memory's note change limit is reached. Try again later." },
} as const;

/** A classified priority failure carrying only its public code. */
export class NotePriorityError extends Error {
  constructor(readonly code: keyof typeof NOTE_PRIORITY_ERRORS) { super(code); }
}

/** Sends the failure without resident diagnostics. */
export function notePriorityErrorResponse(error: NotePriorityError, requestId: string): Response {
  const { status, message } = NOTE_PRIORITY_ERRORS[error.code];
  return Response.json({ error: { code: error.code, message, requestId, retryable: false } },
    { status, headers: { 'Cache-Control': 'no-store', 'X-Content-Type-Options': 'nosniff' } });
}
