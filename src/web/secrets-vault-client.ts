/** Browser protocol for the vault lifecycle on the existing same-origin Secrets endpoint. */
import { isHex32, postSecrets, record, SecretsError } from './secrets-client';

/** Public vault state, with no credential or inventory metadata. */
export type VaultStatus = { mode: 'legacy' | 'passkey'; locked: boolean };

/** Unauthenticated lifecycle calls, guarded by Hub's same-origin checks. */
type PublicRequest = { op: 'vault_status' } | { op: 'vault_unlock'; key: string };

/** Session-authenticated lifecycle calls and legacy-token activation. */
export type VaultOwnerRequest =
  | { op: 'vault_activate'; id: string; key: string; recovery: string }
  | { op: 'vault_keys' }
  | { op: 'vault_add'; id: string; key: string }
  | { op: 'vault_remove'; id: string }
  | { op: 'vault_recovery'; recovery: string }
  | { op: 'vault_logout' }
  | { op: 'vault_lock' };

/** Requests with an acknowledgement-only response. */
export type VaultChange = Exclude<VaultOwnerRequest, { op: 'vault_keys' | 'vault_activate' }>;

const zero = '0'.repeat(64);

/** Checks the format of key material and rejects an all-zero value. */
export function vaultHex(value: unknown): value is string {
  return isHex32(value) && value !== zero;
}

/** Checks exact fields and distinct key material before making any request. */
function validRequest(request: PublicRequest | VaultOwnerRequest): boolean {
  switch (request.op) {
    case 'vault_status':
    case 'vault_keys':
    case 'vault_logout':
    case 'vault_lock':
      return record(request, 'op');
    case 'vault_unlock':
      return record(request, 'op key') && vaultHex(request.key);
    case 'vault_activate':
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
/** Activates passkey mode using the verified legacy owner token. */
export function sendVault(request: { op: 'vault_activate'; id: string; key: string; recovery: string }, signal: AbortSignal, token: string): Promise<{ session: string }>;
/** Reads the registered passkey digests using an opaque session. */
export function sendVault(request: { op: 'vault_keys' }, signal: AbortSignal, token: string): Promise<{ ids: string[] }>;
/** Sends one explicit lifecycle change with the current session. */
export function sendVault(request: VaultChange, signal: AbortSignal, token: string): Promise<{ done: true }>;
/** Sends a validated request once and decodes only its matching success shape. */
export async function sendVault(request: PublicRequest | VaultOwnerRequest, signal: AbortSignal, token?: string) {
  const proof = request.op === 'vault_status' || request.op === 'vault_unlock' ? null : token;
  if (proof !== null && !isHex32(proof)) throw new SecretsError('unauthorized');
  if (!validRequest(request)) throw new SecretsError('invalid_request');
  const data = await postSecrets(request, proof, signal);
  switch (request.op) {
    case 'vault_status':
      if (record(data, 'mode locked') && (data.mode === 'legacy' || data.mode === 'passkey')
          && typeof data.locked === 'boolean') return { mode: data.mode, locked: data.locked };
      break;
    case 'vault_unlock':
    case 'vault_activate':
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
