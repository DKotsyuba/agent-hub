/** Browser-safe client for the owner priority controls proxied to Agent Quota. */
import { PRIORITY_HEADER, PRIORITY_HEADER_VALUE, PRIORITY_PATH, apiError, priorityApplied, priorityAudit, priorityConflict, priorityList } from '../../domain/src/index.ts';
import type { PriorityApplied, PriorityAudit, PriorityConflict, PriorityList, PriorityWrite } from '../../domain/src/index.ts';
import { HubHttpError } from './index.ts';
import type { HubOptions } from './index.ts';

export type { PriorityApplied, PriorityAudit, PriorityAuditEntry, PriorityConflict, PriorityList, PriorityRule, PriorityWrite } from '../../domain/src/index.ts';

/** Outcome of one owner write: applied, or refused by a stale revision so the caller refreshes and lets the owner retry. */
export type PriorityWriteResult = { kind: 'applied'; value: PriorityApplied } | { kind: 'conflict'; value: PriorityConflict };

/** Creates the priority transport. A POST is never retried here; the server resends a lost Quota reply itself. */
export function createPriorityClient(options: HubOptions = {}) {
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
    /** Current rules, providers and whether the Hub may write. */
    list(signal?: AbortSignal): Promise<PriorityList> { return read(PRIORITY_PATH, priorityList, signal); },
    /** One audit page, newest first; `before` is the previous page's `next_before`. */
    audit(before: number | null = null, signal?: AbortSignal): Promise<PriorityAudit> {
      return read(PRIORITY_PATH + '/audit' + (before === null ? '' : '?before=' + before), priorityAudit, signal);
    },
    /** Sends one owner action. The server generates the request ID. */
    async write(input: PriorityWrite, signal?: AbortSignal): Promise<PriorityWriteResult> {
      const { action, ...body } = input;
      const response = await send(new URL(PRIORITY_PATH + '/' + action, base), {
        method: 'POST', signal, redirect: 'error', credentials: 'same-origin',
        headers: { Accept: 'application/json', 'Content-Type': 'application/json', [PRIORITY_HEADER]: PRIORITY_HEADER_VALUE },
        body: JSON.stringify(body),
      });
      if (response.ok) return { kind: 'applied', value: priorityApplied(await response.json()) };
      if (response.status === 409) {
        const value = await response.json().catch(() => null);
        if (value && typeof value === 'object' && (value as { status?: unknown }).status === 'conflict') return { kind: 'conflict', value: priorityConflict(value) };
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
