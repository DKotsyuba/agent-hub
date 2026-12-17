/**
 * The Hub's only mutating action: redeem one banked Agent Quota reset credit.
 *
 * The native observer stays strictly read-only. This module owns a separate, narrow Quota socket client
 * that can send exactly two operations (`redeem_reset_credit`, `redeem_status`) and nothing else. In the opt-in
 * split mode it first sends one read-only `snapshot` to the protected endpoint and submits only when that fresh
 * reply proves the credit (`snapshotProvesCredit`); the ordinary view (`packages/view-model/src/quota.ts`) is then
 * advisory. Those operations go to that separate protected socket; ordinary Quota reads never do.
 */
import { createConnection } from 'node:net';
import { lstat, readFile } from 'node:fs/promises';
import { dirname, isAbsolute, join, resolve as absolutePath } from 'node:path';
import { redeemRecord, redeemSettled, type RedeemRecord } from '@agent-hub/domain';
import { HubError } from './errors.ts';

/** Largest accepted Quota reply line. A record is a few hundred bytes. */
const REPLY_LIMIT = 64 * 1024;
/** Config files are tiny; the observer applies the same bound. */
const CONFIG_LIMIT = 64 * 1024;
/** Largest accepted snapshot reply, the observer's own bound for a Quota reply. */
const SNAPSHOT_LIMIT = 3 * 1024 * 1024;
/** How long an in-flight, unknown or redeemed attempt blocks a duplicate submission. */
const GUARD_TTL_MS = 10 * 60_000;
/** Bound on remembered records used for status fallback and the double-submit guard. */
const MEMORY_LIMIT = 256;

/** Why a Quota exchange did not produce a record. */
export type QuotaFailure =
  /** Nothing reached Quota: endpoint missing, unsafe identity or connection refused. Safe to retry. */
  | 'not_sent'
  /** The request may have been delivered: write, timeout, truncated or malformed reply. */
  | 'uncertain'
  /** Quota refused the calling uid. */
  | 'forbidden'
  /** Split mode: the protected snapshot did not prove the credit is redeemable, so nothing was sent. */
  | 'not_eligible';

/** A classified Quota exchange failure without producer text. */
export class QuotaRedeemError extends Error {
  constructor(readonly failure: QuotaFailure) { super(failure); }
}

/** The two operations the server may send to Agent Quota. */
export interface QuotaRedeemClient {
  redeem(input: { account: string; credit_id: string; request_id: string }): Promise<RedeemRecord>;
  status(requestId: string): Promise<RedeemRecord>;
}

/** Trusted Quota socket and its service uid. */
export interface QuotaEndpoint { socket: string; uid: number }

/** UID of the default, shared Quota service; a split redeem endpoint must be owned by another account. */
const SHARED_QUOTA_UID = 999;

/** The `quota` section of a connection file, with its optional `redeem` split. */
interface QuotaSection { socket?: unknown; server_uid?: unknown; redeem?: unknown }

/** Where a redeem is sent. `split` marks the protected endpoint of an opt-in `quota.redeem` block. */
export interface RedeemTarget extends QuotaEndpoint { split?: boolean }

/** Reads the first connection file like the observer does and hands its `quota` section to `pick`. */
async function connectionEndpoint<T extends QuotaEndpoint>(env: NodeJS.ProcessEnv, platform: string, pick: (quota: QuotaSection, fallback: QuotaEndpoint | null) => T | null): Promise<T | null> {
  const fallback: QuotaEndpoint | null = platform === 'linux' ? { socket: '/run/agent-quota/quota.sock', uid: SHARED_QUOTA_UID } : null;
  const explicit = env.AGENT_HUB_CONFIG;
  let paths: string[];
  if (explicit !== undefined) {
    if (!isAbsolute(explicit)) return null;
    paths = [explicit];
  } else {
    const home = env.HOME && isAbsolute(env.HOME) ? env.HOME : null;
    const config = env.XDG_CONFIG_HOME && isAbsolute(env.XDG_CONFIG_HOME) ? env.XDG_CONFIG_HOME : home ? join(home, '.config') : null;
    paths = [...(config ? [join(config, 'dev.agent-mcp.hub', 'connections.json')] : []), '/etc/agent-hub/connections.json'];
  }
  for (const path of paths) {
    let bytes: Buffer;
    try { bytes = await readFile(path); } catch (error) {
      if ((error as NodeJS.ErrnoException).code === 'ENOENT' && explicit === undefined) continue;
      return null;
    }
    if (bytes.length > CONFIG_LIMIT) return null;
    try {
      const parsed: unknown = JSON.parse(bytes.toString('utf8'));
      if (!parsed || typeof parsed !== 'object') throw new Error('config');
      const quota: QuotaSection = (parsed as { quota?: QuotaSection | null }).quota ?? {};
      return pick(quota, fallback);
    } catch { /* A malformed config disables the action rather than guessing another endpoint. */ }
    return null;
  }
  return pick({}, fallback);
}

/** A socket and UID given together as an absolute path and a non-negative safe integer. */
function pair(section: QuotaSection): QuotaEndpoint | null {
  const { socket, server_uid } = section;
  return typeof socket === 'string' && isAbsolute(socket) && Number.isSafeInteger(server_uid) && (server_uid as number) >= 0
    ? { socket, uid: server_uid as number } : null;
}

/** The ordinary Quota socket for reads, priority and plan: absent fields mean the Linux default. */
function ordinary(quota: QuotaSection, fallback: QuotaEndpoint | null): QuotaEndpoint | null {
  if (quota.socket === undefined && quota.server_uid === undefined) return fallback;
  return pair(quota);
}

/** Mirrors the observer's connection config: AGENT_HUB_CONFIG, then per-user, then host-wide, then Linux default. */
export async function resolveQuotaEndpoint(env: NodeJS.ProcessEnv = process.env, platform: string = process.platform): Promise<QuotaEndpoint | null> {
  return connectionEndpoint(env, platform, ordinary);
}

/**
 * Endpoint for `redeem_reset_credit` and `redeem_status` only. Without an opt-in `quota.redeem` block it is the
 * ordinary Quota endpoint. With one, it is that separate socket: a nonzero UID other than the shared service
 * UID 999 and other than the ordinary Quota UID, at a normalized path other than the ordinary socket. Anything
 * else, including `null`, disables the action rather than falling back to the ordinary endpoint. A split target
 * carries `split: true`, which makes the client prove eligibility on that socket before every submission.
 */
export async function resolveRedeemEndpoint(env: NodeJS.ProcessEnv = process.env, platform: string = process.platform): Promise<RedeemTarget | null> {
  return connectionEndpoint(env, platform, (quota, fallback) => {
    if (quota.redeem === undefined) return ordinary(quota, fallback);
    // A malformed ordinary endpoint disables the action even when the split itself is well formed.
    const main = ordinary(quota, fallback);
    if (main === null) return null;
    const block = quota.redeem;
    const split = block && typeof block === 'object' ? pair(block as QuotaSection) : null;
    if (!split || split.uid === 0 || split.uid === SHARED_QUOTA_UID || split.uid === main.uid) return null;
    return absolutePath(split.socket) === absolutePath(main.socket) ? null : { ...split, split: true };
  });
}

/**
 * Whether a fresh native v1 `snapshot {accounts:[account]}` reply proves that `creditId` may be redeemed now.
 * The ordinary view is advisory only; this is the authority for a split submission.
 */
export function snapshotProvesCredit(reply: unknown, account: string, creditId: string): boolean {
  if (!reply || typeof reply !== 'object' || Array.isArray(reply)) return false;
  const envelope = reply as Record<string, unknown>;
  const keys = Object.keys(envelope);
  if (envelope.version !== 1 || keys.length !== 2 || ('result' in envelope) === ('error' in envelope)) return false;
  if ('error' in envelope) return false;
  const result = envelope.result as Record<string, unknown> | null;
  if (!result || typeof result !== 'object' || Array.isArray(result) || result.schema_version !== 2 || !Array.isArray(result.accounts)
    || !result.coverage || typeof result.coverage !== 'object') return false;
  // Exactly one row may carry the requested account.
  const rows = result.accounts.filter((row): row is Record<string, unknown> => !!row && typeof row === 'object' && !Array.isArray(row));
  const mine = rows.filter(row => row.account === account);
  if (mine.length !== 1) return false;
  const report = mine[0]!.reset_credits as Record<string, unknown> | null;
  if (!report || typeof report !== 'object' || Array.isArray(report) || report.known !== true || !Array.isArray(report.credits)) return false;
  const { observed_at, available_count } = report;
  if (typeof observed_at !== 'number' || !Number.isFinite(observed_at) || observed_at < 0) return false;
  if (typeof available_count !== 'number' || !Number.isSafeInteger(available_count) || available_count <= 0) return false;
  // Exactly one listed credit carries the requested ID, and it must be usable now and unspent.
  const credits = report.credits.filter(credit => !!credit && typeof credit === 'object' && (credit as Record<string, unknown>).id === creditId);
  if (credits.length !== 1) return false;
  const credit = credits[0] as Record<string, unknown>;
  // Quota emits null for a usable grant with no explicit count, otherwise a u32.
  const remaining = credit.resets_left;
  return credit.usable_now === true && (remaining === null ||
    (typeof remaining === 'number' && Number.isInteger(remaining) && remaining > 0 && remaining <= 0xffff_ffff));
}

/** Whether a snapshot envelope that proves nothing is a refusal of the calling uid. */
function snapshotRefused(reply: unknown): boolean {
  if (!reply || typeof reply !== 'object' || Array.isArray(reply)) return false;
  const envelope = reply as Record<string, unknown>;
  return envelope.version === 1 && Object.keys(envelope).length === 2 && !('result' in envelope)
    && typeof envelope.error === 'string' && DENIED.has(envelope.error);
}

/** Checks a service socket's owner and permissions against the observer's policy before connecting. */
export async function checkedSocket(endpoint: QuotaEndpoint) {
  try {
    const before = await lstat(endpoint.socket);
    const parent = await lstat(dirname(endpoint.socket));
    if (!before.isSocket() || before.uid !== endpoint.uid || (before.mode & 0o007) !== 0
      || parent.uid !== endpoint.uid || (parent.mode & 0o022) !== 0) throw new QuotaRedeemError('not_sent');
    return before;
  } catch (error) {
    throw error instanceof QuotaRedeemError ? error : new QuotaRedeemError('not_sent');
  }
}

/** Sends one NDJSON request. After handing bytes to the socket, an interrupted reply may hide a completed action. */
export async function exchange(endpoint: QuotaEndpoint, request: unknown, timeoutMs: number,
  replyLimit = REPLY_LIMIT, signal?: AbortSignal): Promise<unknown> {
  if (signal?.aborted) throw new QuotaRedeemError('not_sent');
  const before = await checkedSocket(endpoint);
  if (signal?.aborted) throw new QuotaRedeemError('not_sent');
  return new Promise((resolve, reject) => {
    let dispatched = false;
    let settled = false;
    const chunks: Buffer[] = [];
    let size = 0;
    const socket = createConnection({ path: endpoint.socket });
    const finish = (error: QuotaRedeemError | null, value?: unknown) => {
      if (settled) return;
      settled = true;
      clearTimeout(timer);
      signal?.removeEventListener('abort', interrupted);
      socket.destroy();
      if (error) reject(error); else resolve(value);
    };
    const interrupted = () => finish(new QuotaRedeemError(dispatched ? 'uncertain' : 'not_sent'));
    const timer = setTimeout(interrupted, timeoutMs);
    timer.unref();
    signal?.addEventListener('abort', interrupted, { once: true });
    socket.once('connect', () => {
      // The path is re-checked after connecting so a swapped inode is not trusted.
      void lstat(endpoint.socket).then(after => {
        if (settled) return;
        if (after.ino !== before.ino || after.dev !== before.dev) { finish(new QuotaRedeemError('not_sent')); return; }
        dispatched = true;
        socket.write(JSON.stringify(request) + '\n', error => {
          if (error) interrupted();
        });
      }, () => finish(new QuotaRedeemError('not_sent')));
    });
    socket.on('data', (chunk: Buffer) => {
      size += chunk.length;
      if (size > replyLimit) { finish(new QuotaRedeemError('uncertain')); return; }
      chunks.push(chunk);
      const all = Buffer.concat(chunks, size);
      const end = all.indexOf(10);
      if (end < 0) return;
      try { finish(null, JSON.parse(new TextDecoder('utf-8', { fatal: true }).decode(all.subarray(0, end)))); }
      catch { finish(new QuotaRedeemError('uncertain')); }
    });
    socket.on('error', interrupted);
    socket.on('close', interrupted);
  });
}

/** Producer error strings meaning that the caller identity is not allowed. */
const DENIED = new Set(['unauthorized', 'forbidden', 'permission_denied', 'peer_not_allowed']);

/** Accepts a bare record or the family `{version:1,result|error}` envelope, and validates identity echoes. */
function decodeReply(reply: unknown, expect: { request_id: string; account?: string; credit_id?: string }): RedeemRecord {
  let body = reply;
  if (body && typeof body === 'object' && !Array.isArray(body)) {
    const fields = body as Record<string, unknown>;
    if ('error' in fields) {
      throw new QuotaRedeemError(typeof fields.error === 'string' && DENIED.has(fields.error) ? 'forbidden' : 'uncertain');
    }
    if ('result' in fields && fields.version === 1) body = fields.result;
  }
  let record: RedeemRecord;
  try { record = redeemRecord(body); } catch { throw new QuotaRedeemError('uncertain'); }
  if (record.request_id !== expect.request_id
    || expect.account !== undefined && record.account !== expect.account
    || expect.credit_id !== undefined && record.credit_id !== expect.credit_id) throw new QuotaRedeemError('uncertain');
  return record;
}

/** Creates the narrow Quota client. The endpoint is resolved per call so configuration changes apply without restart. */
export function createQuotaRedeemClient(resolveTarget: () => Promise<RedeemTarget | null> = () => resolveRedeemEndpoint(), timeoutMs = 10_000): QuotaRedeemClient {
  return {
    async redeem(input) {
      const endpoint = await resolveTarget();
      if (!endpoint) throw new QuotaRedeemError('not_sent');
      if (endpoint.split) {
        // One fresh snapshot on the protected socket, immediately before the submission to that same socket.
        // A refusal of the caller stays 403. Any other failed read (untrusted or missing endpoint, silent,
        // dropped, oversized or unreadable reply) is a safe failure: nothing was sent.
        const snapshot = await exchange(endpoint, { version: 1, method: 'snapshot', accounts: [input.account] }, timeoutMs, SNAPSHOT_LIMIT)
          .catch((error: unknown) => {
            throw error instanceof QuotaRedeemError && error.failure === 'forbidden' ? error : new QuotaRedeemError('not_sent');
          });
        if (!snapshotProvesCredit(snapshot, input.account, input.credit_id)) {
          throw new QuotaRedeemError(snapshotRefused(snapshot) ? 'forbidden' : 'not_eligible');
        }
      }
      const reply = await exchange(endpoint, { version: 1, method: 'redeem_reset_credit', account: input.account, credit_id: input.credit_id, request_id: input.request_id }, timeoutMs);
      return decodeReply(reply, input);
    },
    async status(requestId) {
      const endpoint = await resolveTarget();
      if (!endpoint) throw new QuotaRedeemError('not_sent');
      return decodeReply(await exchange(endpoint, { version: 1, method: 'redeem_status', request_id: requestId }, timeoutMs), { request_id: requestId });
    },
  };
}

/** Writes one safe audit line. Account and credit IDs are identifiers, never credentials. */
function audit(action: 'submit' | 'status' | 'duplicate', record: Pick<RedeemRecord, 'account' | 'credit_id' | 'request_id'>, outcome: string): void {
  console.error(JSON.stringify({ event: 'quota_redeem', action, account: record.account, creditId: record.credit_id, requestId: record.request_id, outcome }));
}

/** Server-side redeem state machine: request IDs, double-submit guard and transport-error mapping. */
export function createRedeemService(client: QuotaRedeemClient, options: { now?: () => number; newId?: () => string } = {}) {
  const now = options.now ?? Date.now;
  const newId = options.newId ?? (() => crypto.randomUUID());
  const records = new Map<string, RedeemRecord>();
  const guard = new Map<string, { requestId: string; at: number }>();
  const inflight = new Map<string, Promise<RedeemRecord>>();

  /** Remembers the latest record, evicting the oldest entries. */
  const remember = (record: RedeemRecord) => {
    records.delete(record.request_id);
    records.set(record.request_id, record);
    while (records.size > MEMORY_LIMIT) records.delete(records.keys().next().value!);
    for (const [key, entry] of guard) if (!records.has(entry.requestId) || now() - entry.at >= GUARD_TTL_MS) guard.delete(key);
  };
  /** Display record for an exchange that produced no Quota record. */
  const synthetic = (base: Pick<RedeemRecord, 'request_id' | 'account' | 'credit_id'>, state: 'unknown' | 'failed', reason: string, created = Math.floor(now() / 1000)): RedeemRecord =>
    ({ ...base, state, reason, created_at: created, updated_at: Math.floor(now() / 1000) });

  /** Asks Quota about an earlier request; transport trouble keeps the last known record as unknown, never a new request. */
  async function refresh(known: RedeemRecord): Promise<RedeemRecord> {
    try {
      const fresh = await client.status(known.request_id);
      remember(fresh);
      return fresh;
    } catch (error) {
      if (error instanceof QuotaRedeemError && error.failure === 'forbidden') throw new HubError('forbidden');
      return redeemSettled(known.state) ? known : { ...known, state: 'unknown', reason: known.reason ?? 'quota_unreachable' };
    }
  }

  /** Sends one new request with a server-generated ID. */
  async function send(account: string, creditId: string, key: string): Promise<RedeemRecord> {
    const base = { request_id: newId(), account, credit_id: creditId };
    try {
      const record = await client.redeem(base);
      remember(record);
      if (!redeemSettled(record.state) || record.state === 'redeemed') guard.set(key, { requestId: record.request_id, at: now() });
      audit('submit', record, record.state + (record.reason ? ':' + record.reason : ''));
      return record;
    } catch (error) {
      const failure = error instanceof QuotaRedeemError ? error.failure : 'uncertain';
      if (failure === 'forbidden') { audit('submit', base, 'forbidden'); throw new HubError('forbidden'); }
      if (failure === 'not_eligible') {
        const record = synthetic(base, 'failed', 'credit_unavailable');
        audit('submit', base, 'failed:credit_unavailable');
        return record;
      }
      if (failure === 'not_sent') {
        const record = synthetic(base, 'failed', 'quota_unavailable');
        audit('submit', base, 'failed:quota_unavailable');
        return record;
      }
      // The request may have been delivered: remember it so a retry asks about this ID instead of creating another.
      const record = synthetic(base, 'unknown', 'quota_unreachable');
      remember(record);
      guard.set(key, { requestId: record.request_id, at: now() });
      audit('submit', base, 'unknown:quota_unreachable');
      return record;
    }
  }

  return {
    /** Starts a redemption, or returns the existing attempt for the same account and credit. */
    async submit(account: string, creditId: string): Promise<RedeemRecord> {
      const key = account + '\0' + creditId;
      const running = inflight.get(key);
      if (running) return running;
      const work = (async () => {
        const entry = guard.get(key);
        const known = entry && now() - entry.at < GUARD_TTL_MS ? records.get(entry.requestId) : undefined;
        if (known) {
          const current = await refresh(known);
          audit('duplicate', current, current.state);
          // A redeemed credit is never spent again from a stale view; failed or rejected attempts may be retried.
          if (!redeemSettled(current.state) || current.state === 'redeemed') return current;
          guard.delete(key);
        }
        return send(account, creditId, key);
      })();
      inflight.set(key, work);
      try { return await work; } finally { inflight.delete(key); }
    },

    /** Reads one attempt's status without ever creating a request. */
    async status(requestId: string): Promise<RedeemRecord> {
      const known = records.get(requestId);
      try {
        const record = await client.status(requestId);
        remember(record);
        if (!known || known.state !== record.state) audit('status', record, record.state);
        return record;
      } catch (error) {
        if (error instanceof QuotaRedeemError && error.failure === 'forbidden') throw new HubError('forbidden');
        if (!known) throw new HubError('source_unavailable');
        return redeemSettled(known.state) ? known : { ...known, state: 'unknown', reason: known.reason ?? 'quota_unreachable' };
      }
    },
  };
}

/** Redeem capability injected into the HTTP handler. */
export type RedeemService = ReturnType<typeof createRedeemService>;
