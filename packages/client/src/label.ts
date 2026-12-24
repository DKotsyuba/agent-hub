/** Browser-safe client for the owner account names proxied to Agent Quota. */
import { LABEL_HEADER, LABEL_HEADER_VALUE, LABEL_PATH, apiError, labelApplied, labelAudit, labelConflict, labelList } from '../../domain/src/index.ts';
import type { LabelApplied, LabelAudit, LabelConflict, LabelList, LabelWrite } from '../../domain/src/index.ts';
import { HubHttpError } from './index.ts';
import type { HubOptions } from './index.ts';

export type { LabelApplied, LabelAudit, LabelAuditEntry, LabelConflict, LabelList, LabelObject, LabelWrite } from '../../domain/src/index.ts';

/** Outcome of one owner write: applied, or refused by a stale revision so the caller refreshes and lets the owner retry. */
export type LabelWriteResult = { kind: 'applied'; value: LabelApplied } | { kind: 'conflict'; value: LabelConflict };

/** Creates the account name transport. A POST is never retried here; the server resends a lost Quota reply itself. */
export function createLabelClient(options: HubOptions = {}) {
  const base = options.baseUrl ?? globalThis.location?.origin;
  if (!base) throw new Error('A Hub base URL is required.');
  const send = options.fetch ?? globalThis.fetch.bind(globalThis);

  /** Throws the safe machine error of a refused request. */
  async function refuse(response: Response): Promise<never> {
    const parsed = await response.json().then(value => apiError(value).error).catch(() => null);
    throw new HubHttpError(parsed?.code ?? 'http_error', response.status, parsed?.retryable);
  }

  /** Reads one JSON route. */
  async function read<T>(path: string, decode: (value: unknown) => T, signal?: AbortSignal): Promise<T> {
    const response = await send(new URL(path, base), { method: 'GET', signal, redirect: 'error', headers: { Accept: 'application/json' } });
    return response.ok ? decode(await response.json()) : refuse(response);
  }

  return {
    /** Current names, accounts and whether the Hub may write. */
    list(signal?: AbortSignal): Promise<LabelList> { return read(LABEL_PATH, labelList, signal); },
    /** One audit page, newest first; `before` is the previous page's `next_before`. */
    audit(before: number | null = null, signal?: AbortSignal): Promise<LabelAudit> {
      return read(LABEL_PATH + '/audit' + (before === null ? '' : '?before=' + before), labelAudit, signal);
    },
    /** Sends one owner action. The server generates the request ID. */
    async write(input: LabelWrite, signal?: AbortSignal): Promise<LabelWriteResult> {
      const { action, ...body } = input;
      const response = await send(new URL(LABEL_PATH + '/' + action, base), {
        method: 'POST', signal, redirect: 'error', credentials: 'same-origin',
        headers: { Accept: 'application/json', 'Content-Type': 'application/json', [LABEL_HEADER]: LABEL_HEADER_VALUE },
        body: JSON.stringify(body),
      });
      if (response.ok) return { kind: 'applied', value: labelApplied(await response.json()) };
      if (response.status === 409) {
        const value = await response.json().catch(() => null);
        if (value && typeof value === 'object' && (value as { status?: unknown }).status === 'conflict') return { kind: 'conflict', value: labelConflict(value) };
        throw new HubHttpError(apiErrorCode(value) ?? 'http_error', 409);
      }
      return refuse(response);
    },
  };
}

/** Machine code of an error body, when it has one. */
function apiErrorCode(value: unknown): string | null {
  try { return apiError(value).error.code; } catch { return null; }
}
