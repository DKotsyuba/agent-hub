/** Best-effort tab storage for the verified owner token or opaque vault session. */
import { isHex32, sendSecret, SecretsError, type SecretMetadata } from './secrets-client';
import { sendVault, type VaultStatus } from './secrets-vault-client';

const storageKey = 'agent-hub-secrets-token';

/** Removes the saved credential when browser storage is available. */
export function forgetSecretsTabToken(): void {
  try {
    window.sessionStorage.removeItem(storageKey);
  } catch {
    // The browser may deny access to storage.
  }
}

/** Reads an exact-format candidate and discards malformed cache entries. */
export function readSecretsTabToken(): string | null {
  try {
    const token = window.sessionStorage.getItem(storageKey);
    if (token === null || isHex32(token)) return token;
    forgetSecretsTabToken();
  } catch {
    // Manual unlock remains available without storage.
  }
  return null;
}

/** Returns verified rows and saves the token only while the list request is still active. */
export async function verifySecretsTabToken(token: string, signal: AbortSignal): Promise<SecretMetadata[] | null> {
  const rows = await sendSecret(token, { op: 'list' }, signal);
  if (signal.aborted) return null;
  rememberSecretsTabToken(token);
  return rows;
}

/** Stores a credential only after Hub has validated or issued it. */
export function rememberSecretsTabToken(token: string): void {
  try {
    window.sessionStorage.setItem(storageKey, token);
  } catch {
    // The verified credential can still be used by the current view.
  }
}

/** Rechecks public state, then verifies access without saving credentials or replacing inventory. */
export async function revalidateSecretsTab(mode: VaultStatus['mode'], token: string, signal: AbortSignal): Promise<'valid' | 'expired' | VaultStatus> {
  const status = await sendVault({ op: 'vault_status' }, signal);
  signal.throwIfAborted();
  if (status.mode !== mode || status.locked) return status;
  try {
    await sendSecret(token, { op: 'list' }, signal);
    signal.throwIfAborted();
    return 'valid';
  } catch (failure) {
    signal.throwIfAborted();
    if (failure instanceof SecretsError && (failure.code === 'unauthorized' || failure.code === 'forbidden')) return 'expired';
    throw failure;
  }
}
