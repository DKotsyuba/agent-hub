/** Projections for Overview, Bridge and Quota. */
import { evidenceCount, resourceId } from './common.ts';
import { session } from './sessions.ts';
import { PLAN_PERIODS } from './plan.ts';
import { type Decoded, type Decoder, array, bool, count, invalid, nullable, number, object, oneOf, optional, tagged, text } from './schema.ts';
import { accountLabel } from './label.ts';

/** Overview uses client-selected epoch millisecond bounds and independent source metrics. */
export const overview = object({
  from: nullable(count), to: nullable(count),
  run: nullable(object({
    active: evidenceCount, started: evidenceCount, succeeded: evidenceCount, failed: evidenceCount,
    finished: evidenceCount, current: array(session),
  })),
  bridge: nullable(object({ accepted: evidenceCount, pending: evidenceCount, incidents: evidenceCount })),
  quota: nullable(object({
    accounts: count, known: count, unknown: count, exhausted: count, stale: count,
    exhaustion: optional(object({ account: text, provider: optional(text), window: text, lane: text, atMs: count, resetAtMs: count, validUntilMs: nullable(count) })),
    lowest: nullable(object({ account: text, model: text, remaining: number, provider: optional(text), stale: optional(bool) })),
  })),
});

/** Independently observed Overview metrics. */
export type Overview = Decoded<typeof overview>;

/** A retained Bridge incident with its original clocks and safe display metadata. */
export const bridgeIncident = object({
  id: resourceId, publisher: nullable(text), eventId: nullable(text), state: text, closed: nullable(bool),
  createdAtMs: nullable(count), updatedAtMs: nullable(count), detail: nullable(text),
});

/** A projected Bridge incident. */
export type BridgeIncident = Decoded<typeof bridgeIncident>;

/**
 * One message Bridge has accepted into custody but not yet handed to its recipient. Content-free.
 * `holdReason`, `recipient` and `attempts` are optional producer fields; absence is null, never a guess.
 */
export const heldMessage = object({
  id: resourceId, acceptedAtMs: count, state: text, holdReason: nullable(text), recipient: nullable(text), attempts: nullable(count),
});

/** A projected undelivered Bridge message. */
export type HeldMessage = Decoded<typeof heldMessage>;

/**
 * Undelivered messages from the newest part of the retained Bridge delivery journal; `complete` is false when the scan
 * was bounded. `pending` is Bridge's own overview count of undelivered messages (absent from an older Bridge) and is
 * the source of truth for the total; `oldestScannedAtMs` is the accepted clock of the oldest row the scan reached,
 * so every message missing from `items` is at least that old.
 */
export const heldMessages = object({
  items: array(heldMessage), complete: bool, pending: optional(count), oldestScannedAtMs: optional(nullable(count)),
});

/** A Quota model's limit identity. */
const quotaKey = { pool: text, source: text, window: text };

/** Producer-confirmed validity, including an exhaustion latch without a reported reset. */
const validity = tagged('kind', {
  until: object({ kind: oneOf('until'), atMs: count }),
  latched_no_reset: object({ kind: oneOf('latched_no_reset') }),
  unknown: object({ kind: oneOf('unknown') }),
});

/** A measured spending rate: percentage points per hour over the actual time between its two observations. Agent Quota 0.5.1
 * publishes `rateCycle`, `rateRecent` and `rateBasis` as optional evidence; an older service or a window without enough
 * observations omits them. `rateBasis: "cycle"` names the rate that `burn` carries. */
export const quotaRate = object({
  percentPerHour: number,
  spanSeconds: (value, path = '$') => { const span = number(value, path); return span >= 0 ? span : invalid(path, 'nonnegative finite number'); },
});
/** The optional rate evidence shared by snapshot models, snapshot windows and pace windows. */
const rateEvidence = { rateCycle: optional(quotaRate), rateRecent: optional(quotaRate), rateBasis: optional(text) };

/** Numbers remain nullable; burn is percentage points per hour. */
const quotaModel = object({
  provider: text, model: text, nativeModel: nullable(text), state: oneOf('known', 'unknown', 'exhausted'),
  validity, score: nullable(number), window: nullable(object(quotaKey)), remaining: nullable(number),
  burn: nullable(number), resetAtMs: nullable(count), risk: text, evidence: text,
  newestObservedAtMs: nullable(count), exhaustedUntilMs: nullable(count), pools: array(text), ...rateEvidence,
});

/** Provider window with observed sample, forecast, and available reset evidence. */
const quotaWindow = object({
  ...quotaKey, lane: text, runtime: text, models: array(text),
  observedAtMs: nullable(count), validUntilMs: nullable(count), lastRemaining: nullable(number),
  lastResetAtMs: nullable(count), forecastKnown: bool, risk: text, marker: nullable(text),
  projected: nullable(number), sustainable: nullable(number), burn: nullable(number), ...rateEvidence,
});

/** A latch remains distinct from the freshness of any quota sample. */
const quotaLatch = object({
  ...quotaKey, active: bool, observedAtMs: nullable(count), resetAtMs: nullable(count), models: array(text),
});

/** Optional reset credits in the Hub API, with timestamps in epoch milliseconds. */
const resetCredits = object({
  known: bool, availableCount: nullable(count), observedAtMs: nullable(count),
  credits: array(object({
    id: text, providerKind: text, label: text, scope: text, resetsLeft: nullable(count),
    usableNow: nullable(bool), grantedAtMs: nullable(count), expiresAtMs: nullable(count),
  })),
});

/** Reported banked resets and their individual expiry clocks. */
export type ResetCredits = Decoded<typeof resetCredits>;

/** Treats an unreadable optional credit report as missing without losing account windows. */
function optionalResetCredits(value: unknown): ResetCredits | undefined {
  if (value === undefined) return undefined;
  try { return resetCredits(value); } catch { return undefined; }
}

/** Paid provider credits (Codex) usable after the plan window; `balance` is an exact decimal string. */
const creditBalance = object({ hasCredits: bool, unlimited: bool, balance: nullable(text) });

/** Treats unreadable credit metadata as unknown without losing account windows. */
function optionalCreditBalance(value: unknown) {
  if (value === undefined) return undefined;
  try { return creditBalance(value); } catch { return undefined; }
}

/** Longest identity string kept; longer or empty values are dropped rather than truncated. */
export const IDENTITY_TEXT_MAX = 200;
/** The identity fields Agent Quota may publish, all optional display strings. */
const IDENTITY_FIELDS = ['title', 'email', 'organization', 'plan', 'source'] as const;
/** Which subscription an account is: owner-set title, e-mail, organization and plan label (Agent Quota 0.5.x). */
export type AccountIdentity = { title?: string; email?: string; organization?: string; plan?: string; source?: string };

/** Reads an account's optional `identity` tolerantly, on the producer wire and the Hub DTO alike (same field names):
 * a non-object, or no usable string field, is `undefined`; each field is trimmed and kept only when a non-empty string within
 * the bound; unknown keys are ignored. It never throws, so a malformed identity cannot hide the account's windows. */
export function accountIdentity(value: unknown): AccountIdentity | undefined {
  if (!value || typeof value !== 'object' || Array.isArray(value)) return undefined;
  const fields = value as Record<string, unknown>, identity: AccountIdentity = {};
  for (const key of IDENTITY_FIELDS) {
    const raw = Object.hasOwn(fields, key) ? fields[key] : undefined;
    const trimmed = typeof raw === 'string' ? raw.trim() : '';
    if (trimmed && trimmed.length <= IDENTITY_TEXT_MAX) identity[key] = trimmed;
  }
  return Object.keys(identity).length ? identity : undefined;
}

/** Longest probe-failure code or source kept; the allowlisted codes are far shorter, so a longer value is not a producer code. */
const FAILURE_TEXT_MAX = 120;
/** One failed credential probe of an account (Agent Quota 0.5.2), with epoch-millisecond clocks. `code` is open: an unknown one is a generic failure.
 * `loginHint` is the owner's own text from the Quota configuration; `source` and `updatedAtMs` are absent when the producer omits them. */
export type ProbeFailure = { code: string; sinceMs: number; source?: string; updatedAtMs?: number; loginHint?: string };
/** A failed probe named by account in the service status. */
export type StatusProbeFailure = ProbeFailure & { account: string; provider?: string };

/** Reads one optional bounded, trimmed string; anything else is absent. */
function failureText(value: unknown, max: number): string | undefined {
  const trimmed = typeof value === 'string' ? value.trim() : '';
  return trimmed && trimmed.length <= max ? trimmed : undefined;
}
/** Reads one optional epoch-millisecond clock; anything else is absent. */
function failureClock(value: unknown): number | undefined {
  return typeof value === 'number' && Number.isSafeInteger(value) && value >= 0 ? value : undefined;
}
/** Reads one failure of the Hub DTO, or null when its code or `since` clock is unusable. */
function failureOf(value: unknown): ProbeFailure | null {
  if (!value || typeof value !== 'object' || Array.isArray(value)) return null;
  const raw = value as Record<string, unknown>, code = failureText(raw.code, FAILURE_TEXT_MAX), sinceMs = failureClock(raw.sinceMs);
  if (!code || sinceMs === undefined) return null;
  const source = failureText(raw.source, FAILURE_TEXT_MAX), updatedAtMs = failureClock(raw.updatedAtMs), loginHint = failureText(raw.loginHint, IDENTITY_TEXT_MAX);
  return { code, sinceMs, ...source ? { source } : {}, ...updatedAtMs === undefined ? {} : { updatedAtMs }, ...loginHint ? { loginHint } : {} };
}
/** Reads an account's optional `probeFailures` tolerantly: unusable entries are dropped and an empty list is absent, so a
 * malformed failure never hides the account's windows. */
export function accountProbeFailures(value: unknown): ProbeFailure[] | undefined {
  const list = Array.isArray(value) ? value.flatMap(item => failureOf(item) ?? []) : [];
  return list.length ? list : undefined;
}
/** Reads the service status's optional `probeFailures`, each naming its account; same tolerance as {@link accountProbeFailures}. */
export function statusProbeFailures(value: unknown): StatusProbeFailure[] | undefined {
  const list = Array.isArray(value) ? value.flatMap((item): StatusProbeFailure[] => {
    const failure = failureOf(item), account = failureText((item as Record<string, unknown> | null)?.account, IDENTITY_TEXT_MAX);
    if (!failure || !account) return [];
    const provider = failureText((item as Record<string, unknown>).provider, FAILURE_TEXT_MAX);
    return [{ ...failure, account, ...provider ? { provider } : {} }];
  }) : [];
  return list.length ? list : undefined;
}

/** Account projection with advice and technical detail. */
const quotaAccount = object({
  account: text, models: array(quotaModel), windows: array(quotaWindow), latches: array(quotaLatch), advice: array(text),
  resetCredits: optionalResetCredits, creditBalance: optionalCreditBalance,
  /** The owner's personal subscription, shown but never offered to agents (Agent Quota 0.4.9). */
  observeOnly: optional(bool),
  /** The owner's subscription price (Agent Quota 0.5.0); absent or null when none is set. */
  plan: optionalAccountPlan,
  /** Which subscription the account is (Agent Quota 0.5.x); absent when unknown. */
  identity: accountIdentity,
  /** The owner's custom name of the account; null when none is set and absent from an older service. */
  label: accountLabel,
  /** Failed credential probes of the account (Agent Quota 0.5.2); absent when nothing failed or the service is older. */
  probeFailures: accountProbeFailures,
});

/** The plan of a snapshot account, in Hub field names. */
const accountPlanDto = object({ priceUsd: number, period: oneOf(...PLAN_PERIODS), setAtMs: nullable(count), revision: count });

/** Treats an unreadable plan as missing without losing account windows. */
function optionalAccountPlan(value: unknown) {
  if (value === undefined) return undefined;
  try { return value === null ? null : accountPlanDto(value); } catch { return undefined; }
}

/** Quota's validated collection results and coverage. */
const quotaSnapshot = object({
  revision: nullable(count), evaluatedAtMs: nullable(count), configRevision: nullable(text),
  coverage: object({
    state: text, unobserved: array(text), lastCollectionAtMs: nullable(count), lastCollectionOk: nullable(bool),
    sources: array(object({
      account: text, provider: text, source: text, status: text, windows: nullable(count), issues: array(text),
    })),
  }),
  accounts: array(quotaAccount),
});

/** Service status is usable even when a snapshot cannot be projected. */
const quotaStatus = object({
  status: text, startedAtMs: nullable(count), sourceCount: nullable(count),
  lastCollectionAtMs: nullable(count), lastCollectionOk: nullable(bool),
  external: array(object({
    account: text, provider: text, source: text, acceptedAtMs: nullable(count), revision: nullable(count),
  })),
  /** The last failed probe per account and source (Agent Quota 0.5.2); absent when nothing failed or the service is older. */
  probeFailures: statusProbeFailures,
});

/** Pace state of a window, binding or ranked model. The producer owns every threshold behind it. */
const paceState = oneOf('exhausted', 'unknown', 'conserve', 'burn', 'steady');
const eligibility = oneOf('eligible', 'unverified', 'blocked');

/** Independent owner reserve of a subscription; starts are blocked at or below the threshold. */
const paceReserve = object({
  threshold: number, status: oneOf('clear', 'blocked', 'unverified'), remaining: nullable(number),
  headroom: nullable(number), projectedHeadroom: nullable(number),
});

/** One physical window with its evidence and pace. Metrics stay null when the producer did not establish them. */
const paceWindow = object({
  lane: text, source: text, window: text, label: text, scope: text, models: nullable(array(text)),
  observedAtMs: nullable(count), validUntilMs: nullable(count), resetAtMs: nullable(count),
  lastRemaining: nullable(number), latched: bool,
  paceState, reason: text, remaining: nullable(number), periodSeconds: nullable(number), periodBasis: nullable(text),
  timeShare: nullable(number), evenRemaining: nullable(number), ratio: nullable(number), surplus: nullable(number),
  burn: nullable(number), projectedLeft: nullable(number),
  projection: oneOf('reliable', 'insufficient_history', 'unavailable'), basis: nullable(text),
  runoutAtMs: nullable(count), score: nullable(number), stateUntilMs: nullable(count), ...rateEvidence,
});

/** Exact `(lane, source, window)` identity of a window. */
const paceRef = object({ lane: text, source: text, window: text });

/** Pace decision of one configured binding (provider, account and offered model). `suppressedBurnWindow` is the burn window that a steady
 * binding window holds; Agent Quota added it in 0.4.7 within schema 1, so it is absent from an older service. */
const paceBinding = object({
  provider: text, model: text, nativeModel: text, governingWindows: array(paceRef), bindingWindow: nullable(paceRef),
  suppressedBurnWindow: optional(nullable(paceRef)),
  paceState, eligibility, reason: text, score: nullable(number), effectiveScore: nullable(number), validUntilMs: nullable(count),
  reserve: nullable(paceReserve), evidence: oneOf('fresh', 'stale', 'missing'), newestObservedAtMs: nullable(count),
});

/**
 * Agent Quota pace view (`pace_snapshot`, schema 1 and policy 1) with epoch millisecond clocks.
 * `order` is the producer's account-free quota-only order: eligible models first, then by effective score.
 * An ordered model's state holds until its `validUntilMs`; an exhaustion latch publishes its reset there.
 * Absent or null when the service is older or the read failed; the legacy balance forecast is shown then.
 */
export const quotaPace = object({
  evaluatedAtMs: count, reevaluateAtMs: count, coverageState: text,
  accounts: array(object({ account: text, windows: array(paceWindow), bindings: array(paceBinding), observeOnly: optional(bool), identity: accountIdentity, label: accountLabel })),
  order: array(object({
    provider: text, score: nullable(number), paceState, eligibility,
    models: array(object({ model: text, paceState, eligibility, reason: text, effectiveScore: nullable(number), validUntilMs: nullable(count) })),
  })),
});

/** Quota pace view projection. */
export type QuotaPace = Decoded<typeof quotaPace>;

/** Independent views of the Quota producer. */
export const quota = object({ status: nullable(quotaStatus), snapshot: nullable(quotaSnapshot), pace: optional(nullable(quotaPace)) });

/** Quota status, snapshot and pace projection. */
export type Quota = Decoded<typeof quota>;
