/** Best-effort tab storage for the verified owner token only. */
import { ownerToken, sendSecret, type SecretMetadata } from './secrets-client';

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
    if (token === null || (token.length === 64 && ownerToken.test(token))) return token;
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
  try {
    window.sessionStorage.setItem(storageKey, token);
  } catch {
    // The verified credential can still be used by the current view.
  }
  return rows;
}
