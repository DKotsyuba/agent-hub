/** Pace presentation shared by the Quota cards, the Overview rows and the quota-only order.
 * The producer owns every state, threshold and score; this module only names and colours what it decided. */
import { accountTitle, paceTooFast, rateView, windowSeconds, type PaceOrderModelView, type PaceOrderProvider, type PaceOrderProviderView, type PaceReserveView, type PaceState,
  type PaceWindowView, type RateEvidence, type RateView, type Tone } from '../../packages/view-model/src/index';
import type { ReactNode } from 'react';
import { Panel } from '../components/hub-primitives';
import { modelTitle } from './model';
import { StatusBadge, useWebText } from './ui';
import { formatRate } from './format';

type Text = Pick<ReturnType<typeof useWebText>, 'label' | 'percent' | 'n'> & { tag?: string };

/** Reads the rate evidence of a window against its length; null when it reports no spending. */
export function windowRate(window: { burn: number | null; window: string; periodSeconds?: number | null } & RateEvidence) {
  return rateView(window.burn, window, window.periodSeconds ?? windowSeconds(window.window));
}

/** The time a rate was measured over: whole hours up to two days ("24 ч" reads better than "1 д"), days and hours beyond. */
function rateSpan(seconds: number, label: (key: string) => string, n: (amount: number) => string) {
  const hours = Math.round(seconds / 3600);
  return seconds >= 3600 && hours <= 48 ? n(hours) + ' ' + label('hour short') : forecastDuration(seconds, label, n);
}

/** Names the rate a run-out forecast rests on, in percent per minute (like every other burn rate): since the window began with the time it covers, an estimate
 * flagged as thin while history is still building, or the bare rate of a producer that publishes no evidence. */
export function paceBasis(rate: RateView | null, text: Pick<Text, 'label' | 'n'> & { tag?: string }) {
  if (!rate) return null;
  const { label, n } = text, tag = text.tag ?? 'ru-RU', { basis } = rate;
  if (basis.kind === 'legacy') return label('Pace basis').replace('{rate}', formatRate(basis.percentPerHour / 60, tag));
  return label(basis.kind === 'cycle' ? 'Pace basis cycle' : 'Pace basis building')
    .replace('{rate}', formatRate(basis.rate.percentPerHour / 60, tag)).replace('{span}', rateSpan(basis.rate.spanSeconds, label, n));
}

/** The recent rate as a second, muted note; only when it differs noticeably from the rate the forecast rests on. */
export function paceRecentNote(rate: RateView | null, text: Pick<Text, 'label' | 'n'> & { tag?: string }) {
  if (!rate?.recent) return null;
  const { label, n } = text;
  return label('Pace basis recent').replace('{rate}', formatRate(rate.recent.percentPerHour / 60, text.tag ?? 'ru-RU'))
    .replace('{span}', rateSpan(rate.recent.spanSeconds, label, n));
}

/** Rounds forecast durations to minutes, hours, or days and hours without changing their underlying estimates. */
export function forecastDuration(seconds: number, label: (key: string) => string, n: (amount: number) => string) {
  if (seconds < 3600) return n(Math.max(1, Math.round(seconds / 60))) + ' ' + label('min short');
  const hours = Math.round(seconds / 3600);
  if (hours < 24) return n(hours) + ' ' + label('hour short');
  const days = Math.floor(hours / 24), rest = hours % 24;
  return n(days) + ' ' + label('day short') + (rest ? ' ' + n(rest) + ' ' + label('hour short') : '');
}

/** Gives common quota windows localized names, with lane context when needed. */
export function quotaWindowName(window: { window: string; lane: string }, label: (name: string) => string, distinguishLane: boolean) {
  const length = windowSeconds(window.window);
  const name = length === 18000 ? label('Five-hour window') : length === 604800 ? label('Weekly window')
    : length === 86400 ? label('Daily window') : length === 36000 ? label('Ten-hour window') : window.window === 'monthly' ? label('Monthly window') : window.window.replaceAll('_', ' ');
  const model = window.lane.startsWith('model:') && window.lane.slice(6);
  return model ? `${model[0].toUpperCase()}${model.slice(1)} · ${name}` : distinguishLane ? name + ' · ' + label(window.lane) : name;
}

/** Bar and forecast colour of a pace window; steady and unknown stay neutral. */
export function paceTone(tone: Tone): 'priority' | 'warn' | 'error' | undefined {
  return tone === 'priority' || tone === 'warn' || tone === 'error' ? tone : undefined;
}

/** Gives a forecasted run-out its own colour, without overriding an evidence hold: red once usage crossed the even-spend marker,
 * the orange "fast pace" while the balance the bar draws (`remaining`) is still at or above it. */
export function paceColour(view: PaceWindowView | null, remaining?: number | null): PaceState | 'held' | 'fast' {
  if (!view) return 'unknown';
  return view.held ? 'held' : paceTooFast(view, remaining) ? 'fast' : view.runsOut ? 'exhausted' : view.state;
}

const BADGE: Record<PaceState, { label: string; title: string; tone: 'priority' | 'neutral' | 'warning' | 'error' }> = {
  burn: { label: 'Pace burn', title: 'Pace burn title', tone: 'priority' },
  steady: { label: 'Pace steady', title: 'Pace steady title', tone: 'neutral' },
  conserve: { label: 'Pace conserve', title: 'Pace conserve title', tone: 'warning' },
  exhausted: { label: 'Pace exhausted', title: 'Pace exhausted title', tone: 'error' },
  unknown: { label: 'Pace unknown', title: 'Pace unknown title', tone: 'neutral' },
};

/** The badge of a burn every binding of the account holds: neutral, never the priority colour. */
const HELD = { label: 'Pace held', title: 'Pace held title', tone: 'neutral' } as const;

/** Full name of a pace state, for tooltips and accessible values; a held burn names the hold instead of the priority. */
export function paceTitle(state: PaceState, label: (key: string) => string, held = false) { return label(held ? HELD.title : BADGE[state].title); }

/** The state badge: its text names the state, so the colour is never the only signal. A held burn reads "Held". */
export function PaceBadge({ state, held = false, runsOut = false, fast = false }: { state: PaceState; held?: boolean; runsOut?: boolean; fast?: boolean }) {
  const { label } = useWebText();
  const projected = runsOut && !held && state !== 'exhausted';
  // `fast`: the run-out is projected but usage has not crossed the even-spend marker yet; red is kept for a crossed marker.
  const badge = held ? HELD : projected && fast ? { label: 'Pace fast', title: 'Pace fast title', tone: 'fast' }
    : projected ? { label: 'Pace projected run-out', title: 'Pace runs out before reset', tone: 'error' } : BADGE[state];
  return <StatusBadge state={badge.label} tone={badge.tone} pace={held ? 'held' : projected && fast ? 'fast' : runsOut ? 'exhausted' : state} title={label(badge.title)} />;
}

/** Why a window's state holds, then what its valid reliable projection says; a thin or aged window states only that.
 * A burn every binding holds claims no priority and no leftover: it names the window that holds it. */
export function paceForecast(view: PaceWindowView, text: Text, now: number, remaining?: number | null) {
  const { label, percent, n } = text;
  const points = (amount: number) => n(amount) + ' ' + label('pp');
  const duration = (seconds: number) => forecastDuration(seconds, label, n);
  const ahead = view.ahead === null ? [] : [label('Pace above even').replace('{amount}', points(view.ahead))];
  const behind = view.behind === null ? [] : [label('Pace below even').replace('{amount}', points(view.behind))];
  // Only a still-valid reliable projection may claim a leftover, a run-out or lasting until the reset.
  const fast = paceTooFast(view, remaining);
  const projection = !view.reliable ? [] : view.runsOut
    ? [label(view.runsOutAt !== null && view.runsOutAt > now ? fast ? 'Pace fast runs out in' : 'Runs out in' : fast ? 'Pace fast runs out before reset' : 'Pace runs out before reset')
      .replace('{time}', duration(Math.max(0, (view.runsOutAt ?? now) - now))), paceBasis(windowRate(view.window), text)].filter((part): part is string => !!part)
    : [...(view.state === 'burn' && view.leftover !== null ? [label('Pace leftover').replace('{amount}', percent(view.leftover))] : []),
      label('Lasts until reset')];
  const thin = view.known && !view.reliable ? [label('Pace insufficient history')] : [];
  const reset = view.toReset === null ? [] : [label('Time until reset').replace('{time}', duration(view.toReset))];
  // Unknown evidence keeps its age: a reset that passed waits for a new sample, never a kept state.
  const evidence = view.age === null ? label('Pace no evidence')
    : view.window.resetAt !== null && view.toReset === null ? label('Pace awaiting sample')
    : label('Pace evidence age').replace('{time}', duration(view.age));
  const held = view.held;
  const parts = held ? [label('Pace held by').replace('{window}', () => quotaWindowName(held, key => label(key).toLocaleLowerCase(), false))]
    : view.state === 'burn' ? [label('Burn priority'), ...ahead, ...projection, ...thin]
    : view.state === 'conserve' ? [...projection, ...behind, ...thin]
    : view.state === 'steady' ? [...projection, ...thin]
    : view.state === 'exhausted' ? [label('Exhausted'), ...reset]
    : [label('Quota pace unknown'), evidence];
  return parts.filter(Boolean).join(' · ');
}

/** The owner reserve of an account as one independent label: pace never changes it, and only a blocked or unverified reserve warns.
 * Aged evidence keeps the owner's threshold, withdraws the "clear" it no longer proves and never lifts a block. */
export function PaceReserveLine({ reserve, fresh }: { reserve: PaceReserveView; fresh: boolean }) {
  const { label, percent, n } = useWebText();
  const points = (amount: number) => n(Math.abs(amount)) + ' ' + label('pp');
  // Whole points decide whether the balance is above or below the reserve, or within half a point of it.
  const side = reserve.headroom === null ? 0 : Math.sign(Math.round(reserve.headroom));
  const projected = reserve.reserve.projectedHeadroom ?? 0;
  let key = 'Owner reserve threshold', tone: 'warning' | undefined, amount: number | null = null;
  if (reserve.status === 'unverified') { key = 'Owner reserve unverified'; tone = 'warning'; }
  else if (reserve.status === 'blocked') {
    key = side < 0 ? 'Owner reserve blocked' : 'Owner reserve at threshold'; tone = 'warning'; amount = side < 0 ? reserve.headroom ?? 0 : null;
  } else if (fresh && reserve.headroom !== null) {
    // The headroom held today; a projection that dips below the reserve by the reset adds that.
    key = projected < 0 ? side > 0 ? 'Owner reserve projected' : 'Owner reserve near projected' : side > 0 ? 'Owner reserve' : 'Owner reserve near';
    amount = side > 0 ? reserve.headroom : null;
  }
  return <p className="web-quota-reserve" data-tone={tone}>
    {label(key).replace('{threshold}', () => percent(reserve.reserve.threshold)).replace('{amount}', () => amount ? points(amount) : '')}</p>;
}

/** Names why an ordered model is not a normal choice; undefined for an eligible one. */
export function paceExclusion(model: { eligibility: string; reason: string; paceState: string }, label: (key: string) => string) {
  if (model.eligibility === 'unverified') return label('Fallback unverified');
  if (model.eligibility !== 'blocked') return undefined;
  return label(model.reason === 'owner_excluded' ? 'Excluded by owner' : model.reason === 'owner_reserve' ? 'Excluded owner reserve'
    : model.reason === 'owner_reserve_unverified' ? 'Excluded owner reserve unverified'
    : model.paceState === 'exhausted' ? 'Excluded exhausted' : 'Excluded');
}

/** Groups neighbouring models that share one decision, so a group reads as "A · B [badge] [exclusion]". */
function modelGroups(models: PaceOrderModelView[]) {
  const groups: { key: string; models: string[]; model: PaceOrderProvider['models'][number]; state: PaceState }[] = [];
  for (const { model, state } of models) {
    const key = [state, model.eligibility, model.reason].join('\u0000');
    const last = groups.at(-1);
    if (last && last.key === key) last.models.push(model.model);
    else groups.push({ key, models: [model.model], model, state });
  }
  return groups;
}

/** The colour of each pace status, named: one status, one colour, wherever a badge, bar or forecast shows it. */
function PaceLegend() {
  const { label } = useWebText();
  const items: [string, string][] = [['burn', label('Pace burn')], ['conserve', label('Pace conserve')], ['fast', label('Pace fast')],
    ['exhausted', label('Pace exhausted') + ' · ' + label('Pace projected run-out').toLocaleLowerCase()],
    ['steady', label('Pace steady')], ['held', label('Pace held') + ' · ' + label('Pace unknown').toLocaleLowerCase()]];
  return <ul className="web-quota-legend" aria-label={label('Pace colour legend')}>
    {items.map(([pace, text]) => <li key={pace} data-pace={pace}><i aria-hidden="true" />{text}</li>)}
  </ul>;
}

/** Optional per-provider additions to an order row: a chip next to the name, an action after it and content below the models.
 * With `model` every model gets its own line carrying the returned switch: `off` replaces the producer's "excluded by owner"
 * text, `below` opens under the line. `extraModels` are configured models the order does not rank. */
export interface QuotaOrderRow {
  chip?: ReactNode; action?: ReactNode; below?: ReactNode; extraModels?: string[];
  model?: (model: string) => { control: ReactNode; off: boolean; below?: ReactNode };
}

/** The quota-only order as it stands at the page clock: usable models first in the producer's order, every exclusion named in text,
 * and a badge with its binding window while the evidence holds. Scores are technical details and stay out of the primary view.
 * `row` adds the owner priority chip and editor; the badge column keeps its fixed place. */
export function QuotaOrder({ order, row, notice, extra, name }: {
  order: PaceOrderProviderView[]; row?: (provider: string) => QuotaOrderRow; notice?: ReactNode; extra?: ReactNode;
  /** The owner's custom name of a provider's only account, shown instead of the provider title. */
  name?: (provider: string) => string | null;
}) {
  const { label } = useWebText();
  const badged = (state: PaceState) => state !== 'steady' && state !== 'unknown';
  return <Panel title={label('Quota order')} extra={extra}>
    <div className="web-panel-body">{notice}<ol className="web-quota-order">{order.map(({ provider, state, models, bindingWindow }, index) => {
      const usable = models.some(({ model }) => model.eligibility === 'eligible');
      const window = bindingWindow && quotaWindowName(bindingWindow,
        key => label(key).toLocaleLowerCase(), false);
      const extra = row?.(provider.provider);
      return <li key={provider.provider} data-usable={usable || undefined}>
        <span className="web-quota-order-rank" aria-hidden="true">{index + 1}</span>
        <div>
          <div className="web-quota-order-head"><strong>{name?.(provider.provider) ?? label(accountTitle(provider.provider, [provider.provider]))}</strong>
            {extra?.chip}{!usable && <span className="web-quota-order-excluded">{label('Provider unavailable')}</span>}{extra?.action}</div>
          <ul className="web-quota-order-models">{extra?.model ? [...models.map(({ model }) => model), ...(extra.extraModels ?? [])
            .filter(id => !models.some(({ model }) => model.model === id)).map(id => ({ model: id, eligibility: 'eligible', reason: '', paceState: 'unknown' }))]
            .map(model => {
              const item = extra.model!(model.model);
              const excluded = item.off && model.reason === 'owner_excluded' ? undefined : paceExclusion(model, label);
              return <li key={model.model} data-off={item.off || undefined}>{modelTitle(model.model)}
                {excluded && <span className="web-quota-order-excluded">{excluded}</span>}{item.control}{item.below}</li>;
            }) : modelGroups(models).map(group => {
              const excluded = paceExclusion(group.model, label);
              return <li key={group.key}>{group.models.map(modelTitle).join(' · ')}
                {excluded && <span className="web-quota-order-excluded">{excluded}</span>}</li>;
            })}</ul>
          {extra?.below}
        </div>
        <span className="web-quota-order-state">{usable && badged(state) && <><PaceBadge state={state} />
          {window && <span className="web-quota-order-window">{label('Pace order window').replace('{window}', () => window)}</span>}</>}</span>
      </li>;
    })}</ol><PaceLegend /></div>
  </Panel>;
}
