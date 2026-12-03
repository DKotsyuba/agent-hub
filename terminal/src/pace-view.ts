/** Pace presentation of the Quota tab and the Overview card: the terminal twin of the web pace display.
 * The producer owns every state, threshold and score; this module only names what it decided, in the same words as
 * the web, so both projections read alike. Warning colours stay reserved for genuine depletion. */
import { paceReserveView, span, type PaceAccount, type PaceRef, type PaceState, type PaceWindowView, type QuotaPace, type Tone } from '../../packages/view-model/src/index.ts';

/** One stretch of text with its display tone. */
export interface PaceText { text: string; tone: Tone }
/** Badge texts of the pace states and of a burn every binding of the account holds. */
export type PaceBadge = 'BURN FIRST' | 'HELD' | 'EVEN PACE' | 'CONSERVE' | 'EXHAUSTED' | 'UNKNOWN';

/** Badge of each pace state. The text names the state, so the colour is never the only signal. */
export const PACE_BADGE: Record<PaceState, PaceBadge> = { burn: 'BURN FIRST', steady: 'EVEN PACE', conserve: 'CONSERVE', exhausted: 'EXHAUSTED', unknown: 'UNKNOWN' };

/** Badge of a judged window: a burn every binding of its account holds reads HELD, never BURN FIRST. */
export function windowBadge(view: PaceWindowView): PaceBadge { return view.held ? 'HELD' : PACE_BADGE[view.state]; }

/** Colour of a pace text line: the priority, warning and error tones carry over; even pace and unknown stay dim. */
export function paceTextTone(tone: Tone): Tone { return tone === 'priority' || tone === 'warn' || tone === 'error' ? tone : 'muted'; }

/** One decimal at most, as a forecast balance is shown: 10.3, 8, 0. */
function decimal(value: number): string { return String(Math.round(value * 10) / 10); }
/** Whole percentage points with the web's approximation mark. */
function points(amount: number): string { return `~${Math.abs(Math.round(amount))} pp`; }

/** Why a window holds its state, then what its valid reliable projection says; a thin or aged window states only that. A burn every binding
 * of the account holds claims no priority and no leftover: it names the window that holds it, by its key unless `name` titles it.
 * The sentence the web builds, as toned parts: the state and forecast in the state's tone, the separators dim. */
export function paceForecast(view: PaceWindowView, now: number, name: (held: PaceRef) => string = held => `${held.window.replaceAll('_', ' ')} window`): PaceText[] {
  const tone = paceTextTone(view.tone);
  const held = view.held;
  // Only a still-valid reliable projection may claim a leftover, a run-out or lasting until the reset.
  const projection = !view.reliable ? [] : view.runsOut
    ? [view.runsOutAt !== null && view.runsOutAt > now ? `runs out in ~${span(view.runsOutAt - now)}` : 'runs out before reset']
    : [...(view.state === 'burn' && view.leftover !== null ? [`~${decimal(view.leftover)}% expires at reset`] : []), 'lasts until reset'];
  const thin = view.known && !view.reliable ? ['no forecast yet: thin history'] : [];
  const reset = view.toReset === null ? [] : [`${span(view.toReset)} until reset`];
  // Unknown evidence keeps its age: a reset that passed waits for a new sample, never a kept state.
  const evidence = view.age === null ? 'no data'
    : view.window.resetAt !== null && view.toReset === null ? 'waiting for a sample after reset' : `sampled ${span(view.age)} ago`;
  const words = held ? [`surplus, but the ${name(held)} is on pace — no need to burn`]
    : view.state === 'burn'
    ? ['burn priority', ...(view.ahead === null ? [] : [`${points(view.ahead)} above even pace`]), ...projection, ...thin]
    : view.state === 'conserve' ? [...projection, ...(view.behind === null ? [] : [`${points(view.behind)} below even pace`]), ...thin]
    : view.state === 'steady' ? [...projection, ...thin]
    : view.state === 'exhausted' ? ['exhausted', ...reset]
    : ['pace unknown', evidence];
  return words.flatMap((text, index) => index ? [{ text: ' · ', tone: 'muted' as Tone }, { text, tone }] : [{ text, tone }]);
}

/** The owner reserve of an account as one independent line: pace never changes it, and only a blocked or unverified reserve warns.
 * Aged evidence keeps the owner's threshold, withdraws the "clear" it no longer proves and never lifts a block. */
export function reserveLine(account: PaceAccount | null | undefined, fresh: boolean): PaceText | null {
  const reserve = paceReserveView(account ?? undefined);
  if (!reserve) return null;
  const threshold = `Owner reserve ${decimal(reserve.reserve.threshold)}%`;
  if (reserve.status === 'unverified') return { text: 'Owner reserve unverified: no fresh balance — new starts are blocked', tone: 'warn' };
  // Whole points decide whether the balance is above or below the reserve, or within half a point of it.
  const side = reserve.headroom === null ? 0 : Math.sign(Math.round(reserve.headroom));
  if (reserve.status === 'blocked') {
    return { text: side < 0 ? `${threshold}: ${points(reserve.headroom ?? 0)} below — new starts are blocked`
      : `${threshold}: at the threshold — new starts are blocked`, tone: 'warn' };
  }
  const projected = reserve.reserve.projectedHeadroom ?? 0;
  if (fresh && reserve.headroom !== null) {
    // The headroom held today; a projection that dips below the reserve by the reset adds that.
    return { text: projected < 0 ? side > 0 ? `${threshold} · ${points(reserve.headroom)} above, below by reset` : `${threshold} · at the threshold, below by reset`
      : side > 0 ? `${threshold} · ${points(reserve.headroom)} above` : `${threshold} · at the threshold`, tone: 'text' };
  }
  return { text: threshold, tone: 'muted' };
}

/** Names why a binding or ordered model is not a normal choice; undefined for an eligible one. */
export function exclusion(model: { eligibility: string; reason: string; paceState: string }): string | undefined {
  if (model.eligibility === 'unverified') return 'fallback: pace unverified';
  if (model.eligibility !== 'blocked') return undefined;
  return model.reason === 'owner_excluded' ? 'excluded by owner' : model.reason === 'owner_reserve' ? 'excluded: owner reserve'
    : model.reason === 'owner_reserve_unverified' ? 'excluded: owner reserve unverified'
    : model.paceState === 'exhausted' ? 'excluded: exhausted' : 'excluded';
}

/** Technical pace facts, one line per provider, window and binding, for the collapsed details of the Quota tab. */
export function paceLines(pace: QuotaPace, now: number): PaceText[] {
  const line = (text: string): PaceText => ({ text, tone: 'muted' });
  const lines = [line(`Pace evaluated ${span(Math.max(0, now - pace.evaluatedAt))} ago · coverage ${pace.coverageState}`)];
  for (const provider of pace.order) {
    lines.push(line(`  ${provider.provider} · ${provider.paceState.toUpperCase()} · ${provider.eligibility} · score ${provider.score ?? 'Unknown'}`));
    for (const model of provider.models) lines.push(line(`    ${model.model} · ${model.paceState.toUpperCase()} · ${model.eligibility} · ${model.reason} · effective score ${model.effectiveScore ?? 'Unknown'}`));
  }
  for (const account of pace.accounts) {
    for (const window of account.windows) {
      lines.push(line(`  ${account.account} ${window.lane}/${window.window} · ${window.paceState.toUpperCase()} · ${window.reason} · score ${window.score ?? 'Unknown'}`
        + ` · evidence valid ${window.validUntil === null ? 'Unknown' : span(Math.max(0, window.validUntil - now))}`));
    }
    for (const binding of account.bindings) lines.push(line(`    ${binding.provider}/${binding.model} · ${binding.paceState.toUpperCase()} · ${binding.eligibility} · ${binding.reason} · evidence ${binding.evidence}`));
  }
  return lines;
}
