/** WebAuthn PRF and WebCrypto derivation for the Agent Secrets vault. */
import { vaultHex } from './secrets-vault-client';

/** UTF-8 protocol constants for v1. Changing any value strands enrolled passkeys. */
const prfInput = 'agent-hub:agent-secrets:vault-prf:v1';
const hkdfSalt = 'agent-hub:agent-secrets:vault-hkdf-salt:v1';
const hkdfInfo = 'agent-hub:agent-secrets:vault-unlock-key:v1';
const utf8 = new TextEncoder();

/** Failure categories safe to localize without including browser or credential details. */
export class PasskeyError extends Error {
  constructor(readonly code: 'passkey_unavailable' | 'passkey_cancelled' | 'passkey_prf' | 'passkey_selection') { super(code); }
}

/** Requires a browser secure context with WebCrypto, including trusted localhost. */
export function secureVaultContext(): boolean {
  return globalThis.isSecureContext === true && !!globalThis.crypto?.subtle;
}

/** Tests API availability without prompting or treating platform-only support as required. */
export function canUsePasskeys(): boolean {
  return secureVaultContext() && typeof globalThis.PublicKeyCredential === 'function'
    && typeof globalThis.navigator?.credentials?.create === 'function'
    && typeof globalThis.navigator?.credentials?.get === 'function';
}

/** Returns the exact lowercase wire encoding of a byte sequence. */
function hex(bytes: Uint8Array): string {
  return Array.from(bytes, byte => byte.toString(16).padStart(2, '0')).join('');
}

/** Creates an independently generated 32-byte recovery code for a single draft. */
export function newRecoveryCode(): string {
  const bytes = crypto.getRandomValues(new Uint8Array(32));
  const code = hex(bytes);
  bytes.fill(0);
  return code;
}

/** Runs a native prompt and returns only a public-key credential from a live request. */
async function promptCredential(get: () => Promise<Credential | null>, signal: AbortSignal): Promise<PublicKeyCredential> {
  signal.throwIfAborted();
  try {
    const credential = await get();
    signal.throwIfAborted();
    if (credential instanceof PublicKeyCredential && credential.rawId.byteLength > 0) return credential;
  } catch {
    signal.throwIfAborted();
  }
  throw new PasskeyError('passkey_cancelled');
}

/** Identifies the new credential in both a constrained assertion and the browser's account picker. */
export type NewVaultPasskey = { rawId: ArrayBuffer; name: string };

/** Creates a discoverable credential on this Hub hostname, with a unique user handle per enrollment. */
export async function createVaultPasskey(signal: AbortSignal): Promise<NewVaultPasskey> {
  if (!canUsePasskeys()) throw new PasskeyError('passkey_unavailable');
  const handle = crypto.getRandomValues(new Uint8Array(32));
  const name = 'Agent Secrets · ' + hex(handle.subarray(0, 4));
  const credential = await promptCredential(() => navigator.credentials.create({
    signal,
    publicKey: {
      challenge: crypto.getRandomValues(new Uint8Array(32)),
      rp: { name: 'Agent Hub' },
      user: {
        id: handle,
        name,
        displayName: name,
      },
      pubKeyCredParams: [{ type: 'public-key', alg: -7 }, { type: 'public-key', alg: -257 }],
      authenticatorSelection: { residentKey: 'required', requireResidentKey: true, userVerification: 'required' },
      attestation: 'none',
      timeout: 60_000,
      extensions: { prf: {} },
    },
  }), signal);
  return { rawId: credential.rawId, name };
}

/** Runs one PRF assertion. Enrollment limits the assertion to the freshly created credential. */
export async function readVaultPasskey(signal: AbortSignal, rawId?: ArrayBuffer): Promise<{ id: string; key: string }> {
  if (!canUsePasskeys()) throw new PasskeyError('passkey_unavailable');
  const credential = await promptCredential(() => navigator.credentials.get({
    signal,
    publicKey: {
      challenge: crypto.getRandomValues(new Uint8Array(32)),
      userVerification: 'required',
      timeout: 60_000,
      ...(rawId && { allowCredentials: [{ type: 'public-key', id: rawId }] }),
      extensions: { prf: { eval: { first: utf8.encode(prfInput) } } },
    },
  }), signal);
  if (rawId) {
    const expected = new Uint8Array(rawId);
    const received = new Uint8Array(credential.rawId);
    if (received.length !== expected.length || received.some((byte, i) => byte !== expected[i])) {
      throw new PasskeyError('passkey_prf');
    }
  }
  const first = credential.getClientExtensionResults().prf?.results?.first;
  if (!(first instanceof ArrayBuffer) || first.byteLength !== 32) throw new PasskeyError('passkey_prf');
  const prf = new Uint8Array(first);
  try {
    const material = await crypto.subtle.importKey('raw', prf, 'HKDF', false, ['deriveBits']);
    signal.throwIfAborted();
    const bits = new Uint8Array(await crypto.subtle.deriveBits({
      name: 'HKDF', hash: 'SHA-256', salt: utf8.encode(hkdfSalt), info: utf8.encode(hkdfInfo),
    }, material, 256));
    let key: string;
    try {
      signal.throwIfAborted();
      key = hex(bits);
    } finally {
      bits.fill(0);
    }
    const id = hex(new Uint8Array(await crypto.subtle.digest('SHA-256', credential.rawId)));
    signal.throwIfAborted();
    if (!vaultHex(id) || !vaultHex(key) || id === key) throw new PasskeyError('passkey_prf');
    return { id, key };
  } finally {
    prf.fill(0);
  }
}

/** Uses the sign-in ceremony to prove the new credential is discoverable and yields the same key. */
export async function confirmVaultPasskey(signal: AbortSignal, first: { id: string; key: string }) {
  const result = await readVaultPasskey(signal);
  if (result.id !== first.id) throw new PasskeyError('passkey_selection');
  if (result.key !== first.key) throw new PasskeyError('passkey_prf');
  return result;
}
