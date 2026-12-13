/** Shared Agent Quota transport for revisioned owner priority and plan controls. */
import { HubError } from './errors.ts';
import { exchange, QuotaRedeemError, resolveQuotaEndpoint, type QuotaEndpoint } from './redeem.ts';

/** Test seams for the producer deadline and the server-owned idempotency key. */
export interface QuotaControlOptions {
  timeoutMs?: number;
  newId?: () => string;
}

/** Locally classified failures use machine codes also understood by both controls. */
type WriteFailure = 'unauthorized' | 'outcome_unknown';

/** Classifies one producer envelope; refusal codes outside this method's contract fail closed. */
function quotaResult(reply: unknown, refusal: (code: string) => Error | undefined): unknown {
  if (!reply || typeof reply !== 'object' || Array.isArray(reply) || (reply as { version?: unknown }).version !== 1)
    throw new HubError('invalid_projection');
  const fields = reply as Record<string, unknown>;
  if (!('error' in fields)) return fields.result;
  if (fields.error === 'unsupported_method') throw new HubError('unsupported_capability');
  if (fields.error === 'invalid_request') throw new HubError('invalid_request');
  throw (typeof fields.error === 'string' ? refusal(fields.error) : undefined) ?? new HubError('invalid_projection');
}

/** Resolves the endpoint per operation and preserves the exact request across one retry after a lost write reply. */
export function createQuotaControl<Code extends string, Refusal extends Error & { code: Code | WriteFailure }>(
  ErrorClass: new (code: Code | WriteFailure) => Refusal, statuses: Readonly<Record<Code, number>>,
  resolve: () => Promise<QuotaEndpoint | null> = resolveQuotaEndpoint,
  { timeoutMs = 6000, newId = () => crypto.randomUUID() }: QuotaControlOptions = {},
) {
  const refusal = (code: string) => Object.hasOwn(statuses, code) ? new ErrorClass(code as Code) : undefined;

  /** Reads and validates one response, preserving known refusals and hiding producer details. */
  async function read<T>(request: Record<string, unknown>, decode: (body: unknown) => T): Promise<T> {
    try {
      const endpoint = await resolve();
      if (!endpoint) throw new HubError('source_unavailable');
      const reply = await exchange(endpoint, { version: 1, ...request }, timeoutMs).catch(error => {
        throw error instanceof QuotaRedeemError ? new HubError('source_unavailable') : error;
      });
      return decode(quotaResult(reply, refusal));
    } catch (error) {
      throw error instanceof HubError || error instanceof ErrorClass ? error : new HubError('invalid_projection');
    }
  }

  /** Writes one action, audits its safe outcome, and accepts only a decoded, correlated result. */
  async function write<T extends { kind: 'applied' | 'conflict' }>(
    fields: Record<string, unknown>, audit: (requestId: string, outcome: string) => void,
    decode: (body: unknown, requestId: string) => { outcome: T; revision: number },
  ): Promise<T> {
    const request_id = newId();
    const request = { version: 1, ...fields, request_id };
    const endpoint = await resolve();
    if (!endpoint) { audit(request_id, 'not_sent'); throw new HubError('source_unavailable'); }
    let reply: unknown;
    for (let attempt = 0; ; attempt++) {
      try { reply = await exchange(endpoint, request, timeoutMs); break; }
      catch (error) {
        const failure = error instanceof QuotaRedeemError ? error.failure : 'uncertain';
        if (failure === 'not_sent' && attempt === 0) { audit(request_id, 'not_sent'); throw new HubError('source_unavailable'); }
        if (failure === 'forbidden') { audit(request_id, 'forbidden'); throw new ErrorClass('unauthorized'); }
        if (attempt >= 1) { audit(request_id, 'outcome_unknown'); throw new ErrorClass('outcome_unknown'); }
      }
    }
    let body: unknown;
    try { body = quotaResult(reply, refusal); }
    catch (error) {
      audit(request_id, error instanceof HubError || error instanceof ErrorClass ? error.code : 'invalid');
      throw error;
    }
    let decoded;
    try { decoded = decode(body, request_id); }
    catch { audit(request_id, 'invalid_projection'); throw new HubError('invalid_projection'); }
    const { outcome, revision } = decoded;
    audit(request_id, outcome.kind + ':' + revision);
    return outcome;
  }

  return { read, write };
}
