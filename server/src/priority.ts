/**
 * Owner priority rules: reads and the two writes (`priority_set`, `priority_clear`) proxied to Agent Quota.
 *
 * Uses the redeem module's endpoint discovery and socket exchange, so the same peer and server uid checks apply.
 * Agent Quota itself decides who may write (`[priority] writer_uids`); the Hub never widens that.
 */
import { PRIORITY_AUDIT_LIMIT, PRIORITY_ERROR_STATUS, priorityApplied, priorityAudit, priorityConflict, priorityList,
  type PriorityApplied, type PriorityAudit, type PriorityConflict, type PriorityErrorCode, type PriorityList, type PriorityWrite } from '@agent-hub/domain';
import { HubError } from './errors.ts';
import { exchange, QuotaRedeemError, resolveQuotaEndpoint, type QuotaEndpoint } from './redeem.ts';

/** Agent Quota answers priority methods within its five-second read deadline. */
const TIMEOUT_MS = 6000;

/** A priority refusal reported by Agent Quota, or an unknown write outcome, as a public machine code. */
export class PriorityError extends Error {
  constructor(readonly code: PriorityErrorCode) { super(code); }
}

/** Safe messages for the pass-through priority codes. */
const MESSAGES: Record<PriorityErrorCode, string> = {
  priority_writes_disabled: 'Priority writes are disabled.', unauthorized: 'Action not permitted.',
  unknown_provider: 'Unknown provider.', reset_unavailable: 'No fresh reset time for this provider.',
  request_conflict: 'Request ID already used.', storage_error: 'Nothing was stored.', outcome_unknown: 'Write outcome unknown.',
};

/** Error body in the shared `{error}` shape for a priority refusal. */
export function priorityErrorResponse(error: PriorityError, requestId: string): Response {
  return Response.json({ error: { code: error.code, message: MESSAGES[error.code], requestId, retryable: error.code === 'storage_error' } },
    { status: PRIORITY_ERROR_STATUS[error.code], headers: { 'Cache-Control': 'no-store' } });
}

/** Unwraps the `{version:1,result|error}` envelope and classifies a producer error. */
function result(reply: unknown): unknown {
  if (!reply || typeof reply !== 'object' || Array.isArray(reply) || (reply as { version?: unknown }).version !== 1) throw new HubError('invalid_projection');
  const fields = reply as Record<string, unknown>;
  if ('error' in fields) {
    const code = fields.error;
    if (code === 'unsupported_method') throw new HubError('unsupported_capability');
    if (code === 'invalid_request') throw new HubError('invalid_request');
    if (typeof code === 'string' && Object.hasOwn(PRIORITY_ERROR_STATUS, code)) throw new PriorityError(code as PriorityErrorCode);
    throw new HubError('invalid_projection');
  }
  return fields.result;
}

/** Outcome of one write: applied (HTTP 200) or a stale revision (HTTP 409). */
export type PriorityOutcome = { kind: 'applied'; value: PriorityApplied } | { kind: 'conflict'; value: PriorityConflict };

/** Writes one safe audit line. Provider aliases are configuration names, never credentials. */
function audit(action: string, provider: string, requestId: string, outcome: string): void {
  console.error(JSON.stringify({ event: 'quota_priority', action, provider, requestId, outcome }));
}

/** Creates the priority proxy. The endpoint is resolved per call so configuration changes apply without restart. */
export function createPriorityService(resolve: () => Promise<QuotaEndpoint | null> = () => resolveQuotaEndpoint(),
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
    /** Current rules, configured providers and whether this server may write. */
    async list(): Promise<PriorityList> {
      try { return priorityList(await read({ method: 'priority_list' })); }
      catch (error) { throw error instanceof HubError || error instanceof PriorityError ? error : new HubError('invalid_projection'); }
    },

    /** One audit page, newest first. */
    async audit(before: number | null): Promise<PriorityAudit> {
      try { return priorityAudit(await read({ method: 'priority_audit', limit: PRIORITY_AUDIT_LIMIT, ...(before === null ? {} : { before }) })); }
      catch (error) { throw error instanceof HubError || error instanceof PriorityError ? error : new HubError('invalid_projection'); }
    },

    /** Sends one owner action with a fresh request ID. A lost reply is resent once with the same ID, as Agent Quota requires. */
    async write(input: PriorityWrite): Promise<PriorityOutcome> {
      const request_id = newId();
      const request = input.action === 'clear'
        ? { version: 1, method: 'priority_clear', provider: input.provider, expected_revision: input.expected_revision, request_id }
        : { version: 1, method: 'priority_set', provider: input.provider, ...(input.excluded ? { excluded: true } : { multiplier: input.multiplier }),
          expiry: input.expiry, ...(input.reason === null ? {} : { reason: input.reason }), expected_revision: input.expected_revision, request_id };
      const endpoint = await resolve();
      if (!endpoint) { audit(input.action, input.provider, request_id, 'not_sent'); throw new HubError('source_unavailable'); }
      let reply: unknown;
      for (let attempt = 0; ; attempt++) {
        try { reply = await exchange(endpoint, request, timeoutMs); break; }
        catch (error) {
          const failure = error instanceof QuotaRedeemError ? error.failure : 'uncertain';
          // Nothing reached Quota on the first try: safe to report as unavailable. Later, the first send may have applied.
          if (failure === 'not_sent' && attempt === 0) { audit(input.action, input.provider, request_id, 'not_sent'); throw new HubError('source_unavailable'); }
          if (failure === 'forbidden') { audit(input.action, input.provider, request_id, 'forbidden'); throw new PriorityError('unauthorized'); }
          if (attempt >= 1) { audit(input.action, input.provider, request_id, 'outcome_unknown'); throw new PriorityError('outcome_unknown'); }
        }
      }
      let body: unknown;
      try { body = result(reply); } catch (error) {
        audit(input.action, input.provider, request_id, error instanceof PriorityError || error instanceof HubError ? error.code : 'invalid');
        throw error;
      }
      let outcome: PriorityOutcome;
      try {
        const status = (body as { status?: unknown } | null)?.status;
        outcome = status === 'conflict' ? { kind: 'conflict', value: priorityConflict(body) } : { kind: 'applied', value: priorityApplied(body) };
      } catch { audit(input.action, input.provider, request_id, 'invalid_projection'); throw new HubError('invalid_projection'); }
      if (outcome.value.request_id !== request_id || outcome.value.provider !== input.provider) {
        audit(input.action, input.provider, request_id, 'invalid_projection');
        throw new HubError('invalid_projection');
      }
      audit(input.action, input.provider, request_id, outcome.kind + ':' + outcome.value.priority_revision);
      return outcome;
    },
  };
}

/** Priority capability injected into the HTTP handler. */
export type PriorityService = ReturnType<typeof createPriorityService>;
