/** Quota pace view (`pace_snapshot`, schema 1 and policy 1) shared by the web and TUI.
 * The producer owns every state, threshold and score; Hub validates the payload, ages the evidence against the
 * page clock and renders the result. Clocks use epoch seconds like the rest of the Quota view model. */
import { accountIdentity, accountLabel, type QuotaPace as QuotaPaceDto } from '../../domain/src/index.ts';
import { array, bool, type Decoded, nullable, number, object, oneOf, optional, text as string } from '../../domain/src/schema.ts';
import type { Tone } from './quota.ts';

/** The only pace schema and policy this view reads; anything else is unavailable pace, never capacity. */
const SCHEMA = 1;
/** Pace policies this view understands; policy 2 adds optional effective-balance fields to windows. */
const POLICIES = [1, 2];

/** Replaces the v1 DTO's millisecond clock fields (`…Ms`) with epoch seconds of the same name without the suffix. */
type EpochSeconds<T> = T extends readonly (infer Item)[]
  ? EpochSeconds<Item>[]
  : T extends object
    ? { [K in keyof T as K extends `${infer Name}Ms` ? Name : K]: K extends `${string}Ms` ? EpochSeconds<T[K]> : EpochSeconds<T[K]> }
    : T;

/** Validated pace view with clocks in epoch seconds. */
export type QuotaPace = EpochSeconds<QuotaPaceDto>;
/** Producer state of a window or binding. */
export type PaceState = QuotaPace['accounts'][number]['windows'][number]['paceState'];
/** Whether new starts are scored, only a fallback, or blocked. */
export type Eligibility = QuotaPace['accounts'][number]['bindings'][number]['eligibility'];
/** One physical window with its evidence and pace. */
export type PaceWindow = QuotaPace['accounts'][number]['windows'][number];
/** Exact `(lane, source, window)` identity of a window. */
export type PaceRef = NonNullable<QuotaPace['accounts'][number]['bindings'][number]['bindingWindow']>;
/** Pace decision of one configured binding (provider, account and offered model). */
export type PaceBinding = QuotaPace['accounts'][number]['bindings'][number];
/** Independent owner reserve of a subscription; starts are blocked at or below the threshold. */
export type PaceReserve = NonNullable<PaceBinding['reserve']>;
/** One account's pace windows and bindings; `observeOnly` marks the owner's personal subscription. */
export type PaceAccount = QuotaPace['accounts'][number];

/** Whether an account is the owner's observe-only subscription: displayed, never offered to agents. */
export function observeOnly(account: { observeOnly?: boolean } | null | undefined): boolean { return account?.observeOnly === true; }

/** The accounts agents use: every pace account except observe-only subscriptions. */
export function agentPaceAccounts(pace: QuotaPace | null | undefined): PaceAccount[] { return (pace?.accounts ?? []).filter(account => !observeOnly(account)); }

/** Providers that only observe-only sources offer. Under a provider name shared with normal accounts the normal accounts decide. */
export function observeOnlyProviders(pace: QuotaPace | null | undefined): Set<string> {
  const offered = new Set<string>(), shared = new Set<string>();
  for (const account of pace?.accounts ?? []) {
    for (const binding of account.bindings) (observeOnly(account) ? offered : shared).add(binding.provider);
  }
  return new Set([...offered].filter(provider => !shared.has(provider)));
}
/** One provider row of the producer's quota-only order, with its ordered models. */
export type PaceOrderProvider = QuotaPace['order'][number];

const paceState = oneOf('exhausted', 'unknown', 'conserve', 'burn', 'steady');
const eligibility = oneOf('eligible', 'unverified', 'blocked');
const ref = object({ lane: string, source: string, window: string });
const reserve = object({
  threshold_percent: number, status: oneOf('clear', 'blocked', 'unverified'), remaining_percent: nullable(number),
  headroom_pp: nullable(number), projected_headroom_pp: nullable(number),
});
/** A rate measurement of Agent Quota 0.5.1: percentage points per hour over the real time between its two observations. */
const producerRate = object({
  percent_per_hour: number,
  span_seconds: (value, path = '$') => { const span = number(value, path); if (span < 0) throw new Error('quota_pace_rate'); return span; },
});
const producerWindow = object({
  lane: string, source: string, window: string, label: string, scope: string, models: nullable(array(string)),
  observed_at: nullable(number), valid_until: nullable(number), reset_at: nullable(number), last_remaining_percent: nullable(number), latched: bool,
  pace_state: paceState, reason_code: string, remaining_percent: nullable(number), period_seconds: nullable(number), period_basis: nullable(string),
  time_share: nullable(number), even_remaining_percent: nullable(number), pace_ratio: nullable(number), surplus_pp: nullable(number),
  burn_percent_per_hour: nullable(number), projected_left_pp: nullable(number),
  projection_status: oneOf('reliable', 'insufficient_history', 'unavailable'), decision_basis: nullable(string),
  runout_at: nullable(number), base_score: nullable(number), state_until: nullable(number),
  // Rate evidence (Agent Quota 0.5.1): optional, omitted when a measurement lacks observations; an older service has none.
  rate_cycle: optional(nullable(producerRate)), rate_recent: optional(nullable(producerRate)), rate_basis: optional(nullable(string)),
});
const producerBinding = object({
  provider: string, model: string, native_model: string, governing_windows: array(ref), binding_window: nullable(ref),
  // The burn window a steady binding window holds. Added in 0.4.7 within schema 1: an older service omits it.
  suppressed_burn_window: optional(nullable(ref)),
  pace_state: paceState, eligibility, reason_code: string, base_score: nullable(number), effective_score: nullable(number), valid_until: nullable(number),
  reserve: nullable(reserve), evidence: oneOf('fresh', 'stale', 'missing'), newest_observed_at: nullable(number),
});
const producerPace = object({
  schema_version: number, pace_policy_version: number, evaluated_at: number, reevaluate_at: number,
  coverage: object({ state: string }),
  // `observe_only` (Agent Quota 0.4.9) marks the owner's personal subscription; an older service omits it.
  accounts: array(object({ account: string, windows: array(producerWindow), bindings: array(producerBinding), observe_only: optional(bool), identity: accountIdentity, label: accountLabel })),
  capacity: object({ providers: array(object({
    provider: string, score: nullable(number), pace_state: paceState, eligibility,
    models: array(object({
      model: string, pace_state: paceState, eligibility, reason_code: string, effective_score: nullable(number), valid_until: nullable(number),
    })),
  })) }),
});

/** Rejects a negative clock: the producer publishes epoch seconds, and a value before the epoch is unusable. */
function at(value: number | null): number | null {
  if (value !== null && value < 0) throw new Error('quota_pace_clock');
  return value;
}

/** Renames one validated producer window; numbers stay exactly as published. */
function windowView(value: Decoded<typeof producerWindow>): PaceWindow {
  const { pace_state, reason_code, remaining_percent, period_seconds, period_basis, time_share, even_remaining_percent, pace_ratio, surplus_pp,
    burn_percent_per_hour, projected_left_pp, projection_status, decision_basis, base_score, observed_at, valid_until, reset_at, runout_at,
    last_remaining_percent, state_until, rate_cycle, rate_recent, rate_basis, ...identity } = value;
  return {
    ...identity, observedAt: at(observed_at), validUntil: at(valid_until), resetAt: at(reset_at), runoutAt: at(runout_at),
    lastRemaining: last_remaining_percent, stateUntil: at(state_until),
    paceState: pace_state, reason: reason_code, remaining: remaining_percent, periodSeconds: period_seconds, periodBasis: period_basis,
    timeShare: time_share, evenRemaining: even_remaining_percent, ratio: pace_ratio, surplus: surplus_pp, burn: burn_percent_per_hour,
    projectedLeft: projected_left_pp, projection: projection_status, basis: decision_basis, score: base_score,
    ...(rate_cycle ? { rateCycle: { percentPerHour: rate_cycle.percent_per_hour, spanSeconds: rate_cycle.span_seconds } } : {}),
    ...(rate_recent ? { rateRecent: { percentPerHour: rate_recent.percent_per_hour, spanSeconds: rate_recent.span_seconds } } : {}),
    ...(rate_basis ? { rateBasis: rate_basis } : {}),
  };
}

/** Renames one validated producer binding and its owner reserve. */
function bindingView(value: Decoded<typeof producerBinding>): PaceBinding {
  const { native_model, governing_windows, binding_window, suppressed_burn_window, pace_state, reason_code, base_score, effective_score, valid_until,
    newest_observed_at, reserve, ...identity } = value;
  return {
    ...identity, nativeModel: native_model, governingWindows: governing_windows, bindingWindow: binding_window, paceState: pace_state,
    // Without the reference every burn window binds, so nothing is held.
    suppressedBurnWindow: suppressed_burn_window ?? null,
    reason: reason_code, score: base_score, effectiveScore: effective_score, validUntil: at(valid_until), newestObservedAt: at(newest_observed_at),
    reserve: reserve && { threshold: reserve.threshold_percent, status: reserve.status, remaining: reserve.remaining_percent,
      headroom: reserve.headroom_pp, projectedHeadroom: reserve.projected_headroom_pp },
  };
}

/** Validates the fields this view uses; unknown versions, states or numbers reject the whole pace view. */
export function quotaPace(value: unknown): QuotaPace {
  const data = producerPace(value);
  if (data.schema_version !== SCHEMA || !POLICIES.includes(data.pace_policy_version)) throw new Error('quota_pace_schema');
  if (data.evaluated_at < 0 || data.reevaluate_at < 0) throw new Error('quota_pace_clock');
  return {
    evaluatedAt: data.evaluated_at, reevaluateAt: data.reevaluate_at, coverageState: data.coverage.state,
    accounts: data.accounts.map(account => ({
      account: account.account, windows: account.windows.map(windowView), bindings: account.bindings.map(bindingView),
      ...(account.observe_only === true ? { observeOnly: true } : {}),
      ...(account.identity ? { identity: account.identity } : {}),
      ...(account.label === undefined ? {} : { label: account.label }),
    })),
    // The producer's account-free quota-only order: eligible models first, then by effective score.
    order: data.capacity.providers.map(provider => ({
      provider: provider.provider, score: provider.score, paceState: provider.pace_state, eligibility: provider.eligibility,
      models: provider.models.map(model => ({
        model: model.model, paceState: model.pace_state, eligibility: model.eligibility, reason: model.reason_code, effectiveScore: model.effective_score,
        validUntil: at(model.valid_until),
      })),
    })),
  };
}

/** View clock names; their DTO fields end in `Ms`. */
const CLOCKS = ['evaluatedAt', 'reevaluateAt', 'observedAt', 'validUntil', 'resetAt', 'runoutAt', 'stateUntil', 'newestObservedAt'] as const;
type Clock = typeof CLOCKS[number];
/** Renames the view's clocks to their DTO fields. */
type Millis<T> = T extends readonly (infer Item)[]
  ? Millis<Item>[]
  : T extends object ? { [K in keyof T as K extends Clock ? `${K}Ms` : K]: Millis<T[K]> } : T;

/** Renames every clock between its two names and scales its value; all other fields pass through unchanged. */
function clocks(value: unknown, toMs: boolean): unknown {
  if (Array.isArray(value)) return value.map(item => clocks(item, toMs));
  if (!value || typeof value !== 'object') return value;
  return Object.fromEntries(Object.entries(value).map(([key, item]) => {
    const view = toMs ? key : key.endsWith('Ms') ? key.slice(0, -2) : key;
    if (!CLOCKS.includes(view as Clock)) return [key, clocks(item, toMs)];
    const scaled = item === null ? null : toMs ? Math.round((item as number) * 1000) : (item as number) / 1000;
    return [toMs ? `${view}Ms` : view, scaled];
  }));
}

/** Builds the v1 DTO of a validated pace view, with millisecond clocks. */
export function paceDto(pace: QuotaPace): QuotaPaceDto { return clocks(pace, true) as Millis<QuotaPace>; }

/** Projects a v1 pace DTO into the seconds used by the presentation model. */
export function projectQuotaPace(dto: QuotaPaceDto): QuotaPace { return clocks(dto, false) as QuotaPace; }

/** Pace that may annotate a snapshot, or null when it is unavailable: an older copy would contradict the balances,
 * so the display falls back to the snapshot's own forecast. Both reads come from one poll; five minutes tolerates
 * their evaluation spacing. */
export function paceForSnapshot(dto: QuotaPaceDto | null | undefined, snapshot: { evaluatedAtMs: number | null } | null | undefined): QuotaPace | null {
  return dto ? paceForView(projectQuotaPace(dto), snapshot?.evaluatedAtMs == null ? null : { evaluatedAt: snapshot.evaluatedAtMs / 1000 }) : null;
}

/** The same rule for a projected view and snapshot, as the terminal reads them. */
export function paceForView(pace: QuotaPace | null | undefined, snapshot: { evaluatedAt: number | null } | null | undefined): QuotaPace | null {
  if (!pace) return null;
  return snapshot?.evaluatedAt != null && pace.evaluatedAt + 300 < snapshot.evaluatedAt ? null : pace;
}

/** Finds the pace twin of a snapshot account; undefined when pace is unavailable or the account has no pace. */
export function paceAccount(pace: QuotaPace | null | undefined, account: string): PaceAccount | undefined {
  return pace?.accounts.find(item => item.account === account);
}

/** Finds the pace window with the exact identity of a snapshot window. */
export function paceWindow(account: PaceAccount | undefined, identity: { lane: string; source: string; window: string }): PaceWindow | undefined {
  return account?.windows.find(window => window.lane === identity.lane && window.source === identity.source && window.window === identity.window);
}

/** Finds the pace binding of a snapshot model; a snapshot without a native name matches the offered model. */
export function paceBinding(account: PaceAccount | undefined, model: { provider: string; model: string; nativeModel: string | null }): PaceBinding | undefined {
  const native = model.nativeModel ?? model.model;
  return account?.bindings.find(binding => binding.provider === model.provider && binding.model === model.model && binding.nativeModel === native);
}

/** Tone of each pace state. Burn is the distinct `priority` colour; warning stays reserved for genuine depletion. */
export const PACE_TONE: Record<PaceState, Tone> = { burn: 'priority', steady: 'text', conserve: 'warn', exhausted: 'error', unknown: 'muted' };

/** The steady binding window that holds a burning window's priority, or null when nothing does: every binding of the account that governs
 * `window` must still stand at `now`, name `window` as the burn it suppresses and not bind it. Without the reference every burn window binds. */
export function paceHeldBy(account: PaceAccount | undefined, window: PaceWindow, now: number): PaceRef | null {
  if (window.paceState !== 'burn') return null;
  let holder: PaceRef | null = null;
  for (const binding of account?.bindings ?? []) {
    if (!binding.governingWindows.some(ref => sameWindow(ref, window))) continue;
    if (!sameWindow(binding.suppressedBurnWindow, window) || sameWindow(binding.bindingWindow, window)
        || binding.validUntil === null || binding.validUntil <= now) return null;
    // Name the shared window when one holds the burn; a model-scoped holder only when no shared one does.
    const candidate = binding.bindingWindow;
    if (!holder || (holder.lane.startsWith('model:') && candidate && !candidate.lane.startsWith('model:'))) holder = candidate;
  }
  return holder;
}

/** One pace window judged again at the page clock. */
export interface PaceWindowView {
  window: PaceWindow;
  /** Aged state: evidence that expired since the producer evaluated is unknown, never a kept state. */
  state: PaceState;
  /** Tone of the aged state. A burn that is held keeps the neutral tone of even pace, never the priority colour. */
  tone: Tone;
  /** The binding window that holds this window's burn while the evidence of every governing binding stands; null unless the window burns held. */
  held: PaceRef | null;
  /** The producer's evidence is still valid at `now`. */
  fresh: boolean;
  /** A reliable projection that is still valid; only then may a forecast be shown. */
  reliable: boolean;
  /** Pace is computable: a known state with its remaining percentage. */
  known: boolean;
  /** Whole percentage points ahead of even pace; null when pace is not computable or the window is behind. */
  ahead: number | null;
  /** Whole percentage points behind even pace; null when pace is not computable or the window is ahead. */
  behind: number | null;
  /** Percent that expires unused at the next reset; only a valid reliable projection. */
  leftover: number | null;
  /** A valid reliable projection reaches zero before the reset. */
  runsOut: boolean;
  /** When that projection reaches zero, as epoch seconds; null when the producer published no run-out clock. */
  runsOutAt: number | null;
  /** Seconds until the next reset; null when it has passed or is unknown. */
  toReset: number | null;
  /** Seconds since the evidence was observed; null when unknown. */
  age: number | null;
}

/** Ages one producer window: an exhaustion latch holds until its reset, other evidence until it expires. Given its account's bindings,
 * a burn they all hold is no priority; without them the window is judged by its own evidence alone. */
export function paceWindowView(window: PaceWindow, now: number, account?: PaceAccount): PaceWindowView {
  const resetPassed = window.resetAt !== null && window.resetAt <= now;
  const expired = resetPassed || !window.latched && window.validUntil !== null && window.validUntil <= now;
  const state: PaceState = expired ? 'unknown' : window.paceState;
  const known = !expired && state !== 'unknown' && window.remaining !== null;
  const reliable = known && window.projection === 'reliable' && window.projectedLeft !== null;
  const leftover = reliable ? Math.max(0, window.projectedLeft!) : null;
  const held = state === 'burn' ? paceHeldBy(account, window, now) : null;
  return {
    window, state, tone: held ? PACE_TONE.steady : PACE_TONE[state], fresh: !expired, reliable, known, held,
    ahead: known && window.surplus !== null && window.surplus > 0 ? Math.round(window.surplus) : null,
    behind: known && window.surplus !== null && window.surplus < 0 ? Math.round(-window.surplus) : null,
    leftover, runsOut: reliable && window.projectedLeft! < 0, runsOutAt: reliable && window.projectedLeft! < 0 ? window.runoutAt : null,
    toReset: window.resetAt !== null && !resetPassed ? window.resetAt - now : null,
    age: window.observedAt === null ? null : Math.max(0, now - window.observedAt),
  };
}

/** A reliable projection runs out before reset while the balance the bar draws is still at or above the even-spend marker
 * (`evenRemaining`, the value the marker is placed at): the pace is too fast, but usage has not crossed the marker yet.
 * Behind the marker (below it), a held burn and an exhausted window keep their own status. `remaining` defaults to the
 * window's balance; pass the balance the bar draws when it differs. */
export function paceTooFast(view: PaceWindowView, remaining: number | null = view.window.remaining): boolean {
  const even = view.known ? view.window.evenRemaining : null;
  return view.runsOut && view.held === null && view.state !== 'exhausted' && even !== null && remaining !== null && remaining >= even;
}

/** Standing of the owner reserve that governs an account's starts, independent of pace. */
export interface PaceReserveView {
  reserve: PaceReserve;
  /** `blocked` at or below the reserve, `unverified` without a fresh counter, else `clear`. */
  status: 'clear' | 'blocked' | 'unverified';
  /** Whole percentage points above (`headroom > 0`) or below the reserve now; null when unverified. */
  headroom: number | null;
}

/** Reads the reserve from the bindings the producer blocked or cleared; the most constrained one decides. */
export function paceReserveView(account: PaceAccount | undefined): PaceReserveView | null {
  let clear: PaceReserveView | null = null, unverified: PaceReserveView | null = null;
  for (const binding of account?.bindings ?? []) {
    if (!binding.reserve) continue;
    const { reserve } = binding;
    // The producer's decision governs starts: at or below the reserve every binding of the account is blocked.
    if (binding.eligibility === 'blocked' && binding.reason === 'owner_reserve') return { reserve, status: 'blocked', headroom: reserve.headroom };
    if (binding.eligibility === 'blocked' && binding.reason === 'owner_reserve_unverified') unverified ??= { reserve, status: 'unverified', headroom: null };
    else clear ??= { reserve, status: 'clear', headroom: reserve.headroom };
  }
  return unverified ?? clear;
}

/** The window that represents an account in a compact summary. */
export interface PaceFocus { window: PaceWindow; view: PaceWindowView; rank: number; urgency: number }

/** 0 exhausted · 1 conserve (soonest run-out, then lowest remaining) · 2 burn (highest score) · 3 even pace or a held burn (lowest remaining)
 * · 4 unknown. */
function focusOrder(view: PaceWindowView): [number, number] {
  const window = view.window;
  if (view.state === 'exhausted') return [0, view.toReset ?? Infinity];
  if (view.state === 'conserve') return [1, view.runsOutAt ?? window.remaining ?? 0];
  // A burn every binding holds asks nothing of the owner: it ranks with even pace, by the lowest balance.
  if (view.state === 'burn' && !view.held) return [2, -(window.score ?? 0)];
  if (view.state === 'steady' || view.held) return [3, window.remaining ?? 0];
  return [4, 0];
}

/** Picks an account's most constraining pace window by producer state, then urgency, the account-wide lane and the shorter window.
 * Unknown evidence is shown only when nothing else is known. Null when the account has no pace window. */
export function paceAccountFocus(account: PaceAccount | undefined, now: number): PaceFocus | null {
  let best: PaceFocus | null = null, bestTie: [number, number] = [0, 0];
  for (const window of account?.windows ?? []) {
    const view = paceWindowView(window, now, account), order = focusOrder(view);
    const tie: [number, number] = [Number(window.lane.startsWith('model:')), (window.periodSeconds ?? Infinity)];
    if (!best || order[0] < best.rank || order[0] === best.rank && (order[1] < best.urgency
        || order[1] === best.urgency && (tie[0] < bestTie[0] || tie[0] === bestTie[0] && tie[1] < bestTie[1]))) {
      best = { window, view, rank: order[0], urgency: order[1] };
      bestTie = tie;
    }
  }
  return best;
}

/** Whether a reference names exactly this window. */
function sameWindow(ref: PaceRef | null | undefined, window: PaceWindow): boolean {
  return !!ref && ref.lane === window.lane && ref.source === window.source && ref.window === window.window;
}

/** An ordered model with the state its evidence still supports at the page clock. */
export interface PaceOrderModelView { model: PaceOrderProvider['models'][number]; state: PaceState }
/** An ordered provider row with its evidence-aged states and the first eligible model's resolved binding window. */
export interface PaceOrderProviderView {
  provider: PaceOrderProvider;
  state: PaceState;
  models: PaceOrderModelView[];
  bindingWindow: PaceWindow | undefined;
}

/** Ages the quota-only order like the windows: a row keeps its state while the validity the producer published for it lies ahead —
 * an exhaustion latch publishes its reset there — and is unknown after it, which carries no badge. Rank and eligibility stay as
 * published, so age never reorders the list or lifts a block; the order is an estimate at its evaluation, to recheck before a launch. */
export function paceOrderView(pace: QuotaPace | null | undefined, now: number): PaceOrderProviderView[] {
  if (!pace) return [];
  // An observe-only subscription is never a choice, so it has no rank and no badge in the order.
  const hidden = observeOnlyProviders(pace);
  return pace.order.filter(provider => !hidden.has(provider.provider)).map(provider => {
    const models = provider.models.map(model => ({ model, state: model.validUntil !== null && model.validUntil > now ? model.paceState : 'unknown' }));
    // A provider carries the state of its best model, so its badge stands while a model with that state does.
    const held = provider.paceState === 'steady' || provider.paceState === 'unknown' || models.some(item => item.state === provider.paceState);
    const first = models.find(({ model }) => model.eligibility === 'eligible');
    const windows = first?.state === provider.paceState ? pace.accounts.flatMap(account => account.bindings
      .filter(binding => binding.provider === provider.provider && binding.model === first.model.model
        && binding.eligibility === first.model.eligibility && binding.paceState === first.state
        && binding.effectiveScore === first.model.effectiveScore && binding.validUntil === first.model.validUntil)
      .map(binding => binding.bindingWindow ? paceWindow(account, binding.bindingWindow) : undefined)) : [];
    // The order omits the account. Show a window only when all matching bindings agree on its display identity.
    const window = windows[0];
    const bindingWindow = window && windows.every(item => item?.window === window.window && item.lane === window.lane) ? window : undefined;
    return { provider, state: held ? provider.paceState : 'unknown', models, bindingWindow };
  });
}

/** The earliest fresh window a reliable projection runs out before its reset. */
export interface PaceRunOut { account: string; provider: string | null; window: PaceWindow; at: number; toReset: number }

/** Finds the window that runs out soonest; only a reliable projection with a run-out clock and a reset counts.
 * An observe-only subscription is not ranked: it never announces the next run-out. */
export function paceRunOut(pace: QuotaPace | null | undefined, now: number): PaceRunOut | null {
  let earliest: PaceRunOut | null = null;
  for (const account of agentPaceAccounts(pace)) {
    for (const window of account.windows) {
      const view = paceWindowView(window, now);
      if (!view.runsOut || view.runsOutAt === null || view.toReset === null) continue;
      if (earliest && earliest.at <= view.runsOutAt) continue;
      // Every binding governing the window belongs to the account's provider, so any of them names it.
      const provider = account.bindings.find(item => sameWindow(item.bindingWindow, window) || item.governingWindows.some(ref => sameWindow(ref, window)))?.provider;
      earliest = { account: account.account, provider: provider ?? null, window, at: view.runsOutAt, toReset: view.toReset };
    }
  }
  return earliest;
}
