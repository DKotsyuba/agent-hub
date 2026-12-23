/** Owner proof and the one-shot private Unix transport for the Agent Secrets management API. */
import { timingSafeEqual } from 'node:crypto';
import { constants } from 'node:fs';
import { lstat, open, realpath } from 'node:fs/promises';
import { createConnection, type Socket } from 'node:net';
import { isAbsolute, resolve } from 'node:path';
import { SECRETS_FRAME_LIMIT, SECRETS_SUCCESSES, type SecretsRequest } from '@agent-hub/domain';
import { checkedSocket } from './redeem.ts';

/** Local endpoint and optional Hub-owned token file for legacy access and activation. */
export interface SecretsConfig {
  socket: string;
  uid: number;
  tokenFile?: string;
}

/** Maps exact producer and Hub error codes to HTTP statuses. */
export const SECRETS_ERRORS = {
  invalid_request: 400, forbidden: 403, not_found: 404, conflict: 409,
  unavailable: 503, expired: 410, unauthorized: 401,
} as const;

/** Safe management error. Hub generates unauthorized and the daemon can deny access with forbidden. */
export type SecretsError = keyof typeof SECRETS_ERRORS;

/** Requires a Linux socket and peer UID. A configured legacy token path must be absolute and canonical. */
export function secretsConfig(env: NodeJS.ProcessEnv = process.env): SecretsConfig | undefined {
  const { AGENT_HUB_SECRETS_SOCKET: socket, AGENT_HUB_SECRETS_SERVER_UID: serverUid,
    AGENT_HUB_SECRETS_TOKEN_FILE: tokenFile } = env;
  if (process.platform !== 'linux' || !socket || !serverUid || !isAbsolute(socket)
    || (tokenFile !== undefined && (!isAbsolute(tokenFile) || resolve(tokenFile) !== tokenFile))
    || /^(?:0|[1-9][0-9]{0,9})$/.exec(serverUid)?.[0] !== serverUid) return;
  const uid = Number(serverUid);
  if (uid <= 0xffff_fffe) return { socket, uid, tokenFile };
}

/** Returns null only for a verified legacy match. Reopen on each attempt to respect file replacement. */
async function checkLegacyToken({ tokenFile }: SecretsConfig, proof: string): Promise<SecretsError | null> {
  if (!tokenFile) return 'unavailable';
  const bytes = Buffer.alloc(66);
  try {
    if (await realpath(tokenFile) !== tokenFile) return 'unavailable';
    const file = await open(tokenFile, constants.O_RDONLY | constants.O_NOFOLLOW | constants.O_NONBLOCK);
    try {
      const stat = await file.stat();
      if (!stat.isFile() || stat.uid !== process.geteuid?.() || (stat.mode & 0o7777) !== 0o600
        || (stat.size !== 64 && stat.size !== 65)) return 'unavailable';
      const { bytesRead } = await file.read(bytes, 0, bytes.length, 0);
      const expected = bytes.subarray(0, 64);
      if (bytesRead !== stat.size || (bytesRead === 65 && bytes[64] !== 10)
        || !/^[0-9a-f]{64}$/.test(expected.toString('latin1'))) return 'unavailable';
      return timingSafeEqual(expected, Buffer.from(proof, 'ascii')) ? null : 'unauthorized';
    } finally { await file.close(); }
  } catch {
    return 'unavailable';
  } finally { bytes.fill(0); }
}

/** Builds one bounded daemon frame. Normalizes create to explicit trusted mode. The daemon checks proofs and vault state. */
export async function prepareSecretsFrame(config: SecretsConfig, input: SecretsRequest, proof: string | null):
  Promise<{ frame: string } | { error: SecretsError }> {
  let wire;
  if (input.op === 'vault_status' || input.op === 'vault_unlock') {
    wire = input;
  } else if (input.op === 'vault_pair') {
    if (proof !== null) return { error: 'invalid_request' };
    wire = input;
  } else if (input.op === 'vault_setup') {
    if (proof === null) return { error: 'forbidden' };
    if (!/^[0-9a-f]{64}$/.test(proof) || input.id === proof || input.key === proof || input.recovery === proof) {
      return { error: 'invalid_request' };
    }
    wire = { ...input, ticket: proof };
  } else {
    if (proof === null || !/^[0-9a-f]{64}$/.test(proof)) return { error: 'unauthorized' };
    switch (input.op) {
      case 'vault_activate': {
        const error = await checkLegacyToken(config, proof);
        if (error) return { error };
        // The retiring owner token must never become a public identifier or a vault key.
        if (input.id === proof || input.key === proof || input.recovery === proof) return { error: 'invalid_request' };
        wire = input;
        break;
      }
      case 'vault_keys': case 'vault_add': case 'vault_remove': case 'vault_recovery': case 'vault_logout': case 'vault_lock':
        wire = { ...input, session: proof };
        break;
      case 'list': case 'audit': case 'put': case 'rotate': case 'grant': case 'domains': case 'revoke': {
        // Both credentials have the same shape. A missing file must still allow the daemon to verify a session.
        const session = await checkLegacyToken(config, proof) === null ? null : proof;
        const request = input.op === 'put' ? { ...input, mode: 'trusted' } : input;
        wire = { op: 'hub', session, request };
        break;
      }
      default: return { error: 'invalid_request' };
    }
  }
  const frame = JSON.stringify(wire) + '\n';
  return Buffer.byteLength(frame) <= SECRETS_FRAME_LIMIT ? { frame } : { error: 'invalid_request' };
}

/** Bun FFI operations needed for Linux's credential check. */
interface PeerCredentialFfi {
  ptr(buffer: Uint32Array): number;
  dlopen(
    library: string,
    exports: { getsockopt: { args: ['i32', 'i32', 'i32', 'ptr', 'ptr']; returns: 'i32' } },
  ): { symbols: { getsockopt(fd: number, level: number, option: number, credentials: number, size: number): number } };
}

/** Loads libc only for enabled Secrets calls. The library handle is owned for the life of Hub. */
async function loadPeerUid() {
  const ffiModule = 'bun:ffi';
  const { ptr, dlopen } = await import(ffiModule) as PeerCredentialFfi;
  const libc = dlopen('libc.so.6', { getsockopt: { args: ['i32', 'i32', 'i32', 'ptr', 'ptr'], returns: 'i32' } });
  /** Reads the UID in Linux's SO_PEERCRED result on the connected Bun socket. */
  return (socket: Socket): number | undefined => {
    const fd = (socket as Socket & { _handle?: { fd?: number } })._handle?.fd;
    if (fd === undefined || !Number.isInteger(fd) || fd < 0) return;
    // Linux x86-64: SOL_SOCKET=1, SO_PEERCRED=17, struct ucred is pid/uid/gid (three 32-bit words).
    const credentials = new Uint32Array(3);
    const size = new Uint32Array([credentials.byteLength]);
    if (libc.symbols.getsockopt(fd, 1, 17, ptr(credentials), ptr(size)) === 0 && size[0] === credentials.byteLength) {
      return credentials[1];
    }
  };
}

let peerUid: ReturnType<typeof loadPeerUid> | undefined;

/** Sends one validated UTF-8 frame only after identifying the connected peer. A missing reply can hide a completed write. */
export async function exchangeSecrets(config: SecretsConfig, frame: string, signal: AbortSignal): Promise<unknown> {
  const readUid = await (peerUid ??= loadPeerUid());
  const before = await checkedSocket(config);
  signal.throwIfAborted();
  return new Promise((resolveReply, reject) => {
    const chunks: Buffer[] = [];
    let size = 0;
    let sent = false;
    let settled = false;
    const socket = createConnection({ path: config.socket });
    /** Fails the outstanding exchange on cancellation or interrupted I/O. */
    const stop = () => finish();
    const timeout = setTimeout(stop, 5000);
    timeout.unref();
    /** Closes the connection and settles exactly once, with a producer-independent error on failure. */
    function finish(reply?: { value: unknown }): void {
      if (settled) return;
      settled = true;
      clearTimeout(timeout);
      signal.removeEventListener('abort', stop);
      socket.destroy();
      if (reply) resolveReply(reply.value);
      else reject(new Error('Secrets exchange failed'));
    }
    signal.addEventListener('abort', stop, { once: true });
    socket.once('connect', () => {
      void lstat(config.socket).then(after => {
        if (settled) return;
        if (after.dev !== before.dev || after.ino !== before.ino || readUid(socket) !== config.uid) return stop();
        sent = true;
        socket.write(frame, error => { if (error) stop(); });
      }).catch(stop);
    });
    socket.on('data', (chunk: Buffer) => {
      size += chunk.length;
      if (!sent || size > SECRETS_FRAME_LIMIT) return stop();
      chunks.push(chunk);
    });
    socket.once('end', () => {
      const bytes = Buffer.concat(chunks, size);
      if (!sent || size === 0 || bytes.indexOf(10) !== size - 1) return stop();
      try {
        const text = new TextDecoder('utf-8', { fatal: true, ignoreBOM: true }).decode(bytes.subarray(0, -1));
        finish({ value: JSON.parse(text) });
      } catch { stop(); }
    });
    socket.on('error', stop);
    socket.once('close', stop);
  });
}

/** Checks the exact reply, including mutation names, and refuses enrollment material or tickets echoed as sessions. */
export function decodeSecretsReply(operation: SecretsRequest, reply: unknown, proof: string | null) {
  if (reply && typeof reply === 'object' && !Array.isArray(reply) && Object.hasOwn(reply, 'ok')) {
    const { ok, error } = reply as Record<string, unknown>;
    if (ok === true) {
      try {
        const result = SECRETS_SUCCESSES[operation.op](reply);
        if ('name' in operation) {
          if ('name' in result.data && result.data.name === operation.name) return result;
        } else if ('session' in result.data) {
          const { session } = result.data;
          if (operation.op === 'vault_unlock' && session !== operation.key) return result;
          if ((operation.op === 'vault_activate' || operation.op === 'vault_setup') && session !== operation.key
            && session !== operation.recovery && session !== operation.id
            && (operation.op !== 'vault_setup' || session !== proof)) return result;
        } else return result;
      } catch { /* Treat producer shape violations as unavailable. */ }
    } else if (ok === false && Object.keys(reply).length === 2 && typeof error === 'string'
      && error !== 'unauthorized' && Object.hasOwn(SECRETS_ERRORS, error)) {
      return { ok: false as const, error: error as SecretsError };
    }
  }
  return { ok: false as const, error: 'unavailable' as const };
}
