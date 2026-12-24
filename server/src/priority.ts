/**
 * Owner priority rules: reads and the two writes (`priority_set`, `priority_clear`) proxied to Agent Quota.
 *
 * Uses the redeem module's endpoint discovery and socket exchange, so the same peer and server uid checks apply.
 * Agent Quota itself decides who may write (`[priority] writer_uids`); the Hub never widens that.
 */
import { PRIORITY_AUDIT_LIMIT, PRIORITY_ERROR_STATUS, priorityApplied, priorityAudit, priorityConflict, priorityList,
  type PriorityApplied, type PriorityAudit, type PriorityConflict, type PriorityErrorCode, type PriorityList, type PriorityWrite } from '@agent-hub/domain';
import { HubError } from './errors.ts';
import type { QuotaEndpoint } from './redeem.ts';
import { createQuotaControl, type QuotaControlOptions } from './quota-control.ts';

/** A priority refusal reported by Agent Quota, or an unknown write outcome, as a public machine code. */
export class PriorityError extends Error {
  constructor(readonly code: PriorityErrorCode) { super(code); }
}

/** Safe messages for the pass-through priority codes. */
const MESSAGES: Record<PriorityErrorCode, string> = {
  priority_writes_disabled: 'Priority writes are disabled.', unauthorized: 'Action not permitted.',
  unknown_provider: 'Unknown provider.', unknown_model: 'Unknown model.', reset_unavailable: 'No fresh reset time for this provider.',
  request_conflict: 'Request ID already used.', storage_error: 'Nothing was stored.', outcome_unknown: 'Write outcome unknown.',
};

/** Error body in the shared `{error}` shape for a priority refusal. */
export function priorityErrorResponse(error: PriorityError, requestId: string): Response {
  return Response.json({ error: { code: error.code, message: MESSAGES[error.code], requestId, retryable: error.code === 'storage_error' } },
    { status: PRIORITY_ERROR_STATUS[error.code], headers: { 'Cache-Control': 'no-store' } });
}

/** Outcome of one write: applied (HTTP 200) or a stale revision (HTTP 409). */
export type PriorityOutcome = { kind: 'applied'; value: PriorityApplied } | { kind: 'conflict'; value: PriorityConflict };

/** Writes one safe audit line. Provider aliases and model ids are configuration names, never credentials. */
function audit(action: string, provider: string, model: string | undefined, requestId: string, outcome: string): void {
  console.error(JSON.stringify({ event: 'quota_priority', action, provider, model, requestId, outcome }));
}

/** Creates the priority proxy. The endpoint is resolved per call so configuration changes apply without restart. */
export function createPriorityService(resolve?: () => Promise<QuotaEndpoint | null>, options?: QuotaControlOptions) {
  const quota = createQuotaControl(PriorityError, PRIORITY_ERROR_STATUS, resolve, options);
  return {
    /** Current rules, configured providers and whether this server may write. */
    list(): Promise<PriorityList> {
      return quota.read({ method: 'priority_list' }, priorityList);
    },

    /** One audit page, newest first. */
    audit(before: number | null): Promise<PriorityAudit> {
      return quota.read({ method: 'priority_audit', limit: PRIORITY_AUDIT_LIMIT, ...(before === null ? {} : { before }) }, priorityAudit);
    },

    /** Sets or clears the requested provider's or model's rule and verifies the returned request, provider and model.
     * A model write first re-reads the list and is refused unless Agent Quota publishes `model_rules`: an older one could
     * ignore `model` and change the whole provider. */
    async write(input: PriorityWrite): Promise<PriorityOutcome> {
      if (input.model !== undefined && !(await quota.read({ method: 'priority_list' }, priorityList)).model_rules)
        throw new HubError('unsupported_capability');
      const base = { provider: input.provider, ...(input.model === undefined ? {} : { model: input.model }), expected_revision: input.expected_revision };
      const request = input.action === 'clear'
        ? { method: 'priority_clear', ...base }
        : { method: 'priority_set', ...base, ...(input.excluded ? { excluded: true } : { multiplier: input.multiplier }),
          expiry: input.expiry, ...(input.reason === null ? {} : { reason: input.reason }), };
      return quota.write(request, (id, outcome) => audit(input.action, input.provider, input.model, id, outcome), (body, id) => {
        const status = (body as { status?: unknown } | null)?.status;
        const outcome: PriorityOutcome = status === 'conflict' ? { kind: 'conflict', value: priorityConflict(body) } : { kind: 'applied', value: priorityApplied(body) };
        if (outcome.value.request_id !== id || outcome.value.provider !== input.provider || outcome.value.model !== input.model) throw new HubError('invalid_projection');
        return { outcome, revision: outcome.value.priority_revision };
      });
    },
  };
}

/** Priority capability injected into the HTTP handler. */
export type PriorityService = ReturnType<typeof createPriorityService>;
