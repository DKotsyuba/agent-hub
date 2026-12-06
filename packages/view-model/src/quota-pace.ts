/** Shared quota pace and exhaustion rules. Timestamps and durations use seconds. */
import { quotaWindowSample, span, windowSeconds, type QuotaRate, type QuotaWindow, type RateEvidence, type Tone } from './quota.ts';

/** A window is considered inconsistent when its reset is further away than the window length by this factor. */
const PACE_TOLERANCE = 1.02;
/** Exhaustion further away than this is not announced; the burn is effectively idle. */
const FAR_SECONDS = 365 * 86400;
/** Below this many percent left a known window is highlighted even when pace is fine. */
const LOW_PERCENT = 10;

/** Expected remaining percentage at an even burn rate: the window start is the reset minus its length.
 * Null when the length or the reset clock is unknown, the reset has passed, or the clock is inconsistent. */
export function paceRemaining(window: string, resetAt: number | null, now: number): number | null {
  const length = windowSeconds(window);
  if (length === null || resetAt === null) return null;
  const left = resetAt - now;
  if (left <= 0 || left > length * PACE_TOLERANCE) return null;
  return Math.min(100, Math.max(0, left / length * 100));
}

/** Position relative to an even burn: reserve (ahead), deficit (behind), even, or unknown. */
export interface PaceNote { kind: 'reserve' | 'deficit' | 'even' | 'unknown'; points: number; text: string }
/** Compares what is left with what an even burn would have left now. */
export function paceNote(remaining: number | null, pace: number | null): PaceNote {
  if (remaining === null || pace === null) return { kind: 'unknown', points: 0, text: 'pace unknown' };
  const delta = remaining - pace, points = Math.round(Math.abs(delta));
  if (points === 0) return { kind: 'even', points: 0, text: 'on pace' };
  return delta > 0 ? { kind: 'reserve', points, text: `${points}% in reserve` } : { kind: 'deficit', points, text: `${points}% in deficit` };
}

/** Projected exhaustion against the reset clock. */
export interface Exhaustion { kind: 'exhausted' | 'runs_out' | 'lasts' | 'none'; seconds: number | null; text: string }
/** Projects exhaustion from the measured burn: runs out before reset, lasts until reset, or nothing known. */
export function exhaustion(remaining: number | null, burn: number | null, resetAt: number | null, now: number): Exhaustion {
  if (remaining === null) return { kind: 'none', seconds: null, text: '' };
  if (remaining <= 0) return { kind: 'exhausted', seconds: 0, text: 'exhausted' };
  if (burn === null) return { kind: 'none', seconds: null, text: '' };
  const untilReset = resetAt !== null && resetAt > now ? resetAt - now : null;
  if (burn <= 0) return untilReset !== null ? { kind: 'lasts', seconds: null, text: 'lasts until reset' } : { kind: 'none', seconds: null, text: '' };
  const seconds = remaining / burn * 3600;
  if (untilReset !== null && seconds >= untilReset) return { kind: 'lasts', seconds, text: 'lasts until reset' };
  if (seconds > FAR_SECONDS) return { kind: 'none', seconds, text: '' };
  return { kind: 'runs_out', seconds, text: `runs out in ${span(seconds)}` };
}

/** Colors a known window: red when it will run out or is exhausted, yellow at medium risk or behind pace, else green. */
function windowTone(remaining: number, risk: string, note: PaceNote, exhaust: Exhaustion): Tone {
  if (remaining <= 0 || risk === 'high' || exhaust.kind === 'runs_out' || exhaust.kind === 'exhausted') return 'error';
  if (note.kind === 'deficit' || risk === 'medium' || remaining < LOW_PERCENT) return 'warn';
  return 'good';
}
/** Projects a window using the shared sample, even-pace comparison and measured burn. */
export function quotaWindowForecast(window: QuotaWindow, now: number) {
  const sample = quotaWindowSample(window, now);
  const pace = sample.known ? paceRemaining(window.window, sample.resetAt, now) : null;
  const note = paceNote(sample.remaining, pace);
  const exhaust = exhaustion(sample.remaining, window.burn, sample.resetAt, now);
  const tone = sample.remaining === null ? 'muted' : windowTone(sample.remaining, window.risk, note, exhaust);
  return { ...sample, pace, note, exhaust, tone };
}

/** The single window that represents an account in a compact summary, with its forecast. */
export interface QuotaFocus { window: QuotaWindow; forecast: ReturnType<typeof quotaWindowForecast>; rank: number; urgency: number }

/** Orders one window by how soon it constrains work: lower rank first, then lower urgency.
 * 0 exhausted · 1 runs out before reset (seconds left) · 2 fresh known (remaining percent) · 3 stale known (remaining percent). */
function focusOrder(forecast: ReturnType<typeof quotaWindowForecast>): [number, number] | null {
  if (!forecast.known || forecast.remaining === null) return null;
  if (forecast.stale) return [3, forecast.remaining];
  if (forecast.remaining <= 0) return [0, 0];
  if (forecast.exhaust.kind === 'runs_out' && forecast.exhaust.seconds !== null) return [1, forecast.exhaust.seconds];
  return [2, forecast.remaining];
}

/** Picks an account's most constraining window: exhausted first, then the one forecast to run out soonest,
 * then the lowest fresh remaining, and a stale sample only when nothing fresh is known. Ties prefer the
 * account-wide lane and the shorter window. Null when no window has a known sample. */
export function quotaAccountFocus(account: { windows: readonly QuotaWindow[] }, now: number): QuotaFocus | null {
  let best: QuotaFocus | null = null, bestTie: [number, number] = [0, 0];
  for (const window of account.windows) {
    const forecast = quotaWindowForecast(window, now), order = focusOrder(forecast);
    if (!order) continue;
    const tie: [number, number] = [Number(window.lane.startsWith('model:')), windowSeconds(window.window) ?? Infinity];
    if (!best || order[0] < best.rank || order[0] === best.rank && (order[1] < best.urgency
        || order[1] === best.urgency && (tie[0] < bestTie[0] || tie[0] === bestTie[0] && tie[1] < bestTie[1]))) {
      best = { window, forecast, rank: order[0], urgency: order[1] };
      bestTie = tie;
    }
  }
  return best;
}

/** Windows at least this long keep a separate recent rate; shorter ones measure both rates the same way. */
const LONG_WINDOW_SECONDS = 86400;
/** A cycle measurement shorter than this on a long window is still building coverage. */
const COVERAGE_SECONDS = 86400;
/** The recent rate is worth a second note when it is more than 1.5x the cycle rate or under two thirds of it. */
/** Relative difference under which the cycle rate and `burn` are the same published number. */
const BURN_TOLERANCE = 0.02;
const RECENT_FASTER = 1.5, RECENT_SLOWER = 0.67;

/** What a run-out forecast rests on, for display. `cycle` is a rate measured since the window began; `building` is the same
 * with too little history to trust yet; `legacy` is a bare rate from a producer that publishes no rate evidence. */
export type RateBasis = { kind: 'cycle' | 'building'; rate: QuotaRate } | { kind: 'legacy'; percentPerHour: number };
/** The forecast rate and, when it differs noticeably, the recent rate worth a second note. */
export interface RateView { basis: RateBasis; recent: QuotaRate | null }

/** Reads the producer's rate evidence for one window. Null when the window reports no spending; an evidence-free payload
 * stays `legacy`, so older services render as before. `periodSeconds` is the window length, null when unknown. */
export function rateView(burn: number | null | undefined, evidence: RateEvidence, periodSeconds: number | null): RateView | null {
  if (burn == null || !(burn > 0)) return null;
  // The cycle rate is shown only while it is the rate the projection uses; a payload where the two disagree keeps the bare burn.
  const cycle = evidence.rateBasis === 'cycle' ? evidence.rateCycle : undefined;
  if (!cycle || !(cycle.percentPerHour > 0) || Math.abs(cycle.percentPerHour - burn) > Math.max(1e-6, burn * BURN_TOLERANCE)) return { basis: { kind: 'legacy', percentPerHour: burn }, recent: null };
  const long = periodSeconds !== null && periodSeconds >= LONG_WINDOW_SECONDS;
  const building = long && cycle.spanSeconds < COVERAGE_SECONDS;
  const recent = evidence.rateRecent, ratio = recent ? recent.percentPerHour / cycle.percentPerHour : 1;
  return { basis: { kind: building ? 'building' : 'cycle', rate: cycle },
    recent: long && !building && recent && (ratio > RECENT_FASTER || ratio < RECENT_SLOWER) ? recent : null };
}
