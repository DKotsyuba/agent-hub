/**
 * Owner plan prices: reads and the two writes (`plan_set`, `plan_clear`) proxied to Agent Quota.
 *
 * Uses the redeem module's endpoint discovery and socket exchange, so the same peer and server uid checks apply.
 * Agent Quota itself decides who may write (`[priority] writer_uids`); the Hub never widens that.
 */
import { PLAN_AUDIT_LIMIT, PLAN_ERROR_STATUS, planApplied, planAudit, planConflict, planList,
  type PlanApplied, type PlanAudit, type PlanConflict, type PlanErrorCode, type PlanList, type PlanWrite } from '@agent-hub/domain';
import { HubError } from './errors.ts';
import { exchange, QuotaRedeemError, resolveQuotaEndpoint, type QuotaEndpoint } from './redeem.ts';

/** Agent Quota answers plan methods within its five-second read deadline. */
const TIMEOUT_MS = 6000;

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

/** Unwraps the `{version:1,result|error}` envelope and classifies a producer error. */
function result(reply: unknown): unknown {
  if (!reply || typeof reply !== 'object' || Array.isArray(reply) || (reply as { version?: unknown }).version !== 1) throw new HubError('invalid_projection');
  const fields = reply as Record<string, unknown>;
  if ('error' in fields) {
    const code = fields.error;
    if (code === 'unsupported_method') throw new HubError('unsupported_capability');
    if (code === 'invalid_request') throw new HubError('invalid_request');
    if (typeof code === 'string' && Object.hasOwn(PLAN_ERROR_STATUS, code)) throw new PlanError(code as PlanErrorCode);
    throw new HubError('invalid_projection');
  }
  return fields.result;
}

/** Outcome of one write: applied (HTTP 200) or a stale revision (HTTP 409). */
export type PlanOutcome = { kind: 'applied'; value: PlanApplied } | { kind: 'conflict'; value: PlanConflict };

/** Writes one safe audit line. Account names are configuration names, never credentials. */
function audit(action: string, account: string, requestId: string, outcome: string): void {
  console.error(JSON.stringify({ event: 'quota_plan', action, account, requestId, outcome }));
}

/** Creates the plan proxy. The endpoint is resolved per call so configuration changes apply without restart. */
export function createPlanService(resolve: () => Promise<QuotaEndpoint | null> = () => resolveQuotaEndpoint(),
  options: { timeoutMs?: number; newId?: () => string } = {}) {
  const timeoutMs = options.timeoutMs ?? TIMEOUT_MS;
  const newId = options.newId ?? (() => crypto.randomUUID());

  /** One read exchange; any transport trouble is a retryable unavailable source. */
  async function read(request: Record<string, unknown>): Promise<unknown> {
    const endpoint = await resolve();
    if (!endpoint) throw new HubError('source_unavailable');
    try { return result(await exchange(endpoint, { version: 1, ...request }, timeoutMs)); }
    catch (error) { throw error instanceof QuotaRedeemError ? new HubError('source_unavailable') : error; }
  }

  return {
    /** Current plans, configured accounts and whether this server may write. */
    async list(): Promise<PlanList> {
      try { return planList(await read({ method: 'plan_list' })); }
      catch (error) { throw error instanceof HubError || error instanceof PlanError ? error : new HubError('invalid_projection'); }
    },

    /** One audit page, newest first. */
    async audit(before: number | null): Promise<PlanAudit> {
      try { return planAudit(await read({ method: 'plan_audit', limit: PLAN_AUDIT_LIMIT, ...(before === null ? {} : { before }) })); }
      catch (error) { throw error instanceof HubError || error instanceof PlanError ? error : new HubError('invalid_projection'); }
    },

    /** Sends one owner action with a fresh request ID. A lost reply is resent once with the same ID, as Agent Quota requires. */
    async write(input: PlanWrite): Promise<PlanOutcome> {
      const request_id = newId();
      const request = input.action === 'clear'
        ? { version: 1, method: 'plan_clear', account: input.account, expected_revision: input.expected_revision, request_id }
        : { version: 1, method: 'plan_set', account: input.account, price_usd: input.price_usd, period: input.period,
          ...(input.note === null ? {} : { note: input.note }), expected_revision: input.expected_revision, request_id };
      const endpoint = await resolve();
      if (!endpoint) { audit(input.action, input.account, request_id, 'not_sent'); throw new HubError('source_unavailable'); }
      let reply: unknown;
      for (let attempt = 0; ; attempt++) {
        try { reply = await exchange(endpoint, request, timeoutMs); break; }
        catch (error) {
          const failure = error instanceof QuotaRedeemError ? error.failure : 'uncertain';
          // Nothing reached Quota on the first try: safe to report as unavailable. Later, the first send may have applied.
          if (failure === 'not_sent' && attempt === 0) { audit(input.action, input.account, request_id, 'not_sent'); throw new HubError('source_unavailable'); }
          if (failure === 'forbidden') { audit(input.action, input.account, request_id, 'forbidden'); throw new PlanError('unauthorized'); }
          if (attempt >= 1) { audit(input.action, input.account, request_id, 'outcome_unknown'); throw new PlanError('outcome_unknown'); }
        }
      }
      let body: unknown;
      try { body = result(reply); } catch (error) {
        audit(input.action, input.account, request_id, error instanceof PlanError || error instanceof HubError ? error.code : 'invalid');
        throw error;
      }
      let outcome: PlanOutcome;
      try {
        const status = (body as { status?: unknown } | null)?.status;
        outcome = status === 'conflict' ? { kind: 'conflict', value: planConflict(body) } : { kind: 'applied', value: planApplied(body) };
      } catch { audit(input.action, input.account, request_id, 'invalid_projection'); throw new HubError('invalid_projection'); }
      if (outcome.value.request_id !== request_id || outcome.value.account !== input.account) {
        audit(input.action, input.account, request_id, 'invalid_projection');
        throw new HubError('invalid_projection');
      }
      audit(input.action, input.account, request_id, outcome.kind + ':' + outcome.value.plan_revision);
      return outcome;
    },
  };
}

/** Plan capability injected into the HTTP handler. */
export type PlanService = ReturnType<typeof createPlanService>;
