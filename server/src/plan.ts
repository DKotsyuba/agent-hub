/**
 * Owner plan prices: reads and the two writes (`plan_set`, `plan_clear`) proxied to Agent Quota.
 *
 * Uses the redeem module's endpoint discovery and socket exchange, so the same peer and server uid checks apply.
 * Agent Quota itself decides who may write (`[priority] writer_uids`); the Hub never widens that.
 */
import { PLAN_AUDIT_LIMIT, PLAN_ERROR_STATUS, planApplied, planAudit, planConflict, planList,
  type PlanApplied, type PlanAudit, type PlanConflict, type PlanErrorCode, type PlanList, type PlanWrite } from '@agent-hub/domain';
import { HubError } from './errors.ts';
import type { QuotaEndpoint } from './redeem.ts';
import { createQuotaControl, type QuotaControlOptions } from './quota-control.ts';

/** A plan refusal reported by Agent Quota, or an unknown write outcome, as a public machine code. */
export class PlanError extends Error {
  constructor(readonly code: PlanErrorCode) { super(code); }
}

/** Safe messages for the pass-through plan codes. */
const MESSAGES: Record<PlanErrorCode, string> = {
  priority_writes_disabled: 'Plan writes are disabled.', unauthorized: 'Action not permitted.',
  unknown_account: 'Unknown account.', request_conflict: 'Request ID already used.',
  storage_error: 'Nothing was stored.', outcome_unknown: 'Write outcome unknown.',
};

/** Error body in the shared `{error}` shape for a plan refusal. */
export function planErrorResponse(error: PlanError, requestId: string): Response {
  return Response.json({ error: { code: error.code, message: MESSAGES[error.code], requestId, retryable: error.code === 'storage_error' } },
    { status: PLAN_ERROR_STATUS[error.code], headers: { 'Cache-Control': 'no-store' } });
}

/** Outcome of one write: applied (HTTP 200) or a stale revision (HTTP 409). */
export type PlanOutcome = { kind: 'applied'; value: PlanApplied } | { kind: 'conflict'; value: PlanConflict };

/** Writes one safe audit line. Account names are configuration names, never credentials. */
function audit(action: string, account: string, requestId: string, outcome: string): void {
  console.error(JSON.stringify({ event: 'quota_plan', action, account, requestId, outcome }));
}

/** Creates the plan proxy. The endpoint is resolved per call so configuration changes apply without restart. */
export function createPlanService(resolve?: () => Promise<QuotaEndpoint | null>, options?: QuotaControlOptions) {
  const quota = createQuotaControl(PlanError, PLAN_ERROR_STATUS, resolve, options);
  return {
    /** Current plans, configured accounts and whether this server may write. */
    list(): Promise<PlanList> {
      return quota.read({ method: 'plan_list' }, planList);
    },

    /** One audit page, newest first. */
    audit(before: number | null): Promise<PlanAudit> {
      return quota.read({ method: 'plan_audit', limit: PLAN_AUDIT_LIMIT, ...(before === null ? {} : { before }) }, planAudit);
    },

    /** Sets or clears the requested account's plan and verifies the returned request and account. */
    write(input: PlanWrite): Promise<PlanOutcome> {
      const base = { account: input.account, expected_revision: input.expected_revision };
      const request = input.action === 'clear'
        ? { method: 'plan_clear', ...base }
        : { method: 'plan_set', ...base, price_usd: input.price_usd, period: input.period,
          ...(input.note === null ? {} : { note: input.note }), };
      return quota.write(request, (id, outcome) => audit(input.action, input.account, id, outcome), (body, id) => {
        const status = (body as { status?: unknown } | null)?.status;
        const outcome: PlanOutcome = status === 'conflict' ? { kind: 'conflict', value: planConflict(body) } : { kind: 'applied', value: planApplied(body) };
        if (outcome.value.request_id !== id || outcome.value.account !== input.account) throw new HubError('invalid_projection');
        return { outcome, revision: outcome.value.plan_revision };
      });
    },
  };
}

/** Plan capability injected into the HTTP handler. */
export type PlanService = ReturnType<typeof createPlanService>;
