/** Browser-only owner protocol for the Secrets endpoint. */

/** Metadata returned for a stored secret. Timestamps are Unix seconds. */
export type SecretMetadata = {
  name: string;
  description: string;
  project: string | null;
  mode: 'protected' | 'trusted';
  url: string | null;
  method: 'POST' | 'GET' | null;
  uids: number[];
  expires_at: number | null;
  revision: number;
};

/** A usage record contains no request or response content. */
export type SecretAudit = { at: number; uid: number; op: string; name: string | null; ok: boolean };

/** Operations that may alter secret state after an explicit submit. */
export type SecretMutation =
  | ({ op: 'put'; value: string } & Omit<SecretMetadata, 'revision'>)
  | { op: 'rotate'; name: string; revision: number; value: string }
  | { op: 'grant'; name: string; revision: number; uids: number[] }
  | { op: 'revoke'; name: string; revision: number };

/** The browser has no wire type for invoking or exporting a secret. */
type OwnerRequest = SecretMutation | { op: 'list' } | { op: 'audit' };

/** UI failures are fixed codes, with no producer text. */
const errorStatus = {
  invalid_request: 400, unauthorized: 401, forbidden: 403, not_found: 404,
  conflict: 409, expired: 410, upstream: 502, unavailable: 503,
} as const;

/** A failure safe to display through a local translation. */
export type SecretError = keyof typeof errorStatus | 'invalid_reply' | 'offline';

/** Errors carry only a fixed code. */
export class SecretsError extends Error {
  constructor(readonly code: SecretError) { super(code); }
}

/** A globally unique service identifier. */
export const secretName = /^[A-Z][A-Z0-9_]{0,63}$/;

/** Shape of the owner token accepted by Hub. */
export const ownerToken = /^[a-f0-9]{64}$/;

/** Validates exact lowercase hexadecimal encoding of 32 bytes. */
export function isHex32(value: unknown): value is string {
  return typeof value === 'string' && value.length === 64 && ownerToken.test(value);
}

/** Checks exact fields before allowing data into view state. */
export function record(value: unknown, fields: string): value is Record<string, unknown> {
  const keys = fields.split(' ');
  return typeof value === 'object' && value !== null && Object.keys(value).length === keys.length
    && keys.every(key => Object.hasOwn(value, key));
}

/** Accepts integers that the browser can send back without rounding. */
function unsigned(value: unknown, max = Number.MAX_SAFE_INTEGER): value is number {
  return typeof value === 'number' && Number.isSafeInteger(value) && value >= 0 && value <= max;
}

/** Validates the range of a Linux UID. */
function uid(value: unknown): value is number {
  return unsigned(value, 0xffff_fffe);
}

/** Allows only timestamps representable by Date. */
function unixSeconds(value: unknown): value is number {
  return unsigned(value, 8_640_000_000_000);
}

/** Checks a complete metadata row with no value field. */
function metadata(value: unknown): value is SecretMetadata {
  return record(value, 'name description project mode url method uids expires_at revision')
    && typeof value.name === 'string' && secretName.test(value.name)
    && typeof value.description === 'string' && (value.project === null || typeof value.project === 'string')
    && (value.mode === 'trusted' && value.url === null && value.method === null
      || value.mode === 'protected' && typeof value.url === 'string' && (value.method === 'POST' || value.method === 'GET'))
    && Array.isArray(value.uids) && value.uids.length <= 64 && value.uids.every(uid)
    && (value.expires_at === null || unixSeconds(value.expires_at)) && unsigned(value.revision);
}

/** Checks a usage record before allowing it into view state. */
function audit(value: unknown): value is SecretAudit {
  return record(value, 'at uid op name ok') && unixSeconds(value.at) && uid(value.uid)
    && typeof value.op === 'string' && (value.name === null || typeof value.name === 'string' && secretName.test(value.name))
    && typeof value.ok === 'boolean';
}

/** Parses separated decimal UIDs and merges opt-in choices without duplicates. */
export function secretGrants(text: string, selected: readonly number[] = []): number[] | null {
  const parts = text.trim().split(/[\s,]+/).filter(Boolean);
  if (!parts.every(part => /^\d+$/.test(part))) return null;
  const grants = [...new Set([...parts.map(Number), ...selected])];
  return grants.length <= 64 && grants.every(uid) ? grants : null;
}

/** Checks the byte limit and the character rules of the selected mode. */
export function validSecretValue(value: string, mode: SecretMetadata['mode']): boolean {
  if (!value || value.length > 8192) return false;
  if (mode === 'protected') return !/[^!-~]/.test(value);
  return !/\p{Cc}/u.test(value) && new TextEncoder().encode(value).length <= 8192;
}

/** Tests visible endpoint syntax locally. The service checks DNS and the resolved destination. */
export function validSecretDestination(value: string): boolean {
  const match = /^https:\/\/([a-z0-9.-]+)(?::443)?(?=\/|$)/i.exec(value);
  if (!match || /[\s?#\\\p{Cc}]/u.test(value) || new TextEncoder().encode(value).length > 2048) return false;
  const host = match[1].toLowerCase();
  const labels = host.split('.');
  const domain = labels.at(-1) ?? '';
  return host.length <= 253 && labels.length > 1
    && labels.every(label => /^[a-z0-9](?:[a-z0-9-]{0,61}[a-z0-9])?$/.test(label))
    && /^[a-z]/.test(domain)
    && !['local', 'localhost', 'localdomain', 'internal', 'lan', 'invalid', 'test', 'example', 'onion'].includes(domain)
    && host !== 'home.arpa' && !host.endsWith('.home.arpa');
}

/** Reads the owner's secret inventory. */
export function sendSecret(token: string, request: { op: 'list' }, signal: AbortSignal): Promise<SecretMetadata[]>;
/** Reads the owner's usage history. */
export function sendSecret(token: string, request: { op: 'audit' }, signal: AbortSignal): Promise<SecretAudit[]>;
/** Applies one explicit mutation and returns only its name. */
export function sendSecret(token: string, request: SecretMutation, signal: AbortSignal): Promise<{ name: string }>;
/** Sends one guarded same-origin request, treating any 401 or 403 as an access refusal. */
export async function sendSecret(token: string, request: OwnerRequest, signal: AbortSignal) {
  if (!isHex32(token)) throw new SecretsError('unauthorized');
  if (!['list', 'audit', 'put', 'rotate', 'grant', 'revoke'].includes(request.op)) throw new SecretsError('invalid_request');
  const data = await postSecrets(request, token, signal);
  if (request.op === 'list') {
    if (Array.isArray(data) && data.every(metadata)) return data;
  } else if (request.op === 'audit') {
    if (Array.isArray(data) && data.every(audit)) return data;
  } else if (record(data, 'name') && data.name === request.name) {
    return { name: request.name };
  }
  throw new SecretsError('invalid_reply');
}

/** Sends one same-origin POST and validates the reply envelope for both Secrets clients. */
export async function postSecrets(request: object, token: string | null, signal: AbortSignal): Promise<unknown> {
  let response: Response;
  try {
    response = await fetch('/api/v1/secrets', {
      method: 'POST', mode: 'same-origin', credentials: 'same-origin',
      // Hub requires the browser's Origin on POST. strict-origin omits the page path and query.
      cache: 'no-store', redirect: 'error', referrerPolicy: 'strict-origin',
      headers: token === null ? { 'Content-Type': 'application/json' }
        : { 'Content-Type': 'application/json', 'X-Secrets-Token': token },
      body: JSON.stringify(request),
      signal: AbortSignal.any([signal, AbortSignal.timeout(10_000)]),
    });
  } catch {
    throw new SecretsError('offline');
  }
  if (response.status === 401) throw new SecretsError('unauthorized');
  if (response.status === 403) throw new SecretsError('forbidden');
  if (response.status === 503) throw new SecretsError('unavailable');
  const reply: unknown = await response.json().catch(() => null);
  if (record(reply, 'ok error') && reply.ok === false && typeof reply.error === 'string'
      && Object.hasOwn(errorStatus, reply.error)) {
    const code = reply.error as keyof typeof errorStatus;
    if (response.status === errorStatus[code]) throw new SecretsError(code);
  }
  if (response.status === 200 && record(reply, 'ok data') && reply.ok === true) {
    return reply.data;
  }
  throw new SecretsError('invalid_reply');
}
