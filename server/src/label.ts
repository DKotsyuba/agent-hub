/**
 * Owner account names: reads and the two writes (`label_set`, `label_clear`) proxied to Agent Quota.
 *
 * Uses the redeem module's endpoint discovery and socket exchange, so the same peer and server uid checks apply.
 * Agent Quota itself decides who may write (`[priority] writer_uids`); the Hub never widens that.
 */
import { LABEL_AUDIT_LIMIT, LABEL_ERROR_STATUS, labelApplied, labelAudit, labelConflict, labelList,
  type LabelApplied, type LabelAudit, type LabelConflict, type LabelErrorCode, type LabelList, type LabelWrite } from '@agent-hub/domain';
import { HubError } from './errors.ts';
import type { QuotaEndpoint } from './redeem.ts';
import { createQuotaControl, type QuotaControlOptions } from './quota-control.ts';

/** A name refusal reported by Agent Quota, or an unknown write outcome, as a public machine code. */
export class LabelError extends Error {
  constructor(readonly code: LabelErrorCode) { super(code); }
}

/** Safe messages for the pass-through name codes. */
const MESSAGES: Record<LabelErrorCode, string> = {
  priority_writes_disabled: 'Name writes are disabled.', unauthorized: 'Action not permitted.',
  unknown_account: 'Unknown account.', request_conflict: 'Request ID already used.',
  storage_error: 'Nothing was stored.', outcome_unknown: 'Write outcome unknown.',
};

/** Error body in the shared `{error}` shape for a name refusal. */
export function labelErrorResponse(error: LabelError, requestId: string): Response {
  return Response.json({ error: { code: error.code, message: MESSAGES[error.code], requestId, retryable: error.code === 'storage_error' } },
    { status: LABEL_ERROR_STATUS[error.code], headers: { 'Cache-Control': 'no-store' } });
}

/** Outcome of one write: applied (HTTP 200) or a stale revision (HTTP 409). */
export type LabelOutcome = { kind: 'applied'; value: LabelApplied } | { kind: 'conflict'; value: LabelConflict };

/** Writes one safe audit line: the account name and outcome, never the submitted label text. */
function audit(action: string, account: string, requestId: string, outcome: string): void {
  console.error(JSON.stringify({ event: 'quota_label', action, account, requestId, outcome }));
}

/** Creates the name proxy. The endpoint is resolved per call so configuration changes apply without restart. */
export function createLabelService(resolve?: () => Promise<QuotaEndpoint | null>, options?: QuotaControlOptions) {
  const quota = createQuotaControl(LabelError, LABEL_ERROR_STATUS, resolve, options);
  return {
    /** Current names, configured accounts and whether this server may write. */
    list(): Promise<LabelList> {
      return quota.read({ method: 'label_list' }, labelList);
    },

    /** One audit page, newest first. */
    audit(before: number | null): Promise<LabelAudit> {
      return quota.read({ method: 'label_audit', limit: LABEL_AUDIT_LIMIT, ...(before === null ? {} : { before }) }, labelAudit);
    },

    /** Sets or clears the requested account's name and verifies the returned request and account. */
    write(input: LabelWrite): Promise<LabelOutcome> {
      const base = { account: input.account, expected_revision: input.expected_revision };
      const request = input.action === 'clear' ? { method: 'label_clear', ...base } : { method: 'label_set', ...base, label: input.label };
      return quota.write(request, (id, outcome) => audit(input.action, input.account, id, outcome), (body, id) => {
        const status = (body as { status?: unknown } | null)?.status;
        const outcome: LabelOutcome = status === 'conflict' ? { kind: 'conflict', value: labelConflict(body) } : { kind: 'applied', value: labelApplied(body) };
        if (outcome.value.request_id !== id || outcome.value.account !== input.account) throw new HubError('invalid_projection');
        return { outcome, revision: outcome.value.label_revision };
      });
    },
  };
}

/** Name capability injected into the HTTP handler. */
export type LabelService = ReturnType<typeof createLabelService>;
