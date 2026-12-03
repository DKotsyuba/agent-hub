/** Projections for Overview, Bridge, Quota and Worktree. */
import { coverage, evidenceCount, issue, resourceId } from './common.ts';
import { session, sessionLink } from './sessions.ts';
import { PLAN_PERIODS } from './plan.ts';
import { type Decoded, type Decoder, array, bool, count, nullable, number, object, oneOf, optional, tagged, text } from './schema.ts';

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

/** Numbers remain nullable; burn is percentage points per hour. */
const quotaModel = object({
  provider: text, model: text, nativeModel: nullable(text), state: oneOf('known', 'unknown', 'exhausted'),
  validity, score: nullable(number), window: nullable(object(quotaKey)), remaining: nullable(number),
  burn: nullable(number), resetAtMs: nullable(count), risk: text, evidence: text,
  newestObservedAtMs: nullable(count), exhaustedUntilMs: nullable(count), pools: array(text),
});

/** Provider window with observed sample, forecast, and available reset evidence. */
const quotaWindow = object({
  ...quotaKey, lane: text, runtime: text, models: array(text),
  observedAtMs: nullable(count), validUntilMs: nullable(count), lastRemaining: nullable(number),
  lastResetAtMs: nullable(count), forecastKnown: bool, risk: text, marker: nullable(text),
  projected: nullable(number), sustainable: nullable(number), burn: nullable(number),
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

/** Account projection with advice and technical detail. */
const quotaAccount = object({
  account: text, models: array(quotaModel), windows: array(quotaWindow), latches: array(quotaLatch), advice: array(text),
  resetCredits: optionalResetCredits, creditBalance: optionalCreditBalance,
  /** The owner's personal subscription, shown but never offered to agents (Agent Quota 0.4.9). */
  observeOnly: optional(bool),
  /** The owner's subscription price (Agent Quota 0.5.0); absent or null when none is set. */
  plan: optionalAccountPlan,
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
  runoutAtMs: nullable(count), score: nullable(number), stateUntilMs: nullable(count),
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
  accounts: array(object({ account: text, windows: array(paceWindow), bindings: array(paceBinding), observeOnly: optional(bool) })),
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

/** A probe carries its own value and quality even when a sibling probe is unavailable. */
function measured<T>(decode: Decoder<T>) {
  return tagged('state', {
    known: object({ state: oneOf('known'), value: decode, lowerBound: bool }),
    unavailable: object({ state: oneOf('unavailable'), code: nullable(resourceId) }),
    not_checked: object({ state: oneOf('not_checked'), code: nullable(resourceId) }),
  });
}

/** Cached Worktree axes and age of the bounded inspection. */
const worktreeFacts = object({
  observedAtMs: nullable(count), expiresAtMs: nullable(count),
  status: measured(object({ staged: count, unstaged: count, untracked: count, conflicts: count })),
  size: measured(count),
});

/** Discovered project with a safe stable ID for filters and path-based startup matching. */
const project = object({ id: resourceId, name: text, path: nullable(text), coverage });

/** Listed row with source-reported activity and integration, cached facts and Run links. */
export const worktree = object({
  id: resourceId, projectId: resourceId, class: text, path: nullable(text),
  branch: nullable(text), detached: nullable(bool), head: nullable(text),
  activity: nullable(text), mtimeBased: bool, integration: nullable(text),
  removalStarted: bool, creator: nullable(text), facts: worktreeFacts, sessions: array(sessionLink),
});

/** One listed Worktree row. */
export type Worktree = Decoded<typeof worktree>;

/** Listed inventory and project groups, including projects without retained rows. */
export const worktrees = object({ projects: array(project), items: array(worktree) });

/** Worktree inventory page data. */
export type Worktrees = Decoded<typeof worktrees>;

/** Curated display facts projected from Worktree's hygiene and managed record. */
const inspectField = object({ key: text, value: nullable(text) });

/** Bounded inspect outcome and recognized technical diagnostics for a listed row. */
export const worktreeDetail = object({
  worktree, coverage, warnings: array(issue),
  inspectedAtMs: optional(nullable(count)), repositoryPath: optional(nullable(text)),
  activitySignals: optional(object({
    headMtimeMs: nullable(count), indexMtimeMs: nullable(count), reflogAtMs: nullable(count),
  })),
  hygiene: optional(array(inspectField)), managedRecord: optional(nullable(array(inspectField))),
  probes: array(object({ name: text, state: text, code: nullable(resourceId), detail: nullable(text) })),
});

/** A listed worktree and its bounded inspect result. */
export type WorktreeDetail = Decoded<typeof worktreeDetail>;
