/** Browser-only owner protocol for the Secrets endpoint. */
import { SECRETS_DOMAIN_LIMIT, isSecretsDomain, isSecretsDomainRule } from '@agent-hub/domain';

/** Owner inventory metadata without endpoint fields. Timestamps are Unix seconds. */
export type SecretMetadata = {
  name: string;
  description: string;
  project: string | null;
  mode: 'protected' | 'trusted';
  uids: number[];
  expires_at: number | null;
  revision: number;
  /** Allowed hosts and body substitution. Both are absent when the producer predates allowed domains. */
  domains?: string[];
  body?: boolean;
};

/** A usage record contains no request or response content. */
export type SecretAudit = {
  at: number; uid: number; op: string; name: string | null; ok: boolean;
  /** Use records add the destination, a refusal code and the number of identical records it stands for. */
  domain?: string; reason?: string; count?: number;
};

/** Operations that may alter secret state after an explicit submit. */
export type SecretMutation =
  | ({ op: 'put'; value: string; mode: 'trusted' } & Omit<SecretMetadata, 'mode' | 'revision'>)
  | { op: 'rotate'; name: string; revision: number; value: string }
  | { op: 'grant'; name: string; revision: number; uids: number[] }
  | { op: 'domains'; name: string; revision: number; domains: string[]; body: boolean }
  | { op: 'revoke'; name: string; revision: number };

/** The browser has no wire type for invoking or exporting a secret. */
type OwnerRequest = SecretMutation | { op: 'list' } | { op: 'audit' };

/** UI failures are fixed codes, with no producer text. */
const errorStatus = {
  invalid_request: 400, unauthorized: 401, forbidden: 403, not_found: 404,
  conflict: 409, expired: 410, unavailable: 503,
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

/** Checks required fields and refuses anything beyond them and the listed optional ones. */
function fieldsWithin(value: unknown, required: string, optional: string): value is Record<string, unknown> {
  if (typeof value !== 'object' || value === null) return false;
  const present = optional.split(' ').filter(key => Object.hasOwn(value, key));
  return record(value, [required, ...present].join(' '));
}

/** A bounded list of unique allowed hosts. */
function domainList(value: unknown): value is string[] {
  return Array.isArray(value) && value.length <= SECRETS_DOMAIN_LIMIT && new Set(value).size === value.length
    && value.every(host => typeof host === 'string' && isSecretsDomainRule(host));
}

/** Validates inventory metadata and discards legacy endpoint fields before it enters view state. */
function metadata(value: unknown): SecretMetadata | null {
  if (!fieldsWithin(value, 'name description project mode uids expires_at revision', 'url method domains body')) return null;
  const { name, description, project, mode, uids, expires_at, revision, url, method, domains, body } = value;
  const destinations = Object.hasOwn(value, 'domains');
  if (typeof name !== 'string' || !secretName.test(name)
    || typeof description !== 'string' || project !== null && typeof project !== 'string'
    || mode !== 'trusted' && mode !== 'protected'
    || url != null && (mode !== 'protected' || typeof url !== 'string')
    || method != null && (mode !== 'protected' || method !== 'POST' && method !== 'GET')
    || !Array.isArray(uids) || uids.length > 64 || !uids.every(uid)
    || expires_at !== null && !unixSeconds(expires_at) || !unsigned(revision)
    || destinations !== Object.hasOwn(value, 'body')
    || destinations && (!domainList(domains) || typeof body !== 'boolean')) return null;
  return { name, description, project, mode, uids, expires_at, revision,
    ...(destinations && { domains: domains as string[], body: body as boolean }) };
}

/** Checks a usage record before allowing it into view state. */
function audit(value: unknown): value is SecretAudit {
  return fieldsWithin(value, 'at uid op name ok', 'domain reason count') && unixSeconds(value.at) && uid(value.uid)
    && typeof value.op === 'string' && (value.name === null || typeof value.name === 'string' && secretName.test(value.name))
    && typeof value.ok === 'boolean'
    && (value.domain === undefined || typeof value.domain === 'string' && isSecretsDomain(value.domain))
    && (value.reason === undefined || typeof value.reason === 'string' && /^[a-z][a-z_]{0,63}$/.test(value.reason))
    && (value.count === undefined || unsigned(value.count));
}

/** Whether the producer accepts allowed domains. An empty inventory reveals nothing, so the last answer stands. */
export function domainSupport(rows: readonly SecretMetadata[], previous: boolean): boolean {
  return rows.length ? rows.every(row => row.domains !== undefined) : previous;
}

/** One reason the entered hosts cannot be saved, with the offending entry and its usable host name. */
export type DomainProblem = { message: string; entry?: string; suggestion?: string };

/** Explains why one entry is not an allowed host. */
function domainProblem(entry: string): DomainProblem {
  const bare = entry.replace(/^[a-z][a-z0-9+.-]*:\/\//i, '').split(/[/?#]/)[0].replace(/^.*@/, '').replace(/:\d*$/, '')
    .replace(/\.$/, '').toLowerCase();
  const message = /^\[|:[^/]*:|^(?:[a-z]+:\/\/)?\d+(?:\.\d+){3}(?::|\/|$)/i.test(entry) ? 'IP addresses are not allowed. Enter a host name.'
    : entry.includes('://') ? 'Enter only the host name, without a scheme or path.'
    : /[/?#@]/.test(entry) ? 'Enter only the host name, without a path or user name.'
    : entry.includes(':') ? 'Enter only the host name, without a port.'
    : /[^\x21-\x7e]/.test(entry) ? 'Use the punycode (xn--) form of an international host name.'
    : entry !== entry.toLowerCase() ? 'Use lowercase letters only.'
    : entry.endsWith('.') ? 'Remove the final dot.'
    : entry.includes('*') ? 'A wildcard works only as the whole first part before a name with a dot, as in *.example.com.'
    : !entry.includes('.') ? 'A host name needs at least one dot, as in api.example.com.'
    : 'This is not a valid host name.';
  return { message, entry, ...(bare !== entry && isSecretsDomainRule(bare) && { suggestion: bare }) };
}

/** Parses hosts separated by lines, spaces or commas. Reports the first problem and changes no entry. */
export function secretDomains(text: string): { domains: string[] } | { problem: DomainProblem } {
  const domains = text.split(/[\s,]+/).filter(Boolean);
  const invalid = domains.find(entry => !isSecretsDomainRule(entry));
  if (invalid !== undefined) return { problem: domainProblem(invalid) };
  const repeated = domains.find((entry, index) => domains.indexOf(entry) !== index);
  if (repeated !== undefined) return { problem: { message: 'This host is listed twice.', entry: repeated } };
  if (domains.length > SECRETS_DOMAIN_LIMIT) return { problem: { message: 'Enter at most 32 hosts.' } };
  return { domains };
}

/** Parses separated decimal UIDs and merges opt-in choices without duplicates. */
export function secretGrants(text: string, selected: readonly number[] = []): number[] | null {
  const parts = text.trim().split(/[\s,]+/).filter(Boolean);
  if (!parts.every(part => /^\d+$/.test(part))) return null;
  const grants = [...new Set([...parts.map(Number), ...selected])];
  return grants.length <= 64 && grants.every(uid) ? grants : null;
}

/** Accepts 1–8192 UTF-8 bytes with no control characters. */
export function validSecretValue(value: string): boolean {
  return !!value && value.length <= 8192 && !/\p{Cc}/u.test(value) && new TextEncoder().encode(value).length <= 8192;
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
  if (!['list', 'audit', 'put', 'rotate', 'grant', 'domains', 'revoke'].includes(request.op)) throw new SecretsError('invalid_request');
  const data = await postSecrets(request, token, signal);
  if (request.op === 'list') {
    if (Array.isArray(data)) {
      const rows = data.map(metadata);
      if (rows.every(row => row !== null)) return rows;
    }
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
