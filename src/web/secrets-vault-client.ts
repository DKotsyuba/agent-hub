/** Browser protocol for the vault lifecycle on the existing same-origin Secrets endpoint. */
import { isHex32, postSecrets, record, SecretsError } from './secrets-client';

/** Public vault state, with no credential or inventory metadata. */
export type VaultStatus = { mode: 'uninitialized' | 'legacy' | 'passkey'; locked: boolean };

/** Unauthenticated lifecycle calls, guarded by Hub's same-origin checks. */
type PublicRequest = { op: 'vault_status' } | { op: 'vault_unlock'; key: string } | { op: 'vault_pair'; code: string };

/** Enrollment material shared by legacy activation and one-time setup. */
export type VaultEnrollment = { id: string; key: string; recovery: string };

/** One-time setup authenticated by the temporary pairing ticket. */
type SetupRequest = { op: 'vault_setup' } & VaultEnrollment;

/** Session-authenticated lifecycle calls and legacy-token activation. */
export type VaultOwnerRequest =
  | ({ op: 'vault_activate' } & VaultEnrollment)
  | { op: 'vault_keys' }
  | { op: 'vault_add'; id: string; key: string }
  | { op: 'vault_remove'; id: string }
  | { op: 'vault_recovery'; recovery: string }
  | { op: 'vault_logout' }
  | { op: 'vault_lock' };

/** Requests with an acknowledgement-only response. */
export type VaultChange = Exclude<VaultOwnerRequest, { op: 'vault_keys' | 'vault_activate' }>;

const zero = '0'.repeat(64);
const pairingHex = /^[a-f0-9]{16}$/;

/** Accepts pasted groups or plain hex and returns the canonical one-time code. */
export function normalizePairingCode(value: string): string | null {
  const code = value.replace(/[\s-]/g, '').toLowerCase();
  return pairingHex.test(code) ? code : null;
}

/** Checks the format of key material and rejects an all-zero value. */
export function vaultHex(value: unknown): value is string {
  return isHex32(value) && value !== zero;
}

/** Checks exact fields and distinct key material before making any request. */
function validRequest(request: PublicRequest | VaultOwnerRequest | SetupRequest): boolean {
  switch (request.op) {
    case 'vault_status':
    case 'vault_keys':
    case 'vault_logout':
    case 'vault_lock':
      return record(request, 'op');
    case 'vault_unlock':
      return record(request, 'op key') && vaultHex(request.key);
    case 'vault_pair':
      return record(request, 'op code') && typeof request.code === 'string'
        && request.code.length === 16 && pairingHex.test(request.code);
    case 'vault_activate':
    case 'vault_setup':
      return record(request, 'op id key recovery') && vaultHex(request.id) && vaultHex(request.key)
        && vaultHex(request.recovery) && new Set([request.id, request.key, request.recovery]).size === 3;
    case 'vault_add':
      return record(request, 'op id key') && vaultHex(request.id) && vaultHex(request.key) && request.id !== request.key;
    case 'vault_remove':
      return record(request, 'op id') && vaultHex(request.id);
    case 'vault_recovery':
      return record(request, 'op recovery') && vaultHex(request.recovery);
    default:
      return false;
  }
}

/** Reads the mode and lock state without a credential header. */
export function sendVault(request: { op: 'vault_status' }, signal: AbortSignal): Promise<VaultStatus>;
/** Unseals the vault and opens one new opaque session. */
export function sendVault(request: { op: 'vault_unlock'; key: string }, signal: AbortSignal): Promise<{ session: string }>;
/** Exchanges a one-time code for a setup-only ticket with a lifetime in seconds. */
export function sendVault(request: { op: 'vault_pair'; code: string }, signal: AbortSignal): Promise<{ ticket: string; expires_in: number }>;
/** Completes enrollment using the temporary ticket as the only proof. */
export function sendVault(request: SetupRequest, signal: AbortSignal, ticket: string): Promise<{ session: string }>;
/** Activates passkey mode using the verified legacy owner token. */
export function sendVault(request: { op: 'vault_activate' } & VaultEnrollment, signal: AbortSignal, token: string): Promise<{ session: string }>;
/** Reads the registered passkey digests using an opaque session. */
export function sendVault(request: { op: 'vault_keys' }, signal: AbortSignal, token: string): Promise<{ ids: string[] }>;
/** Sends one explicit lifecycle change with the current session. */
export function sendVault(request: VaultChange, signal: AbortSignal, token: string): Promise<{ done: true }>;
/** Sends a validated request once and decodes only its matching success shape. */
export async function sendVault(request: PublicRequest | VaultOwnerRequest | SetupRequest, signal: AbortSignal, token?: string) {
  const proof = request.op === 'vault_status' || request.op === 'vault_unlock' || request.op === 'vault_pair' ? null : token;
  if (proof !== null && !isHex32(proof)) throw new SecretsError('unauthorized');
  if (!validRequest(request)) throw new SecretsError('invalid_request');
  const data = await postSecrets(request, proof, signal);
  switch (request.op) {
    case 'vault_status':
      if (record(data, 'mode locked') && (data.mode === 'uninitialized' || data.mode === 'legacy' || data.mode === 'passkey')
          && typeof data.locked === 'boolean') return { mode: data.mode, locked: data.locked };
      break;
    case 'vault_pair':
      if (record(data, 'ticket expires_in') && isHex32(data.ticket) && data.expires_in === 900) {
        return { ticket: data.ticket, expires_in: data.expires_in };
      }
      break;
    case 'vault_unlock':
    case 'vault_activate':
    case 'vault_setup':
      if (record(data, 'session') && vaultHex(data.session)) return { session: data.session };
      break;
    case 'vault_keys':
      if (record(data, 'ids') && Array.isArray(data.ids) && data.ids.length >= 1 && data.ids.length <= 8
          && data.ids.every(vaultHex) && new Set(data.ids).size === data.ids.length) return { ids: data.ids };
      break;
    default:
      if (record(data, 'done') && data.done === true) return { done: true };
  }
  throw new SecretsError('invalid_reply');
}
