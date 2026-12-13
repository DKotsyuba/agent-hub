/**
 * Browser-safe client for the Memory duplicates semantic check: the read that carries the authorization-gated `canStart` flag
 * and the latest completed check with optional combined support and per-corpus history, and the single guarded POST that starts one check after an explicit user action.
 *
 * The shared decoder requires `canStart` and `lastCompleted`. A Hub that predates them omits both, so the read normalizes a
 * missing `canStart` to false and a missing `lastCompleted` to null before the shared validation (read-only, never startable);
 * an explicit malformed value is still rejected.
 */
import {
  API_PREFIX, API_RESPONSES, API_ROUTES, DUPLICATE_CHECK_START_HEADER, DUPLICATE_CHECK_START_HEADER_VALUE, DUPLICATE_CHECK_START_PATH,
  apiError, duplicateCheckStarted, parseApiRequest,
} from '../../domain/src/index.ts';
import type { ApiResponse, DuplicateCheckStarted, DuplicateCheckCorpus, MemoryDuplicateCheck } from '../../domain/src/index.ts';
import { HubHttpError } from './index.ts';
import type { HubOptions } from './index.ts';

/** The check read of the page: the shared view with start eligibility and optional combined-check metadata. */
export type DuplicateCheckView = MemoryDuplicateCheck;

/** A check read in the shared response envelope. */
export type DuplicateCheckRead = ApiResponse<'memoryDuplicateCheck'>;

/** Fills the two fields an older Hub omits (`canStart: false`, `lastCompleted: null`); anything else, including malformed explicit values, is left for the shared decoder. */
export function normalizeDuplicateCheck(raw: unknown): unknown {
  if (!raw || typeof raw !== 'object' || Array.isArray(raw)) return raw;
  const envelope = raw as Record<string, unknown>;
  const data = envelope.data;
  if (!data || typeof data !== 'object' || Array.isArray(data)) return raw;
  const fields = data as Record<string, unknown>;
  return { ...envelope, data: {
    ...fields,
    canStart: Object.hasOwn(fields, 'canStart') ? fields.canStart : false,
    lastCompleted: Object.hasOwn(fields, 'lastCompleted') ? fields.lastCompleted : null,
  } };
}

/** Decodes a check response after normalizing the fields an older Hub omits. */
export function decodeDuplicateCheckRead(raw: unknown): DuplicateCheckRead {
  return API_RESPONSES.memoryDuplicateCheck(normalizeDuplicateCheck(raw));
}

/** Query of a check read. */
export interface DuplicateCheckQuery { workspace: string; label?: string | null; after?: string | null }

/** Creates the duplicates check transport. A POST is never retried here: the caller owns the one request. */
export function createDuplicatesClient(options: HubOptions = {}) {
  const base = options.baseUrl ?? globalThis.location?.origin;
  if (!base) throw new Error('A Hub base URL is required.');
  const send = options.fetch ?? globalThis.fetch.bind(globalThis);

  /** Turns a refusal into the Hub's machine code and status. */
  async function refusal(response: Response): Promise<HubHttpError> {
    const parsed = await response.json().then(value => apiError(value).error).catch(() => null);
    return new HubHttpError(parsed?.code ?? 'http_error', response.status, parsed?.retryable);
  }

  return {
    /** Reads the latest check, start eligibility and available history; transport failures read as `network_unavailable`. */
    async check(query: DuplicateCheckQuery, signal?: AbortSignal): Promise<DuplicateCheckRead> {
      const url = new URL(API_PREFIX + API_ROUTES.memoryDuplicateCheck, base);
      url.searchParams.set('workspace', query.workspace);
      if (query.label) url.searchParams.set('label', query.label);
      if (query.after) url.searchParams.set('after', query.after);
      if (parseApiRequest(url)?.route !== 'memoryDuplicateCheck') throw new Error('Invalid Hub route.');
      let response: Response;
      try { response = await send(url, { method: 'GET', signal, headers: { Accept: 'application/json' }, redirect: 'error' }); }
      catch (error) {
        if (signal?.aborted) throw error;
        throw new HubHttpError('network_unavailable', 0);
      }
      if (!response.ok) throw await refusal(response);
      return decodeDuplicateCheckRead(await response.json());
    },
    /**
     * Starts one check covering a single corpus or both in a workspace and returns the accepted 202 `{workspace, corpus, check}`. The request is
     * same-origin, carries the proof header and is sent once. A transport failure, or an accepted reply that does not decode,
     * is left to the caller as a non-HTTP error: the check may or may not have started.
     */
    async start(workspace: string, corpus: DuplicateCheckCorpus, signal?: AbortSignal): Promise<DuplicateCheckStarted> {
      const response = await send(new URL(DUPLICATE_CHECK_START_PATH, base), {
        method: 'POST', signal, redirect: 'error', credentials: 'same-origin',
        headers: { Accept: 'application/json', 'Content-Type': 'application/json', [DUPLICATE_CHECK_START_HEADER]: DUPLICATE_CHECK_START_HEADER_VALUE },
        body: JSON.stringify({ workspace, corpus }),
      });
      if (!response.ok) throw await refusal(response);
      return duplicateCheckStarted(await response.json());
    },
  };
}
